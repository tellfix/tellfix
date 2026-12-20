import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import { OAuth2Error, oauth2Client, pkceChallenge, type OAuth2ClientOptions } from "./oauth2.ts";
import { fakeFetch } from "./test/fake-fetch.ts";

const base: OAuth2ClientOptions = {
  name: "Tool",
  clientId: "cid",
  clientSecret: "csecret",
  redirectUri: "https://api.tellfix.app/cb",
  authorizeUrl: "https://auth.tool.test/authorize",
  tokenUrl: "https://auth.tool.test/token",
  scopes: ["read", "write", "offline_access"],
  now: () => 1_000_000,
};

describe("oauth2Client", () => {
  it("builds the authorize URL with PKCE, the scopes and any extra parameters", () => {
    const url = new URL(
      oauth2Client({ ...base, authorizeParams: { prompt: "consent" } }).authorizeUrl({
        state: "st",
        codeChallenge: "ch",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://auth.tool.test/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "cid",
      response_type: "code",
      redirect_uri: "https://api.tellfix.app/cb",
      scope: "read write offline_access",
      state: "st",
      code_challenge: "ch",
      code_challenge_method: "S256",
      prompt: "consent",
    });
  });

  it("exchanges a code with the verifier, as a form by default", async () => {
    const fetch = fakeFetch({ status: 200, body: { access_token: "at", refresh_token: "rt", expires_in: 3600 } });
    const tokens = await oauth2Client({ ...base, fetch }).exchangeCode("code1", "verifier1");
    expect(tokens).toEqual({ accessToken: "at", refreshToken: "rt", expiresAt: 1_000_000 + 3_600_000 });
    const call = fetch.calls[0]!;
    expect(call.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(call.body as string))).toEqual({
      client_id: "cid",
      client_secret: "csecret",
      grant_type: "authorization_code",
      code: "code1",
      code_verifier: "verifier1",
      redirect_uri: "https://api.tellfix.app/cb",
    });
  });

  it("refreshes as JSON when asked, keeping the old refresh token when none comes back", async () => {
    const fetch = fakeFetch({ status: 200, body: { access_token: "at2", expires_in: 60 } });
    const tokens = await oauth2Client({ ...base, tokenBody: "json", fetch }).refresh("rt1");
    expect(tokens).toEqual({ accessToken: "at2", refreshToken: "rt1", expiresAt: 1_060_000 });
    expect(fetch.calls[0]!.headers["content-type"]).toBe("application/json");
    expect(fetch.calls[0]!.body).toEqual({
      client_id: "cid",
      client_secret: "csecret",
      grant_type: "refresh_token",
      refresh_token: "rt1",
    });
  });

  it("says a dead grant is rejected, and anything else isn't", async () => {
    const dead = await oauth2Client({
      ...base,
      fetch: fakeFetch({
        status: 403,
        body: { error: "invalid_grant", error_description: "Unknown or invalid refresh token." },
      }),
    })
      .refresh("rt")
      .catch((e: unknown) => e);
    expect(dead).toBeInstanceOf(OAuth2Error);
    expect((dead as OAuth2Error).rejected).toBe(true);
    expect((dead as OAuth2Error).message).toBe("Unknown or invalid refresh token.");

    const down = await oauth2Client({ ...base, fetch: fakeFetch({ status: 503, body: null }) })
      .refresh("rt")
      .catch((e: unknown) => e);
    expect((down as OAuth2Error).rejected).toBe(false);
    expect((down as OAuth2Error).status).toBe(503);

    // A bad client secret is ours to fix: it doesn't mean every grant is dead.
    const client = await oauth2Client({
      ...base,
      fetch: fakeFetch({ status: 401, body: { error: "unauthorized_client" } }),
    })
      .refresh("rt")
      .catch((e: unknown) => e);
    expect((client as OAuth2Error).rejected).toBe(false);

    const offline = await oauth2Client({ ...base, fetch: fakeFetch(new Error("ECONNRESET")) })
      .refresh("rt")
      .catch((e: unknown) => e);
    expect((offline as OAuth2Error).status).toBe(0);
    expect((offline as OAuth2Error).rejected).toBe(false);
  });

  it("refuses a code exchange that brings no refresh token", async () => {
    const err = await oauth2Client({ ...base, fetch: fakeFetch({ status: 200, body: { access_token: "at" } }) })
      .exchangeCode("c", "v")
      .catch((e: unknown) => e);
    expect((err as OAuth2Error).code).toBe("no_refresh_token");
  });

  it("won't exchange a code without the PKCE verifier, unless the tool has no PKCE", async () => {
    const fetch = fakeFetch({ status: 200, body: { access_token: "at", refresh_token: "rt" } });
    await expect(oauth2Client({ ...base, fetch }).exchangeCode("c")).rejects.toThrow("needs the PKCE verifier");
    expect(fetch.calls).toHaveLength(0);
    expect((await oauth2Client({ ...base, pkce: false, fetch }).exchangeCode("c")).accessToken).toBe("at");
  });
});

describe("pkceChallenge", () => {
  it("is the base64url SHA-256 of the verifier", async () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    expect(await pkceChallenge(verifier)).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });
});
