import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { sentryApp, SentryApiError, signJwt, summarize, verifySentrySignature } from "./client.ts";

const NOW = new Date("2026-12-16T10:00:00.000Z");
const EVENT = "a".repeat(32);

function app(fetch: ReturnType<typeof fakeFetch>) {
  return sentryApp({ clientId: "cid", clientSecret: "secret", fetch, now: () => NOW });
}

const GRANT = { token: "tok", refreshToken: "ref", expiresAt: "2026-12-16T18:00:00.000Z" };

/** An event as Sentry's API gives it, with a chained exception: the thrown
 *  one last, its frames oldest first. */
const SENTRY_EVENT = {
  title: "TypeError: Cannot read properties of undefined (reading 'id')",
  culprit: "loadCart(src/cart)",
  groupID: "4242",
  release: { version: "web@1.2.3" },
  tags: [
    { key: "environment", value: "production" },
    { key: "level", value: "error" },
  ],
  entries: [
    { type: "breadcrumbs", data: { values: [] } },
    {
      type: "exception",
      data: {
        values: [
          { type: "Error", stacktrace: { frames: [{ filename: "src/old.ts", inApp: true }] } },
          {
            type: "TypeError",
            stacktrace: {
              frames: [
                { filename: "node_modules/react-dom.js", function: "commit", inApp: false },
                { filename: "src/app.tsx", function: "App", lineNo: 3, colNo: 1, inApp: true },
                { filename: "src/cart.ts", function: "loadCart", lineNo: 42, colNo: 7, inApp: true },
                { filename: "node_modules/lib.js", inApp: false },
              ],
            },
          },
        ],
      },
    },
  ],
};

describe("sentryApp tokens", () => {
  it("exchanges the install code for a token", async () => {
    const fetch = fakeFetch({ status: 201, body: GRANT });
    const grant = await app(fetch).exchangeCode("inst-1", "code-1");
    expect(grant).toEqual({ token: "tok", refreshToken: "ref", expiresAt: new Date(GRANT.expiresAt) });
    expect(fetch.calls[0]).toMatchObject({
      url: "https://sentry.io/api/0/sentry-app-installations/inst-1/authorizations/",
      method: "POST",
      body: { grant_type: "authorization_code", code: "code-1", client_id: "cid", client_secret: "secret" },
    });
  });

  it("refreshes with the refresh token, and assumes 8 hours when Sentry doesn't say", async () => {
    const fetch = fakeFetch({ status: 201, body: { token: "t2", refreshToken: "r2" } });
    const grant = await app(fetch).refresh("inst-1", "ref");
    expect(fetch.calls[0]?.body).toMatchObject({ grant_type: "refresh_token", refresh_token: "ref" });
    expect(grant.expiresAt).toEqual(new Date("2026-12-16T18:00:00.000Z"));
  });

  it("refreshes with a JWT the client secret signs", async () => {
    const fetch = fakeFetch({ status: 201, body: GRANT });
    await app(fetch).refreshWithJwt("inst-1");
    const call = fetch.calls[0];
    expect(call?.body).toMatchObject({ grant_type: "urn:sentry:params:oauth:grant-type:jwt-bearer" });
    const jwt = call?.headers.authorization?.replace("Bearer ", "") ?? "";
    const [head, claims, mac] = jwt.split(".");
    expect(JSON.parse(atob(head!))).toEqual({ alg: "HS256", typ: "JWT" });
    expect(JSON.parse(atob(claims!))).toMatchObject({ iss: "cid", sub: "cid", iat: NOW.getTime() / 1000 });
    // The signature is the client secret's HMAC of the first two parts.
    const resigned = await signJwt("secret", JSON.parse(atob(claims!)) as Record<string, unknown>);
    expect(resigned.split(".")[2]).toBe(mac);
  });

  it("throws what Sentry said when it refuses", async () => {
    const fetch = fakeFetch({ status: 401, body: { detail: "Invalid grant" } });
    await expect(app(fetch).exchangeCode("inst-1", "bad")).rejects.toEqual(
      new SentryApiError(401, "Sentry answered 401: Invalid grant"),
    );
  });

  it("throws when no token comes back, or Sentry can't be reached", async () => {
    await expect(app(fakeFetch({ status: 201, body: {} })).exchangeCode("i", "c")).rejects.toThrow("no token");
    await expect(app(fakeFetch(new Error("ECONNRESET"))).exchangeCode("i", "c")).rejects.toThrow("couldn't be reached");
  });

  it("verifies the install", async () => {
    const fetch = fakeFetch({ status: 200, body: {} });
    await app(fetch).verifyInstallation("inst-1", "tok");
    expect(fetch.calls[0]).toMatchObject({
      url: "https://sentry.io/api/0/sentry-app-installations/inst-1/",
      method: "PUT",
      headers: { authorization: "Bearer tok" },
      body: { status: "installed" },
    });
  });
});

describe("sentryApp events", () => {
  it("resolves an event id to its project and issue, on the organization's own address", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { organizationSlug: "acme", projectSlug: "web", groupId: "4242", eventId: EVENT },
    });
    expect(await app(fetch).resolveEvent("acme", EVENT, "tok")).toEqual({
      orgSlug: "acme",
      projectSlug: "web",
      groupId: "4242",
    });
    expect(fetch.calls[0]?.url).toBe(`https://acme.sentry.io/api/0/organizations/acme/eventids/${EVENT}/`);
    expect(fetch.calls[0]?.headers.authorization).toBe("Bearer tok");
  });

  it("is null for an event Sentry doesn't have", async () => {
    expect(
      await app(fakeFetch({ status: 404, body: { detail: "Not found" } })).resolveEvent("acme", EVENT, "t"),
    ).toBeNull();
  });

  it("passes on a revoked token", async () => {
    await expect(app(fakeFetch({ status: 401, body: {} })).resolveEvent("acme", EVENT, "t")).rejects.toMatchObject({
      status: 401,
    });
  });

  it("reads the event into a summary", async () => {
    const fetch = fakeFetch({ status: 200, body: SENTRY_EVENT });
    const summary = await app(fetch).eventSummary(
      { orgSlug: "acme", projectSlug: "web", groupId: "4242" },
      EVENT,
      "tok",
    );
    expect(fetch.calls[0]?.url).toBe(`https://acme.sentry.io/api/0/projects/acme/web/events/${EVENT}/`);
    expect(summary).toEqual({
      title: "TypeError: Cannot read properties of undefined (reading 'id')",
      culprit: "loadCart(src/cart)",
      level: "error",
      release: "web@1.2.3",
      environment: "production",
      project: "web",
      issueId: "4242",
      issueUrl: "https://acme.sentry.io/issues/4242/",
      frames: [
        { file: "src/cart.ts", function: "loadCart", line: 42, column: 7 },
        { file: "src/app.tsx", function: "App", line: 3, column: 1 },
      ],
    });
  });

  it("links the report on the Sentry issue", async () => {
    const fetch = fakeFetch({ status: 201, body: { id: "1" } });
    await app(fetch).linkExternalIssue(
      "inst-1",
      { groupId: "4242", webUrl: "https://app.tellfix.app/projects/p/issues/i", project: "Shop", identifier: "i" },
      "tok",
    );
    expect(fetch.calls[0]).toMatchObject({
      url: "https://sentry.io/api/0/sentry-app-installations/inst-1/external-issues/",
      method: "POST",
      body: { issueId: 4242, webUrl: "https://app.tellfix.app/projects/p/issues/i", project: "Shop", identifier: "i" },
    });
  });
});

describe("summarize", () => {
  it("keeps 5 frames at most, and copes with an event with no exception", () => {
    const frames = Array.from({ length: 8 }, (_, i) => ({ filename: `src/f${i}.ts`, inApp: true }));
    const many = { ...SENTRY_EVENT, entries: [{ type: "exception", data: { values: [{ stacktrace: { frames } }] } }] };
    const ref = { orgSlug: "acme", projectSlug: "web", groupId: "1" };
    expect(summarize(many, ref, "https://acme.sentry.io").frames.map((f) => f.file)).toEqual([
      "src/f7.ts",
      "src/f6.ts",
      "src/f5.ts",
      "src/f4.ts",
      "src/f3.ts",
    ]);
    expect(summarize({ title: "Message" }, ref, "https://acme.sentry.io")).toMatchObject({
      title: "Message",
      frames: [],
    });
  });
});

describe("verifySentrySignature", () => {
  it("accepts the client secret's HMAC of the body, and nothing else", async () => {
    const body = '{"action":"deleted"}';
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode("secret"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)));
    const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(await verifySentrySignature("secret", body, hex)).toBe(true);
    expect(await verifySentrySignature("secret", body, hex.toUpperCase())).toBe(true);
    expect(await verifySentrySignature("secret", body, ` ${hex} `)).toBe(true);
    expect(await verifySentrySignature("secret", `${body} `, hex)).toBe(false);
    expect(await verifySentrySignature("other", body, hex)).toBe(false);
    expect(await verifySentrySignature("secret", body, null)).toBe(false);
    expect(await verifySentrySignature("secret", body, "nothex")).toBe(false);
    expect(await verifySentrySignature("secret", body, `sha256=${hex}`)).toBe(false);
    expect(await verifySentrySignature("", body, hex)).toBe(false);
  });
});
