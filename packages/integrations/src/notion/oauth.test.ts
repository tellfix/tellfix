import { describe, expect, it } from "vitest";

import { OAuth2Error } from "../oauth2.ts";
import { fakeFetch } from "../test/fake-fetch.ts";
import { NOTION_VERSION } from "./client.ts";
import { NOTION_AUTHORIZE_URL, NOTION_TOKEN_LIFETIME_S, notionApp } from "./oauth.ts";

const options = {
  clientId: "notion-cid",
  clientSecret: "notion-secret",
  redirectUri: "https://api.tellfix.app/api/integrations/notion/callback",
};
const basic = `Basic ${btoa("notion-cid:notion-secret")}`;

describe("notionApp", () => {
  it("sends people to Notion's authorize page as the user, without scopes or PKCE", () => {
    const url = new URL(notionApp(options).authorizeUrl({ state: "st" }));
    expect(`${url.origin}${url.pathname}`).toBe(NOTION_AUTHORIZE_URL);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "notion-cid",
      response_type: "code",
      redirect_uri: options.redirectUri,
      state: "st",
      owner: "user",
    });
    expect(url.toString()).not.toContain("notion-secret");
  });

  it("exchanges the code as JSON with the client as HTTP Basic, and keeps who signed in", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        access_token: "at",
        refresh_token: "rt",
        token_type: "bearer",
        bot_id: "b1",
        workspace_id: "w1",
        workspace_name: "Acme",
        workspace_icon: null,
        owner: { type: "user", user: { id: "u1" } },
        duplicated_template_id: null,
      },
    });
    const tokens = await notionApp({ ...options, fetch, now: () => 0 }).exchangeCode("code");
    // No expires_in: refreshed daily.
    expect(tokens).toMatchObject({ accessToken: "at", refreshToken: "rt", expiresAt: NOTION_TOKEN_LIFETIME_S * 1000 });
    expect(tokens.details).toMatchObject({ workspace_id: "w1", workspace_name: "Acme", bot_id: "b1" });
    expect(JSON.stringify(tokens.details)).not.toContain('"at"');
    const call = fetch.calls[0]!;
    expect(call.url).toBe("https://api.notion.com/v1/oauth/token");
    expect(call.headers.authorization).toBe(basic);
    expect(call.headers["notion-version"]).toBe(NOTION_VERSION);
    expect(call.headers["content-type"]).toBe("application/json");
    expect(call.body).toEqual({ grant_type: "authorization_code", code: "code", redirect_uri: options.redirectUri });
  });

  it("takes a grant that came with no refresh token", async () => {
    const fetch = fakeFetch({ status: 200, body: { access_token: "at", refresh_token: null, workspace_id: "w1" } });
    const tokens = await notionApp({ ...options, fetch, now: () => 0 }).exchangeCode("code");
    expect(tokens).toMatchObject({ accessToken: "at", refreshToken: "" });
  });

  it("refreshes with the refresh token, storing the new pair Notion rotates to", async () => {
    const fetch = fakeFetch({ status: 200, body: { access_token: "at2", refresh_token: "rt2", workspace_id: "w1" } });
    expect(await notionApp({ ...options, fetch, now: () => 0 }).refresh("rt")).toMatchObject({
      accessToken: "at2",
      refreshToken: "rt2",
    });
    expect(fetch.calls[0]!.body).toEqual({ grant_type: "refresh_token", refresh_token: "rt" });
    expect(fetch.calls[0]!.headers.authorization).toBe(basic);
  });

  it("says a refused refresh token is a dead grant", async () => {
    const fetch = fakeFetch({
      status: 400,
      body: { error: "invalid_grant", error_description: "Invalid code: this code has been revoked." },
    });
    const err = await notionApp({ ...options, fetch })
      .refresh("rt")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OAuth2Error);
    expect((err as OAuth2Error).rejected).toBe(true);
  });
});
