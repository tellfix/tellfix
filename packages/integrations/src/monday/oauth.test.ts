import { describe, expect, it } from "vitest";

import { OAuth2Error } from "../oauth2.ts";
import { fakeFetch } from "../test/fake-fetch.ts";
import { MONDAY_AUTHORIZE_URL, MONDAY_TOKEN_URL, mondayApp } from "./oauth.ts";

const options = {
  clientId: "mon-cid",
  clientSecret: "mon-secret",
  redirectUri: "https://api.tellfix.app/api/integrations/monday/callback",
};

describe("mondayApp", () => {
  it("sends people to monday's OAuth 2.1 authorize page with its scopes and a PKCE challenge", () => {
    const url = new URL(mondayApp(options).authorizeUrl({ state: "st", codeChallenge: "ch" }));
    expect(`${url.origin}${url.pathname}`).toBe("https://auth.monday.com/oauth2/authorize");
    expect(MONDAY_AUTHORIZE_URL).toBe("https://auth.monday.com/oauth2/authorize");
    expect(url.searchParams.get("scope")).toBe(
      "me:read account:read boards:read boards:write updates:write webhooks:read webhooks:write",
    );
    expect(url.searchParams.get("code_challenge")).toBe("ch");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe("st");
    expect(url.searchParams.get("redirect_uri")).toBe(options.redirectUri);
    expect(url.toString()).not.toContain("mon-secret");
    expect(() => mondayApp(options).authorizeUrl({ state: "st" })).toThrow(/PKCE/);
  });

  it("exchanges the code at the token endpoint auth.monday.com publishes, as a form with the verifier", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        access_token: "at",
        refresh_token: "rt",
        token_type: "Bearer",
        expires_in: 86400,
        scope: "boards:read",
        region: "use1",
      },
    });
    const tokens = await mondayApp({ ...options, fetch, now: () => 0 }).exchangeCode("code", "verifier");
    expect(tokens).toEqual({ accessToken: "at", refreshToken: "rt", expiresAt: 86_400_000 });
    const call = fetch.calls[0]!;
    expect(call.url).toBe("https://auth.monday.com/oauth_ms/oauth/token");
    expect(MONDAY_TOKEN_URL).toBe(call.url);
    expect(call.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(call.body as string))).toEqual({
      client_id: "mon-cid",
      client_secret: "mon-secret",
      grant_type: "authorization_code",
      code: "code",
      code_verifier: "verifier",
      redirect_uri: options.redirectUri,
    });
  });

  it("refreshes with the refresh token, and takes the new one monday rotates in", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { access_token: "at2", refresh_token: "rt2", token_type: "Bearer", expires_in: 3600 },
    });
    expect(await mondayApp({ ...options, fetch, now: () => 0 }).refresh("rt")).toEqual({
      accessToken: "at2",
      refreshToken: "rt2",
      expiresAt: 3_600_000,
    });
    const sent = new URLSearchParams(fetch.calls[0]!.body as string);
    expect(sent.get("grant_type")).toBe("refresh_token");
    expect(sent.get("refresh_token")).toBe("rt");
  });

  it("says a reused or revoked refresh token is a dead grant", async () => {
    const fetch = fakeFetch({
      status: 400,
      body: { error: "invalid_grant", error_description: "Refresh token was already used" },
    });
    const err = await mondayApp({ ...options, fetch })
      .refresh("rt")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OAuth2Error);
    expect((err as OAuth2Error).rejected).toBe(true);
    expect((err as OAuth2Error).message).toBe("Refresh token was already used");
  });

  it("doesn't call a bad client secret a dead grant", async () => {
    const fetch = fakeFetch({
      status: 401,
      body: { error: "invalid_client", error_description: "Client authentication failed" },
    });
    const err = (await mondayApp({ ...options, fetch })
      .refresh("rt")
      .catch((e: unknown) => e)) as OAuth2Error;
    expect(err.rejected).toBe(false);
  });
});
