import { describe, expect, it } from "vitest";

import { OAuth2Error } from "../oauth2.ts";
import { fakeFetch } from "../test/fake-fetch.ts";
import { wrikeApp, wrikeIdentity } from "./oauth.ts";

const options = {
  clientId: "wr-cid",
  clientSecret: "wr-secret",
  redirectUri: "https://api.tellfix.app/api/integrations/wrike/callback",
};
const tokenBody = {
  access_token: "at",
  refresh_token: "rt",
  token_type: "bearer",
  expires_in: "3600",
  host: "app-eu.wrike.com",
};

describe("wrikeApp", () => {
  it("sends people to Wrike's v4 authorize page with a code request, the Default scope and the state, no PKCE", () => {
    const url = new URL(wrikeApp(options).authorizeUrl({ state: "st" }));
    expect(`${url.origin}${url.pathname}`).toBe("https://login.wrike.com/oauth2/authorize/v4");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "wr-cid",
      response_type: "code",
      redirect_uri: options.redirectUri,
      state: "st",
      scope: "Default",
    });
  });

  it("exchanges the code at login.wrike.com as a form, keeping the data centre's host", async () => {
    const fetch = fakeFetch({ status: 200, body: tokenBody });
    const tokens = await wrikeApp({ ...options, fetch, now: () => 0 }).exchangeCode("code");
    expect(tokens).toEqual({ accessToken: "at", refreshToken: "rt", expiresAt: 3_600_000, host: "app-eu.wrike.com" });
    const call = fetch.calls[0]!;
    expect(call.url).toBe("https://login.wrike.com/oauth2/token");
    expect(Object.fromEntries(new URLSearchParams(call.body as string))).toEqual({
      client_id: "wr-cid",
      client_secret: "wr-secret",
      grant_type: "authorization_code",
      code: "code",
      redirect_uri: options.redirectUri,
    });
  });

  it("refuses a token whose host isn't Wrike's", async () => {
    const fetch = fakeFetch({ status: 200, body: { ...tokenBody, host: "evil.example" } });
    await expect(wrikeApp({ ...options, fetch }).exchangeCode("code")).rejects.toThrow(/isn.t one of its data centres/);
  });

  it("refuses a token naming another host under wrike.com", async () => {
    const fetch = fakeFetch({ status: 200, body: { ...tokenBody, host: "files.wrike.com" } });
    await expect(wrikeApp({ ...options, fetch }).exchangeCode("code")).rejects.toThrow(/isn.t one of its data centres/);
  });

  it("refreshes at the grant's own data centre, taking the new (rotated) refresh token", async () => {
    const fetch = fakeFetch({ status: 200, body: { ...tokenBody, access_token: "at2", refresh_token: "rt2" } });
    expect(await wrikeApp({ ...options, fetch, now: () => 0 }).refresh("rt", "app-eu.wrike.com")).toEqual({
      accessToken: "at2",
      refreshToken: "rt2",
      expiresAt: 3_600_000,
      host: "app-eu.wrike.com",
    });
    expect(fetch.calls[0]!.url).toBe("https://app-eu.wrike.com/oauth2/token");
    expect(Object.fromEntries(new URLSearchParams(fetch.calls[0]!.body as string))).toEqual({
      client_id: "wr-cid",
      client_secret: "wr-secret",
      grant_type: "refresh_token",
      refresh_token: "rt",
    });
  });

  it("says a refused refresh token is a dead grant, but not a refusal of our app", async () => {
    const refusal = async (status: number, body: unknown) =>
      (await wrikeApp({ ...options, fetch: fakeFetch({ status, body }) })
        .refresh("rt", "www.wrike.com")
        .catch((e: unknown) => e)) as OAuth2Error;
    expect((await refusal(400, { error: "invalid_grant" })).rejected).toBe(true);
    expect((await refusal(400, { error: "invalid_request", errorDescription: "Invalid refresh token" })).rejected).toBe(
      true,
    );
    expect(
      (await refusal(401, { error: "not_authorized", errorDescription: "Refresh token is invalid" })).rejected,
    ).toBe(true);
    expect((await refusal(401, { error: "invalid_client" })).rejected).toBe(false);
    expect((await refusal(500, {})).rejected).toBe(false);
    expect((await refusal(429, { error: "too_many_requests" })).rejected).toBe(false);
  });

  it("against a local fake, signs in, refreshes and checks hosts at the fake", async () => {
    const fetch = fakeFetch({ status: 200, body: { ...tokenBody, host: "localhost:8806" } });
    const app = wrikeApp({ ...options, baseUrl: "http://localhost:8806", fetch });
    expect(app.authorizeUrl({ state: "s" })).toMatch(/^http:\/\/localhost:8806\/oauth2\/authorize\/v4\?/);
    expect((await app.exchangeCode("c")).host).toBe("localhost:8806");
    expect(fetch.calls[0]!.url).toBe("http://localhost:8806/oauth2/token");
  });
});

describe("wrikeIdentity", () => {
  it("names the user and the account", async () => {
    const fetch = fakeFetch(
      {
        status: 200,
        body: { kind: "contacts", data: [{ id: "KUAAAAAA", firstName: "Ada", lastName: "Lovelace", me: true }] },
      },
      { status: 200, body: { kind: "accounts", data: [{ id: "IEAAAAAA", name: "Fabrikam" }] } },
    );
    expect(await wrikeIdentity({ token: "t", apiBase: "https://www.wrike.com/api/v4", fetch })).toEqual({
      userId: "KUAAAAAA",
      name: "Ada Lovelace",
      accountId: "IEAAAAAA",
      accountName: "Fabrikam",
    });
    expect(fetch.calls.map((c) => c.url)).toEqual([
      "https://www.wrike.com/api/v4/contacts?me=true",
      "https://www.wrike.com/api/v4/account",
    ]);
  });

  it("throws Wrike's 401 for a token it doesn't take", async () => {
    const fetch = fakeFetch({ status: 401, body: { error: "not_authorized" } });
    await expect(wrikeIdentity({ token: "t", apiBase: "https://www.wrike.com/api/v4", fetch })).rejects.toMatchObject({
      status: 401,
    });
  });
});
