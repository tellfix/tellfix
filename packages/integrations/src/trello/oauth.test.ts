import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { TRELLO_AUTHORIZE_URL, trelloApp } from "./oauth.ts";

const options = {
  clientId: "trello-cid",
  clientSecret: "trello-secret",
  redirectUri: "https://api.tellfix.app/api/integrations/trello/callback",
};

describe("trelloApp", () => {
  it("sends people to Atlassian's consent screen with the Trello scopes and PKCE", () => {
    const url = new URL(trelloApp(options).authorizeUrl({ state: "st", codeChallenge: "ch" }));
    expect(`${url.origin}${url.pathname}`).toBe(TRELLO_AUTHORIZE_URL);
    expect(url.searchParams.get("scope")).toBe(
      "read:board:trello write:board:trello read:member:trello offline_access",
    );
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("redirect_uri")).toBe(options.redirectUri);
  });

  it("exchanges the code at Atlassian's token endpoint as JSON", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { access_token: "at", refresh_token: "rt", expires_in: 3600, scope: "read:board:trello" },
    });
    const tokens = await trelloApp({ ...options, fetch, now: () => 0 }).exchangeCode("code", "verifier");
    expect(tokens).toEqual({ accessToken: "at", refreshToken: "rt", expiresAt: 3_600_000 });
    expect(fetch.calls[0]!.url).toBe("https://auth.atlassian.com/oauth/token");
    expect(fetch.calls[0]!.body).toMatchObject({
      grant_type: "authorization_code",
      code: "code",
      code_verifier: "verifier",
      client_secret: "trello-secret",
    });
  });
});
