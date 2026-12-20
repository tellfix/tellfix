import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { gitlabApp } from "./oauth.ts";

const options = {
  clientId: "gl-client",
  clientSecret: "shh",
  redirectUri: "https://api.example.com/api/integrations/gitlab/callback",
  now: () => 1_000_000,
};

const granted = {
  access_token: "gl-access",
  token_type: "Bearer",
  expires_in: 7200,
  refresh_token: "gl-refresh",
  created_at: 1,
};

describe("gitlabApp", () => {
  it("builds the authorize URL with the api scope and a PKCE challenge", () => {
    const url = new URL(gitlabApp(options).authorizeUrl({ state: "signed.state", codeChallenge: "challenge" }));
    expect(`${url.origin}${url.pathname}`).toBe("https://gitlab.com/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "gl-client",
      redirect_uri: options.redirectUri,
      response_type: "code",
      scope: "api",
      state: "signed.state",
      code_challenge: "challenge",
      code_challenge_method: "S256",
    });
    expect(url.toString()).not.toContain("shh");
  });

  it("uses the server it is given", () => {
    const url = gitlabApp({ ...options, baseUrl: "http://localhost:8793" }).authorizeUrl({
      state: "s",
      codeChallenge: "c",
    });
    expect(url.startsWith("http://localhost:8793/oauth/authorize?")).toBe(true);
  });

  it("exchanges a code with its verifier, and works out when the token expires", async () => {
    const fetch = fakeFetch({ status: 200, body: granted });
    const tokens = await gitlabApp({ ...options, fetch }).exchangeCode("the-code", "the-verifier");
    expect(tokens).toEqual({ accessToken: "gl-access", refreshToken: "gl-refresh", expiresAt: 1_000_000 + 7_200_000 });
    const [call] = fetch.calls;
    expect(call?.url).toBe("https://gitlab.com/oauth/token");
    expect(Object.fromEntries(new URLSearchParams(call?.body as string))).toEqual({
      client_id: "gl-client",
      client_secret: "shh",
      redirect_uri: options.redirectUri,
      grant_type: "authorization_code",
      code: "the-code",
      code_verifier: "the-verifier",
    });
  });

  it("refreshes with the refresh token", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { ...granted, access_token: "gl-access-2", refresh_token: "gl-refresh-2" },
    });
    const tokens = await gitlabApp({ ...options, fetch }).refresh("gl-refresh");
    expect(tokens.refreshToken).toBe("gl-refresh-2");
    expect(new URLSearchParams(fetch.calls[0]?.body as string).get("grant_type")).toBe("refresh_token");
    expect(new URLSearchParams(fetch.calls[0]?.body as string).get("refresh_token")).toBe("gl-refresh");
    expect(new URLSearchParams(fetch.calls[0]?.body as string).has("redirect_uri")).toBe(false);
  });

  it("answers a used-up refresh token as a 401", async () => {
    const fetch = fakeFetch({
      status: 400,
      body: { error: "invalid_grant", error_description: "The provided authorization grant is invalid" },
    });
    await expect(gitlabApp({ ...options, fetch }).refresh("old")).rejects.toMatchObject({
      status: 401,
      message: "The provided authorization grant is invalid",
    });
  });
});
