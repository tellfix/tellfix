import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { zendesk } from "./catalog.ts";
import { isZendeskSubdomain, zendeskBaseUrl } from "./client.ts";
import { zendeskApp } from "./oauth.ts";

const baseUrl = "https://acme.zendesk.com";

describe("zendesk catalog", () => {
  it("reads who the token is", async () => {
    const fetch = fakeFetch({ status: 200, body: { user: { id: 501, name: "Grace", role: "admin" } } });
    expect(await zendesk({ token: "t", baseUrl, fetch }).me()).toEqual({ id: "501", name: "Grace", role: "admin" });
    expect(fetch.calls[0]!.url).toBe("https://acme.zendesk.com/api/v2/users/me");
  });

  it("lists assignable groups across pages, by name, without deleted ones", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: {
          groups: [
            { id: 2, name: "Support" },
            { id: 3, name: "Old", deleted: true },
          ],
          meta: { has_more: true },
          links: { next: `${baseUrl}/api/v2/groups/assignable?page[size]=100&page[after]=x` },
        },
      },
      { status: 200, body: { groups: [{ id: 1, name: "Billing" }], meta: { has_more: false } } },
    );
    expect(await zendesk({ token: "t", baseUrl, fetch }).groups()).toEqual([
      { id: "1", name: "Billing" },
      { id: "2", name: "Support" },
    ]);
    expect(fetch.calls[1]!.url).toBe(`${baseUrl}/api/v2/groups/assignable?page[size]=100&page[after]=x`);
  });

  it("doesn't follow a next page on another host", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { groups: [], meta: { has_more: true }, links: { next: "https://evil.example/api/v2/groups" } },
    });
    expect(await zendesk({ token: "t", baseUrl, fetch }).groups()).toEqual([]);
    expect(fetch.calls).toHaveLength(1);
  });

  it("makes a webhook and reads its signing secret", async () => {
    const fetch = fakeFetch(
      { status: 201, body: { webhook: { id: "01HWH", status: "active" } } },
      { status: 200, body: { signing_secret: { algorithm: "SHA256", secret: "sig-secret" } } },
    );
    const made = await zendesk({ token: "t", baseUrl, fetch }).addWebhook({
      name: "Tellfix",
      endpoint: "https://api.tellfix.app/webhooks/zendesk/c/p",
    });
    expect(made).toEqual({ id: "01HWH", secret: "sig-secret" });
    expect(fetch.calls[0]!.body).toEqual({
      webhook: {
        name: "Tellfix",
        status: "active",
        endpoint: "https://api.tellfix.app/webhooks/zendesk/c/p",
        http_method: "POST",
        request_format: "json",
        subscriptions: ["conditional_ticket_events"],
      },
    });
    expect(fetch.calls[1]!.url).toBe(`${baseUrl}/api/v2/webhooks/01HWH/signing_secret`);
  });

  it("removes a webhook whose secret it can't read", async () => {
    const fetch = fakeFetch(
      { status: 201, body: { webhook: { id: "01HWH" } } },
      { status: 403, body: { error: "Forbidden" } },
      { status: 204 },
    );
    await expect(
      zendesk({ token: "t", baseUrl, fetch }).addWebhook({ name: "x", endpoint: "https://x" }),
    ).rejects.toThrow("Forbidden");
    expect(fetch.calls[2]!.method).toBe("DELETE");
    expect(fetch.calls[2]!.url).toBe(`${baseUrl}/api/v2/webhooks/01HWH`);
  });

  it("makes the status trigger: a status change on a tellfix ticket calls the webhook with its id", async () => {
    const fetch = fakeFetch({ status: 201, body: { trigger: { id: 900 } } });
    expect(
      await zendesk({ token: "t", baseUrl, fetch }).addStatusTrigger({ title: "Tellfix", webhookId: "01HWH" }),
    ).toEqual({ id: "900" });
    expect(fetch.calls[0]!.body).toEqual({
      trigger: {
        title: "Tellfix",
        active: true,
        conditions: {
          all: [
            { field: "status", operator: "changed" },
            { field: "current_tags", operator: "includes", value: "tellfix" },
          ],
          any: [],
        },
        actions: [{ field: "notification_webhook", value: ["01HWH", '{"ticket_id":"{{ticket.id}}"}'] }],
      },
    });
  });

  it("says whether a webhook is still active, and deletes webhooks and triggers", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { webhook: { id: "w", status: "inactive" } } },
      { status: 404, body: { errors: [{ title: "Not found" }] } },
      { status: 204 },
      { status: 404 },
    );
    const catalog = zendesk({ token: "t", baseUrl, fetch });
    expect(await catalog.webhookActive("w")).toBe(false);
    expect(await catalog.webhookActive("w")).toBe(false);
    expect(await catalog.deleteTrigger("900")).toBe(true);
    expect(await catalog.deleteWebhook("w")).toBe(false);
  });

  it("says whether a trigger is still there and active", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { trigger: { id: 900, active: true } } },
      { status: 200, body: { trigger: { id: 900, active: false } } },
      { status: 404 },
    );
    const catalog = zendesk({ token: "t", baseUrl, fetch });
    expect(await catalog.triggerActive("900")).toBe(true);
    expect(fetch.calls[0]!.url).toBe(`${baseUrl}/api/v2/triggers/900`);
    expect(await catalog.triggerActive("900")).toBe(false);
    expect(await catalog.triggerActive("900")).toBe(false);
  });
});

describe("zendesk OAuth", () => {
  const app = zendeskApp({
    clientId: "zdg-tellfix",
    clientSecret: "shh",
    redirectUri: "https://api.tellfix.app/api/integrations/zendesk/callback",
  });

  it("sends the browser to the account's own sign-in, with PKCE", () => {
    const url = new URL(app.authorizeUrl({ baseUrl, state: "st", codeChallenge: "ch" }));
    expect(url.origin + url.pathname).toBe("https://acme.zendesk.com/oauth/authorizations/new");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: "code",
      client_id: "zdg-tellfix",
      redirect_uri: "https://api.tellfix.app/api/integrations/zendesk/callback",
      scope: "read write",
      state: "st",
      code_challenge: "ch",
      code_challenge_method: "S256",
    });
  });

  it("exchanges the code with the secret in the body", async () => {
    const fetch = fakeFetch({ status: 200, body: { access_token: "zd-token", token_type: "bearer" } });
    const withFetch = zendeskApp({ clientId: "zdg-tellfix", clientSecret: "shh", redirectUri: "https://r", fetch });
    expect(await withFetch.exchangeCode({ baseUrl, code: "c0de", codeVerifier: "v" })).toBe("zd-token");
    expect(fetch.calls[0]!.url).toBe("https://acme.zendesk.com/oauth/tokens");
    expect(fetch.calls[0]!.body).toMatchObject({
      grant_type: "authorization_code",
      code: "c0de",
      client_secret: "shh",
      code_verifier: "v",
    });
  });

  it("throws Zendesk's refusal", async () => {
    const fetch = fakeFetch({ status: 400, body: { error: "invalid_grant", error_description: "The code expired" } });
    const withFetch = zendeskApp({ clientId: "zdg-tellfix", clientSecret: "shh", redirectUri: "https://r", fetch });
    await expect(withFetch.exchangeCode({ baseUrl, code: "c", codeVerifier: "v" })).rejects.toThrow("invalid_grant");
  });
});

describe("subdomains", () => {
  it("allows only what a host name can hold", () => {
    expect(["acme", "acme-support", "a1"].every(isZendeskSubdomain)).toBe(true);
    expect(["", "-acme", "acme.evil", "ACME", "a/b", "acme-"].some(isZendeskSubdomain)).toBe(false);
    expect(zendeskBaseUrl("acme")).toBe("https://acme.zendesk.com");
    expect(zendeskBaseUrl("acme", "http://localhost:8790")).toBe("http://localhost:8790");
    // Only ever a host Zendesk would have: anything else throws before a request.
    for (const bad of ["evil.test#", "acme.zendesk.com.evil.test", "user@evil.test", "evil.test:80"]) {
      expect(() => zendeskBaseUrl(bad)).toThrow("Not a Zendesk subdomain");
    }
  });
});
