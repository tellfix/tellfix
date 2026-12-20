import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { intercom } from "./catalog.ts";
import { intercomApp } from "./oauth.ts";
import { intercomConversationEvent, signIntercomWebhook, verifyIntercomSignature } from "./webhook.ts";

const body = JSON.stringify({
  type: "notification_event",
  app_id: "abc123",
  topic: "conversation.admin.closed",
  data: { item: { type: "conversation", id: "777" } },
});

describe("verifyIntercomSignature", () => {
  it("takes the client secret's HMAC-SHA1 of the body", async () => {
    const sig = await signIntercomWebhook(body, "client-secret");
    expect(sig).toMatch(/^sha1=[0-9a-f]{40}$/);
    expect(await verifyIntercomSignature(body, sig, "client-secret")).toBe(true);
  });

  it("refuses another body or secret, and a missing or malformed header", async () => {
    const sig = await signIntercomWebhook(body, "client-secret");
    expect(await verifyIntercomSignature(`${body} `, sig, "client-secret")).toBe(false);
    expect(await verifyIntercomSignature(body, sig, "other")).toBe(false);
    expect(await verifyIntercomSignature(body, undefined, "client-secret")).toBe(false);
    expect(await verifyIntercomSignature(body, "sha1=zz", "client-secret")).toBe(false);
  });
});

describe("intercomConversationEvent", () => {
  it("reads the workspace and conversation of the topics Tellfix acts on", () => {
    expect(intercomConversationEvent(JSON.parse(body))).toEqual({
      workspaceId: "abc123",
      conversationId: "777",
      topic: "conversation.admin.closed",
    });
  });

  it("ignores the ping, other topics and other items", () => {
    expect(intercomConversationEvent({ type: "notification_event", app_id: "abc123", topic: "ping" })).toBeNull();
    expect(intercomConversationEvent({ ...JSON.parse(body), topic: "contact.created" })).toBeNull();
    expect(intercomConversationEvent({ ...JSON.parse(body), data: { item: { type: "ticket", id: "1" } } })).toBeNull();
  });

  it("drops a notification made over an hour ago, or well ahead: a replay", () => {
    const now = Date.parse("2026-12-20T12:00:00Z");
    const at = (ms: number) => ({ ...JSON.parse(body), created_at: Math.floor(ms / 1000) });
    expect(intercomConversationEvent(at(now - 5 * 60_000), now)).toMatchObject({ conversationId: "777" });
    expect(intercomConversationEvent(at(now - 2 * 60 * 60_000), now)).toBeNull();
    expect(intercomConversationEvent(at(now + 30 * 60_000), now)).toBeNull();
  });
});

describe("intercom catalog and OAuth", () => {
  it("reads the admin and workspace, and the teams by name", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: { type: "admin", id: "991", name: "Grace", email: "g@x", app: { id_code: "abc123", name: "Acme" } },
      },
      {
        status: 200,
        body: {
          type: "team.list",
          teams: [
            { id: "2", name: "Support" },
            { id: "1", name: "Billing" },
          ],
        },
      },
    );
    const catalog = intercom({ token: "t", fetch });
    expect(await catalog.me()).toEqual({
      admin: { id: "991", name: "Grace" },
      workspace: { id: "abc123", name: "Acme" },
    });
    expect(await catalog.teams()).toEqual([
      { id: "1", name: "Billing" },
      { id: "2", name: "Support" },
    ]);
  });

  it("sends the browser to Intercom and exchanges the code with the secret in a form", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { token_type: "Bearer", token: "ic-token", access_token: "ic-token" },
    });
    const app = intercomApp({
      clientId: "cid",
      clientSecret: "shh",
      redirectUri: "https://api.tellfix.app/api/integrations/intercom/callback",
      fetch,
    });
    const url = new URL(app.authorizeUrl({ state: "st" }));
    expect(url.origin + url.pathname).toBe("https://app.intercom.com/oauth");
    expect(url.searchParams.get("state")).toBe("st");
    expect(await app.exchangeCode("c0de")).toBe("ic-token");
    expect(fetch.calls[0]!.url).toBe("https://api.intercom.io/auth/eagle/token");
    expect(fetch.calls[0]!.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(new TextDecoder().decode(fetch.calls[0]!.body as Uint8Array)).toBe(
      "code=c0de&client_id=cid&client_secret=shh",
    );
  });
});
