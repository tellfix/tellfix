import { describe, expect, it } from "vitest";

import { base64url } from "../encoding.ts";
import { fakeFetch } from "../test/fake-fetch.ts";
import {
  deleteJiraWebhooks,
  jiraProjectsJql,
  refreshJiraWebhooks,
  registerJiraWebhook,
  signJiraWebhookJwt,
  verifyJiraWebhookJwt,
} from "./webhooks.ts";

const base = "https://api.atlassian.com/ex/jira/cloud-1/rest/api/3";
const call = { cloudId: "cloud-1", token: "t" };

describe("jira webhooks", () => {
  it("watches projects by id, each once, in order", () => {
    expect(jiraProjectsJql(["10002", "10001", "10002", "WEB"])).toBe("project IN (10001, 10002)");
  });

  it("registers one webhook for issue updates and comments and returns its id", async () => {
    const fetch = fakeFetch({ status: 200, body: { webhookRegistrationResult: [{ createdWebhookId: 1000 }] } });
    const made = await registerJiraWebhook({
      ...call,
      fetch,
      url: "https://app.tellfix.app/webhooks/jira",
      jql: "project IN (1)",
    });
    expect(made).toEqual({ id: "1000" });
    expect(fetch.calls[0]).toMatchObject({
      url: `${base}/webhook`,
      method: "POST",
      body: {
        url: "https://app.tellfix.app/webhooks/jira",
        webhooks: [{ events: ["jira:issue_updated", "comment_created"], jqlFilter: "project IN (1)" }],
      },
    });
  });

  it("throws the errors Jira gives for a webhook it refused", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { webhookRegistrationResult: [{ errors: ["Only 5 webhooks per user."] }] },
    });
    const err = await registerJiraWebhook({ ...call, fetch, url: "u", jql: "j" }).catch((e: unknown) => e);
    expect(err).toMatchObject({ status: 422, message: "Only 5 webhooks per user." });
  });

  it("refreshes and removes webhooks by numeric id", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { expirationDate: "2027-01-14T03:00:00.000Z" } },
      { status: 202 },
      { status: 404 },
    );
    expect(await refreshJiraWebhooks({ ...call, fetch, ids: ["1000"] })).toEqual({
      expiresAt: Date.parse("2027-01-14T03:00:00.000Z"),
    });
    expect(fetch.calls[0]).toMatchObject({
      url: `${base}/webhook/refresh`,
      method: "PUT",
      body: { webhookIds: [1000] },
    });
    await deleteJiraWebhooks({ ...call, fetch, ids: ["1000"] });
    expect(fetch.calls[1]).toMatchObject({ url: `${base}/webhook`, method: "DELETE", body: { webhookIds: [1000] } });
    // Already gone is no error.
    await deleteJiraWebhooks({ ...call, fetch, ids: ["1000"] });
  });

  describe("verifyJiraWebhookJwt", () => {
    const secret = "client-secret";
    const now = 1_800_000_000_000;
    const claims = { iss: "jira", aud: "cid", exp: now / 1000 + 300, iat: now / 1000 };
    const check = (auth: string | undefined, over: { secret?: string; audience?: string } = {}) =>
      verifyJiraWebhookJwt(auth, { secret: over.secret ?? secret, audience: over.audience ?? "cid", now: () => now });

    it("takes a token signed with the client secret, for this app, not expired", async () => {
      expect(await check(`Bearer ${await signJiraWebhookJwt(claims, secret)}`)).toBe(true);
      expect(await check(`Bearer ${await signJiraWebhookJwt({ ...claims, aud: ["other", "cid"] }, secret)}`)).toBe(
        true,
      );
    });

    it("refuses another secret, another app, an expired token, and none", async () => {
      expect(await check(`Bearer ${await signJiraWebhookJwt(claims, "other")}`)).toBe(false);
      expect(await check(`Bearer ${await signJiraWebhookJwt(claims, secret)}`, { audience: "someone-else" })).toBe(
        false,
      );
      expect(await check(`Bearer ${await signJiraWebhookJwt({ ...claims, exp: now / 1000 - 120 }, secret)}`)).toBe(
        false,
      );
      expect(await check(`Bearer ${await signJiraWebhookJwt({ ...claims, exp: undefined }, secret)}`)).toBe(false);
      expect(await check(undefined)).toBe(false);
      expect(await check("Bearer not.a.jwt")).toBe(false);
      expect(await check(`Bearer ${await signJiraWebhookJwt(claims, secret)}`, { secret: "" })).toBe(false);
    });

    it("refuses an unsigned token, whatever it claims", async () => {
      const head = base64url(JSON.stringify({ alg: "none", typ: "JWT" }));
      expect(await check(`Bearer ${head}.${base64url(JSON.stringify(claims))}.`)).toBe(false);
    });
  });
});
