import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import type { Ticket } from "../ticket.ts";
import {
  checkWebhookAddress,
  checkWebhookUrl,
  featureStatusChangedPayload,
  issueStatusChangedPayload,
  newWebhookSecret,
  parseRetryAfter,
  previousSecretAt,
  rollWebhookSecret,
  SECRET_OVERLAP_MS,
  signWebhook,
  webhook,
  webhookEvents,
  webhookPayload,
} from "./webhook.ts";

const ticket: Ticket = {
  id: "iss_1",
  createdAt: "2026-12-06T09:30:00.000Z",
  kind: "feature",
  importance: "critical",
  text: "Export to CSV please",
  metadata: {
    url: "https://app.example.com/reports",
    title: "Reports",
    viewport: { width: 800, height: 600 },
    devicePixelRatio: 2,
    userAgent: "UA",
    language: "en",
    timezone: "UTC",
    consoleErrors: ["TypeError: x is undefined"],
    identity: { name: "Ada", email: "ada@example.com" },
    fields: [{ label: "Plan", value: "Pro" }],
  },
  links: { dashboard: "https://app.tellfix.app/i/1", screenshot: "https://app.tellfix.app/f/s.png" },
};

const URL_ = "https://hooks.zapier.com/hooks/catch/1/abc/";
const SECRET = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
const NOW = new Date("2026-12-06T10:00:00.000Z");
const noSleep = async () => {};

function expectedSignature(id: string, ts: string, body: string, secret = SECRET) {
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64")}`;
}

describe("webhook", () => {
  it("POSTs the report as signed JSON and names the message", async () => {
    const fetch = fakeFetch({ status: 200, body: { status: "success" } });
    const dest = webhook({ url: URL_, secret: SECRET, projectId: "prj_1", fetch, now: () => NOW });

    const result = await dest.deliver(ticket);

    expect(dest.kind).toBe("webhook");
    expect(result).toEqual({ ok: true, externalId: "msg_iss_1" });
    const [call] = fetch.calls;
    expect(call!.url).toBe(URL_);
    expect(call!.method).toBe("POST");
    expect(call!.headers["content-type"]).toBe("application/json");
    expect(call!.headers["webhook-id"]).toBe("msg_iss_1");
    expect(call!.headers["webhook-timestamp"]).toBe(String(NOW.getTime() / 1000));
    const body = JSON.stringify(call!.body);
    expect(call!.headers["webhook-signature"]).toBe(
      expectedSignature("msg_iss_1", call!.headers["webhook-timestamp"]!, body),
    );
    expect(call!.body).toMatchObject({
      type: "issue.created",
      timestamp: NOW.toISOString(),
      data: {
        id: "iss_1",
        test: false,
        projectId: "prj_1",
        kind: "feature",
        importance: "critical",
        text: "Export to CSV please",
        transcript: null,
        page: { url: "https://app.example.com/reports", title: "Reports" },
        reporter: { id: null, name: "Ada", email: "ada@example.com", phone: null },
        fields: { Plan: "Pro" },
        consoleErrors: ["TypeError: x is undefined"],
        links: { dashboard: "https://app.tellfix.app/i/1", screenshot: "https://app.tellfix.app/f/s.png" },
      },
    });
  });

  it("gives a test report its own message id and says it is a test", async () => {
    const fetch = fakeFetch({ status: 204 }, { status: 204 });
    const dest = webhook({ url: URL_, secret: SECRET, projectId: "p", fetch });

    const a = await dest.deliver({ ...ticket, id: "test", test: true });
    const b = await dest.deliver({ ...ticket, id: "test", test: true });

    expect(a.ok && b.ok && a.externalId !== b.externalId).toBe(true);
    expect(fetch.calls[0]!.headers["webhook-id"]).toMatch(/^msg_test_/);
    expect(fetch.calls[0]!.body).toMatchObject({ data: { test: true } });
  });

  it("tries a 5xx once more with the same message id, then reports the receiver's words", async () => {
    const fetch = fakeFetch({ status: 503, body: "down" }, { status: 502, body: { error: "Bad gateway" } });
    const dest = webhook({ url: URL_, secret: SECRET, projectId: "p", fetch, sleep: noSleep });

    const result = await dest.deliver(ticket);

    expect(fetch.calls).toHaveLength(2);
    expect(fetch.calls[1]!.headers["webhook-id"]).toBe(fetch.calls[0]!.headers["webhook-id"]);
    expect(result).toEqual({ ok: false, status: 502, error: 'The webhook answered HTTP 502: {"error":"Bad gateway"}' });
  });

  it("passes on how long a 429 or 503 asked to be left alone", async () => {
    const fetch = fakeFetch(
      { status: 429, body: "slow", headers: { "retry-after": "120" } },
      { status: 503, body: "down", headers: { "retry-after": "Sun, 06 Dec 2026 10:10:00 GMT" } },
    );
    const dest = webhook({ url: URL_, secret: SECRET, projectId: "p", fetch, sleep: noSleep, now: () => NOW });

    expect(await dest.deliver(ticket)).toEqual({
      ok: false,
      status: 503,
      error: 'The webhook answered HTTP 503: "down"',
      retryAfterMs: 600_000,
    });
  });

  it("succeeds when the retry does", async () => {
    const fetch = fakeFetch(new TypeError("fetch failed"), { status: 200 });
    const dest = webhook({ url: URL_, secret: SECRET, projectId: "p", fetch, sleep: noSleep });

    expect(await dest.deliver(ticket)).toEqual({ ok: true, externalId: "msg_iss_1" });
  });

  it("doesn't retry a timeout, which would take as long again", async () => {
    const fetch = fakeFetch(new DOMException("timed out", "TimeoutError"));
    const dest = webhook({ url: URL_, secret: SECRET, projectId: "p", fetch, sleep: noSleep });

    expect(await dest.deliver(ticket)).toEqual({ ok: false, error: "The webhook didn't answer within 8 seconds" });
    expect(fetch.calls).toHaveLength(1);
  });

  it("says a secret it can't sign with is Tellfix's problem, and sends nothing", async () => {
    const fetch = fakeFetch();
    const dest = webhook({ url: URL_, secret: "whsec_not base64!", projectId: "p", fetch, sleep: noSleep });

    const result = await dest.deliver(ticket);

    expect(!result.ok && result.error).toContain("couldn't sign");
    expect(fetch.calls).toHaveLength(0);
  });

  it("refuses a public name that resolves to a private address", async () => {
    const fetch = fakeFetch();
    const resolveHost = async () => ["93.184.216.34", "10.0.0.7"];
    const dest = webhook({ url: URL_, secret: SECRET, projectId: "p", fetch, resolveHost });

    expect(await dest.deliver(ticket)).toMatchObject({ ok: false });
    expect(fetch.calls).toHaveLength(0);
  });

  it("doesn't retry a 4xx, which another try won't change", async () => {
    const fetch = fakeFetch({ status: 404, body: "Not found" });
    const dest = webhook({ url: URL_, secret: SECRET, projectId: "p", fetch, sleep: noSleep });

    expect(await dest.deliver(ticket)).toEqual({
      ok: false,
      status: 404,
      error: 'The webhook answered HTTP 404: "Not found"',
    });
    expect(fetch.calls).toHaveLength(1);
  });

  it("doesn't follow a redirect", async () => {
    const fetch = fakeFetch({ status: 302, headers: { location: "http://169.254.169.254/" } });
    const dest = webhook({ url: URL_, secret: SECRET, projectId: "p", fetch, sleep: noSleep });

    const result = await dest.deliver(ticket);

    expect(result).toMatchObject({ ok: false, status: 302 });
    expect(!result.ok && result.error).toContain("redirected to http://169.254.169.254/");
    expect(fetch.calls).toHaveLength(1);
  });

  it("refuses a private address at send time", async () => {
    const fetch = fakeFetch();
    const dest = webhook({ url: "https://10.0.0.5/hook", secret: SECRET, projectId: "p", fetch });

    expect(await dest.deliver(ticket)).toMatchObject({ ok: false });
    expect(fetch.calls).toHaveLength(0);
  });
});

describe("webhook events", () => {
  const actor = { type: "user" as const, id: "u_1", name: "Grace" };

  it("sends an event under the message id it is given, signed like a report", async () => {
    const fetch = fakeFetch({ status: 200 });
    const dest = webhook({ url: URL_, secret: SECRET, projectId: "prj_1", fetch, now: () => NOW });
    const change = { from: "open" as const, to: "closed" as const, closeReason: "duplicate" as const, actor };

    const result = await dest.send("msg_evt_1", issueStatusChangedPayload(ticket, "prj_1", change, NOW));

    expect(result).toEqual({ ok: true, externalId: "msg_evt_1" });
    const [call] = fetch.calls;
    expect(call!.headers["webhook-id"]).toBe("msg_evt_1");
    expect(call!.headers["webhook-signature"]).toBe(
      expectedSignature("msg_evt_1", call!.headers["webhook-timestamp"]!, JSON.stringify(call!.body)),
    );
    expect(call!.body).toMatchObject({
      type: "issue.status_changed",
      timestamp: NOW.toISOString(),
      data: { id: "iss_1", projectId: "prj_1", kind: "feature", change },
    });
  });

  it("gives a status change the whole report issue.created has, plus the change", () => {
    const change = { from: "new" as const, to: "resolved" as const, closeReason: null, actor };
    const created = webhookPayload(ticket, "p", NOW).data;
    const changed = issueStatusChangedPayload(ticket, "p", change, NOW).data;

    expect(changed).toEqual({ ...created, change });
  });

  it("sends a feature's status change with the feature", () => {
    const feature = {
      id: "f_1",
      projectId: "p",
      title: "CSV export",
      description: null,
      status: "planned" as const,
      requestCount: 3,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-06T10:00:00.000Z",
      links: { dashboard: "https://app.tellfix.app/projects/p/features/f_1" },
    };
    const change = { from: "under_review" as const, to: "planned" as const, actor };

    expect(featureStatusChangedPayload(feature, change, NOW)).toEqual({
      type: "feature.status_changed",
      timestamp: NOW.toISOString(),
      data: { ...feature, change },
    });
  });

  it("sends a webhook saved without a choice new reports only", () => {
    expect(webhookEvents({})).toEqual(["issue.created"]);
    expect(webhookEvents({ events: ["issue.status_changed"] })).toEqual(["issue.status_changed"]);
  });
});

describe("secret rotation", () => {
  const OLD = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";

  it("signs with both secrets during the overlap, the new one first", async () => {
    const fetch = fakeFetch({ status: 200 });
    const rolled = rollWebhookSecret({ secret: OLD }, NOW);
    const later = new Date(NOW.getTime() + SECRET_OVERLAP_MS - 1000);
    const dest = webhook({
      url: URL_,
      secret: rolled.secret,
      previousSecret: { secret: OLD, until: new Date(rolled.previousSecretUntil) },
      projectId: "p",
      fetch,
      now: () => later,
    });

    await dest.deliver(ticket);

    const [call] = fetch.calls;
    const ts = call!.headers["webhook-timestamp"]!;
    const body = JSON.stringify(call!.body);
    expect(call!.headers["webhook-signature"]).toBe(
      `${expectedSignature("msg_iss_1", ts, body, rolled.secret)} ${expectedSignature("msg_iss_1", ts, body, OLD)}`,
    );
  });

  it("drops the old secret once the overlap is over", async () => {
    const fetch = fakeFetch({ status: 200 });
    const rolled = rollWebhookSecret({ secret: OLD }, NOW);
    const until = new Date(rolled.previousSecretUntil);
    const dest = webhook({
      url: URL_,
      secret: rolled.secret,
      previousSecret: { secret: OLD, until },
      projectId: "p",
      fetch,
      now: () => until,
    });

    await dest.deliver(ticket);

    const [call] = fetch.calls;
    expect(call!.headers["webhook-signature"]).toBe(
      expectedSignature("msg_iss_1", call!.headers["webhook-timestamp"]!, JSON.stringify(call!.body), rolled.secret),
    );
  });

  it("keeps the secret in use for 24 hours, and drops an older one rolled again", () => {
    const first = rollWebhookSecret({ secret: OLD }, NOW);
    expect(first.secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(first.secret).not.toBe(OLD);
    expect(first).toMatchObject({ previousSecret: OLD, previousSecretUntil: "2026-12-07T10:00:00.000Z" });

    const second = rollWebhookSecret(first, new Date(NOW.getTime() + 60_000));
    expect(second.previousSecret).toBe(first.secret);
    expect(second.previousSecretUntil).toBe("2026-12-07T10:01:00.000Z");
  });

  it("names the previous secret only while it still signs", () => {
    const rolled = rollWebhookSecret({ secret: OLD }, NOW);
    expect(previousSecretAt(rolled, NOW)).toEqual({ secret: OLD, until: new Date("2026-12-07T10:00:00.000Z") });
    expect(previousSecretAt(rolled, new Date("2026-12-07T10:00:00.000Z"))).toBeNull();
    expect(previousSecretAt({ secret: OLD }, NOW)).toBeNull();
  });
});

describe("parseRetryAfter", () => {
  it("reads seconds or an HTTP date, and nothing else", () => {
    expect(parseRetryAfter("30", NOW)).toBe(30_000);
    expect(parseRetryAfter(" 30 ", NOW)).toBe(30_000);
    expect(parseRetryAfter("Sun, 06 Dec 2026 10:01:00 GMT", NOW)).toBe(60_000);
    expect(parseRetryAfter("Sun, 06 Dec 2026 09:00:00 GMT", NOW)).toBeNull();
    expect(parseRetryAfter("0", NOW)).toBeNull();
    expect(parseRetryAfter("-5", NOW)).toBeNull();
    expect(parseRetryAfter("soon", NOW)).toBeNull();
    expect(parseRetryAfter(null, NOW)).toBeNull();
  });
});

describe("signWebhook", () => {
  it("matches Standard Webhooks' reference signature", async () => {
    // The example in the Standard Webhooks spec's reference libraries.
    const sig = await signWebhook(
      "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw",
      "msg_p5jXN8AQM9LWM0D4loKWxJek",
      1614265330,
      '{"test": 2432232314}',
    );
    expect(sig).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("makes secrets the libraries take", async () => {
    const secret = newWebhookSecret();
    expect(secret).toMatch(/^whsec_[A-Za-z0-9+/]{43}=$/);
    expect(await signWebhook(secret, "id", 1, "{}")).toMatch(/^v1,/);
  });
});

describe("webhookPayload", () => {
  it("fills every field, null where the report has nothing", () => {
    const bare: Ticket = {
      ...ticket,
      kind: undefined,
      importance: undefined,
      text: undefined,
      links: { dashboard: "d" },
    };
    const { data } = webhookPayload(bare, "p", NOW);
    expect(data.kind).toBe("bug");
    expect(data.importance).toBeNull();
    expect(data.text).toBe("");
    expect(data.links).toEqual({ dashboard: "d", screenshot: null, crop: null, audio: null, video: null });
    expect(data.title.length).toBeGreaterThan(0);
    expect(data.markdown).toContain("https://app.example.com/reports");
    // a report from a widget older than the trail
    expect(data.console).toEqual([]);
    expect(data.requests).toEqual([]);
    // a web report
    expect(data.platform).toBe("web");
    expect(data.app).toBeNull();
    expect(data.device).toBeNull();
    expect(data.steps).toEqual([]);
    expect(data.crash).toBeNull();
  });

  it("carries an app's steps and crash", () => {
    const crash = {
      kind: "anr" as const,
      at: 60_000,
      reason: "REASON_ANR",
      appVersion: "2.3.0",
      build: "45",
      stackHead: '"main" prio=5 tid=1 Blocked',
      stackLines: 400,
    };
    const steps = [
      { at: 0, text: 'tapped "Pay now"' },
      { at: 60_000, text: "started the report" },
    ];
    const { data } = webhookPayload({ ...ticket, steps, crash }, "p", NOW);
    expect(data.steps).toEqual(steps);
    expect(data.crash).toEqual(crash);
    expect(data.markdown).toContain("| Crashed | ANR: REASON_ANR, 1 min before the report, in 2.3.0 (45) |");
  });

  it("carries a report from an app's platform, app and device, and keeps page and browser", () => {
    const fromApp: Ticket = {
      ...ticket,
      metadata: {
        ...ticket.metadata,
        url: "",
        title: "CheckoutViewController",
        userAgent: "Tellfix-Android/0.1.0 (Pixel 8; Android 15) com.acme.app/2.3.0 (45)",
        platform: "android",
        app: { id: "com.acme.app", version: "2.3.0", build: "45" },
        device: { model: "Pixel 8", manufacturer: "Google", osName: "Android", osVersion: "15", network: "cellular" },
      },
    };
    const { data } = webhookPayload(fromApp, "p", NOW);
    expect(data.platform).toBe("android");
    expect(data.app).toEqual({ id: "com.acme.app", name: null, version: "2.3.0", build: "45" });
    expect(data.device).toEqual({
      model: "Pixel 8",
      manufacturer: "Google",
      osName: "Android",
      osVersion: "15",
      orientation: null,
      network: "cellular",
    });
    // receivers built for web reports keep working
    expect(data.page).toEqual({ url: "", title: "CheckoutViewController" });
    expect(data.browser.userAgent).toContain("Tellfix-Android");
    expect(data.markdown).toContain("| Device | Google Pixel 8, Android 15 |");
    expect(data.sentry).toBeNull();
  });

  it("carries the Sentry ids, every key present, with links once the organization is known", () => {
    const eventId = "a".repeat(32);
    const withIds: Ticket = { ...ticket, metadata: { ...ticket.metadata, sentry: { eventId, orgId: "1" } } };
    expect(webhookPayload(withIds, "p", NOW).data.sentry).toEqual({
      eventId,
      replayId: null,
      traceId: null,
      org: null,
      orgId: "1",
      projectId: null,
      links: { event: null, replay: null, trace: null },
      event: null,
    });
    const event = { title: "TypeError", frames: [{ file: "src/a.ts", line: 1 }] };
    const known: Ticket = { ...withIds, sentry: { eventId, orgId: "1", org: "acme", event } };
    const { sentry } = webhookPayload(known, "p", NOW).data;
    expect(sentry?.links.event).toBe(`https://acme.sentry.io/issues/?query=${eventId}`);
    expect(sentry?.org).toBe("acme");
    expect(sentry?.event).toEqual(event);
  });

  it("carries the page's console messages and every request as the widget sent them", () => {
    const console = [{ at: 1, level: "warn" as const, text: "stock is low", repeats: 2 }];
    const requests = [
      { at: 2, method: "GET", url: "https://app.example.com/api/plan", status: 200, ms: 30 },
      { at: 3, method: "POST", url: "https://app.example.com/api/pay", status: 500, ms: 120 },
    ];
    const { data } = webhookPayload({ ...ticket, metadata: { ...ticket.metadata, console, requests } }, "p", NOW);
    expect(data.console).toEqual(console);
    expect(data.requests).toEqual(requests);
  });

  it("links the report and its files, never the session replay, which needs sign-in", () => {
    const withReplay: Ticket = { ...ticket, links: { ...ticket.links, replay: "https://app.tellfix.app/i/1#replay" } };
    const { data } = webhookPayload(withReplay, "p", NOW);
    expect(Object.keys(data.links)).toEqual(["dashboard", "screenshot", "crop", "audio", "video"]);
    expect(JSON.stringify(data.links)).not.toContain("#replay");
  });

  it("keeps a field whatever its label", () => {
    const odd: Ticket = { ...ticket, metadata: { ...ticket.metadata, fields: [{ label: "__proto__", value: "x" }] } };
    expect(Object.entries(webhookPayload(odd, "p", NOW).data.fields)).toEqual([["__proto__", "x"]]);
  });
});

describe("checkWebhookUrl", () => {
  it.each([
    "https://hooks.zapier.com/hooks/catch/1/abc/",
    "https://acme.app.n8n.cloud/webhook/abc",
    "https://hook.eu1.make.com/xyz",
    "https://93.184.216.34/hook",
    "https://192.0.78.24/hook",
    "https://[2606:4700:4700::1111]/hook",
  ])("takes %s", (url) => {
    expect(checkWebhookUrl(url)).toEqual({ ok: true, url });
  });

  it.each([
    ["not a url", "full URL"],
    ["http://hooks.zapier.com/x", "https://"],
    ["ftp://example.com/x", "https://"],
    ["https://user:pw@example.com/x", "user name"],
    ["https://localhost/x", "public"],
    ["https://app.localhost/x", "public"],
    ["https://n8n/webhook/x", "public"],
    ["https://db.internal/x", "public"],
    ["https://127.0.0.1/x", "public"],
    ["https://0x7f.1/x", "public"],
    ["https://10.1.2.3/x", "public"],
    ["https://172.20.0.1/x", "public"],
    ["https://192.168.1.10/x", "public"],
    ["https://169.254.169.254/latest/meta-data", "public"],
    ["https://100.64.0.1/x", "public"],
    ["https://[::1]/x", "public"],
    ["https://[fd00::1]/x", "public"],
    ["https://[fe80::1]/x", "public"],
    ["https://[::ffff:127.0.0.1]/x", "public"],
    ["https://[::127.0.0.1]/x", "public"],
    ["https://[64:ff9b::a9fe:a9fe]/x", "public"],
    ["https://[2002:a9fe:a9fe::]/x", "public"],
    ["https://192.0.0.8/x", "public"],
    ["https://192.0.2.1/x", "public"],
    [`https://example.com/${"a".repeat(2000)}`, "longer"],
  ])("refuses %s", (url, says) => {
    const result = checkWebhookUrl(url);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.error).toContain(says);
  });

  it("takes private and http addresses when the deployment allows them", () => {
    expect(checkWebhookUrl("http://n8n:5678/webhook/x", { allowPrivate: true })).toEqual({
      ok: true,
      url: "http://n8n:5678/webhook/x",
    });
    expect(checkWebhookUrl("ftp://n8n/x", { allowPrivate: true }).ok).toBe(false);
  });
});

describe("checkWebhookAddress", () => {
  const resolving =
    (...addresses: string[]) =>
    async () =>
      addresses;

  it("checks every address the name resolves to", async () => {
    expect(await checkWebhookAddress(URL_, { resolveHost: resolving("3.5.140.2") })).toEqual({ ok: true, url: URL_ });
    for (const internal of ["127.0.0.1", "169.254.169.254", "fd00::1", "::ffff:10.0.0.1"]) {
      expect((await checkWebhookAddress(URL_, { resolveHost: resolving("3.5.140.2", internal) })).ok, internal).toBe(
        false,
      );
    }
  });

  it("lets a name that won't resolve through, and skips resolving when private addresses are allowed", async () => {
    const fails = async () => {
      throw new Error("ENOTFOUND");
    };
    expect((await checkWebhookAddress(URL_, { resolveHost: fails })).ok).toBe(true);
    expect((await checkWebhookAddress(URL_, { allowPrivate: true, resolveHost: resolving("10.0.0.1") })).ok).toBe(true);
  });
});
