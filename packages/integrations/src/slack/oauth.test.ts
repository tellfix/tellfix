import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { SlackApiError } from "./client.ts";
import { slackApp, SLACK_BOT_SCOPES } from "./oauth.ts";

const options = {
  clientId: "111.222",
  clientSecret: "shh",
  redirectUri: "https://api.example.com/api/integrations/slack/callback",
};

const granted = {
  ok: true,
  access_token: "xoxb-17653672481-19874698323-pdFZKVeTuE8sk7oOcBrzbqgy",
  token_type: "bot",
  scope: "chat:write,chat:write.public,channels:read,groups:read",
  bot_user_id: "U0KRQLJ9H",
  app_id: "A0KRD7HC3",
  team: { name: "Acme", id: "T9TK3CUKW" },
  enterprise: null,
  is_enterprise_install: false,
  authed_user: { id: "U1234" },
};

describe("slackApp", () => {
  it("asks only for what a destination needs", () => {
    expect([...SLACK_BOT_SCOPES]).toEqual(["chat:write", "chat:write.public", "channels:read", "groups:read"]);
  });

  it("builds the authorize URL with the state, scopes and redirect", () => {
    const url = new URL(slackApp(options).authorizeUrl({ state: "signed.state" }));
    expect(`${url.origin}${url.pathname}`).toBe("https://slack.com/oauth/v2/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "111.222",
      scope: "chat:write,chat:write.public,channels:read,groups:read",
      redirect_uri: options.redirectUri,
      state: "signed.state",
    });
    // The secret is for the exchange only.
    expect(url.toString()).not.toContain("shh");
  });

  it("takes other scopes, a workspace hint and another authorize URL", () => {
    const app = slackApp({
      ...options,
      scopes: ["chat:write"],
      authorizeUrl: "http://localhost:8791/oauth/v2/authorize",
    });
    const url = new URL(app.authorizeUrl({ state: "s", team: "T9TK3CUKW" }));
    expect(url.origin).toBe("http://localhost:8791");
    expect(url.searchParams.get("scope")).toBe("chat:write");
    expect(url.searchParams.get("team")).toBe("T9TK3CUKW");
  });

  it("exchanges the code with the client's credentials as Basic auth", async () => {
    const fetch = fakeFetch({ status: 200, body: granted });
    const install = await slackApp({ ...options, fetch }).exchangeCode("code-1");

    expect(install).toEqual({
      accessToken: granted.access_token,
      scopes: ["chat:write", "chat:write.public", "channels:read", "groups:read"],
      botUserId: "U0KRQLJ9H",
      appId: "A0KRD7HC3",
      team: { id: "T9TK3CUKW", name: "Acme" },
      enterpriseInstall: false,
    });
    const call = fetch.calls[0]!;
    expect(call.url).toBe("https://slack.com/api/oauth.v2.access");
    expect(call.method).toBe("POST");
    expect(call.headers.authorization).toBe(`Basic ${btoa("111.222:shh")}`);
    expect(call.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(call.body as string))).toEqual({
      code: "code-1",
      redirect_uri: options.redirectUri,
    });
  });

  it("reports an org-wide install as one, with no workspace", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { ...granted, team: null, enterprise: { id: "E123", name: "Acme Corp" }, is_enterprise_install: true },
    });
    expect(await slackApp({ ...options, fetch }).exchangeCode("c")).toMatchObject({
      team: null,
      enterprise: { id: "E123", name: "Acme Corp" },
      enterpriseInstall: true,
    });
  });

  it("says when the token will expire, for an app with token rotation on", async () => {
    const fetch = fakeFetch({ status: 200, body: { ...granted, expires_in: 43200, refresh_token: "xoxe-1-abc" } });
    expect(await slackApp({ ...options, fetch }).exchangeCode("c")).toMatchObject({
      expiresIn: 43200,
      refreshToken: "xoxe-1-abc",
    });
  });

  it("throws Slack's refusal with its code", async () => {
    const refused = async (body: Record<string, unknown>) =>
      slackApp({ ...options, fetch: fakeFetch({ status: 200, body }) })
        .exchangeCode("c")
        .catch((e: unknown) => e);

    const used = await refused({ ok: false, error: "invalid_code" });
    expect(used).toBeInstanceOf(SlackApiError);
    expect(used).toMatchObject({ code: "invalid_code", message: expect.stringContaining("works once") });
    expect(await refused({ ok: false, error: "bad_client_secret" })).toMatchObject({
      message: "Slack rejected the app's client id or secret",
    });
    // A user token alone is not an install of the app.
    expect(await refused({ ...granted, token_type: "user" })).toMatchObject({ code: "no_bot_token" });
    expect(await refused({ ...granted, access_token: undefined })).toMatchObject({ code: "no_bot_token" });
  });
});
