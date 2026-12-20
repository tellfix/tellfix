import { describe, expect, it } from "vitest";

import { OAuth2Error } from "../oauth2.ts";
import { fakeFetch } from "../test/fake-fetch.ts";
import { ASANA_AUTHORIZE_URL, asanaApp } from "./oauth.ts";

const options = {
  clientId: "asana-cid",
  clientSecret: "asana-secret",
  redirectUri: "https://api.tellfix.app/api/integrations/asana/callback",
};

describe("asanaApp", () => {
  it("sends people to Asana's authorize page with granular scopes, space-separated, and PKCE", () => {
    const url = new URL(asanaApp(options).authorizeUrl({ state: "st", codeChallenge: "ch" }));
    expect(`${url.origin}${url.pathname}`).toBe(ASANA_AUTHORIZE_URL);
    expect(url.searchParams.get("scope")).toBe(
      "tasks:read tasks:write attachments:write workspaces:read projects:read users:read webhooks:read webhooks:write webhooks:delete",
    );
    expect(url.searchParams.get("code_challenge")).toBe("ch");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("state")).toBe("st");
    expect(url.searchParams.get("redirect_uri")).toBe(options.redirectUri);
    expect(url.toString()).not.toContain("asana-secret");
  });

  it("exchanges the code at Asana's token endpoint as a form, with the verifier", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        access_token: "at",
        refresh_token: "rt",
        expires_in: 3600,
        token_type: "bearer",
        data: { gid: "1", name: "Ada" },
      },
    });
    const tokens = await asanaApp({ ...options, fetch, now: () => 0 }).exchangeCode("code", "verifier");
    expect(tokens).toEqual({ accessToken: "at", refreshToken: "rt", expiresAt: 3_600_000 });
    const call = fetch.calls[0]!;
    expect(call.url).toBe("https://app.asana.com/-/oauth_token");
    expect(call.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(call.body as string))).toEqual({
      client_id: "asana-cid",
      client_secret: "asana-secret",
      grant_type: "authorization_code",
      code: "code",
      code_verifier: "verifier",
      redirect_uri: options.redirectUri,
    });
  });

  it("keeps the refresh token when a refresh doesn't hand back a new one", async () => {
    const fetch = fakeFetch({ status: 200, body: { access_token: "at2", expires_in: 3600 } });
    expect(await asanaApp({ ...options, fetch, now: () => 0 }).refresh("rt")).toEqual({
      accessToken: "at2",
      refreshToken: "rt",
      expiresAt: 3_600_000,
    });
    expect(new URLSearchParams(fetch.calls[0]!.body as string).get("grant_type")).toBe("refresh_token");
    expect(new URLSearchParams(fetch.calls[0]!.body as string).get("redirect_uri")).toBe(options.redirectUri);
  });

  it("says a refused refresh token is a dead grant", async () => {
    const fetch = fakeFetch({
      status: 400,
      body: { error: "invalid_grant", error_description: "Refresh token is invalid" },
    });
    const err = await asanaApp({ ...options, fetch })
      .refresh("rt")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OAuth2Error);
    expect((err as OAuth2Error).rejected).toBe(true);
  });
});
