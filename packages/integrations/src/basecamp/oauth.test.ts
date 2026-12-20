import { describe, expect, it } from "vitest";

import { OAuth2Error } from "../oauth2.ts";
import { fakeFetch } from "../test/fake-fetch.ts";
import { BASECAMP_USER_AGENT } from "./client.ts";
import { basecampApp, basecampAuthorization } from "./oauth.ts";

const options = {
  clientId: "bc-cid",
  clientSecret: "bc-secret",
  redirectUri: "https://api.tellfix.app/api/integrations/basecamp/callback",
};

describe("basecampApp", () => {
  it("sends people to Launchpad's authorize page with a code request and the state, no scopes or PKCE", () => {
    const url = new URL(basecampApp(options).authorizeUrl({ state: "st" }));
    expect(`${url.origin}${url.pathname}`).toBe("https://launchpad.37signals.com/authorization/new");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "bc-cid",
      response_type: "code",
      redirect_uri: options.redirectUri,
      state: "st",
    });
  });

  it("exchanges the code at Launchpad's token endpoint as a form, naming Tellfix", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { access_token: "at", token_type: "Bearer", expires_in: 1209600, refresh_token: "rt" },
    });
    const tokens = await basecampApp({ ...options, fetch, now: () => 0 }).exchangeCode("code");
    expect(tokens).toEqual({ accessToken: "at", refreshToken: "rt", expiresAt: 1_209_600_000 });
    const call = fetch.calls[0]!;
    expect(call.url).toBe("https://launchpad.37signals.com/authorization/token");
    expect(call.headers["user-agent"]).toBe(BASECAMP_USER_AGENT);
    expect(Object.fromEntries(new URLSearchParams(call.body as string))).toEqual({
      client_id: "bc-cid",
      client_secret: "bc-secret",
      grant_type: "authorization_code",
      code: "code",
      redirect_uri: options.redirectUri,
    });
  });

  it("refreshes, keeping the refresh token it hands back", async () => {
    const fetch = fakeFetch({ status: 200, body: { access_token: "at2", expires_in: 1209600, refresh_token: "rt2" } });
    expect(await basecampApp({ ...options, fetch, now: () => 0 }).refresh("rt")).toEqual({
      accessToken: "at2",
      refreshToken: "rt2",
      expiresAt: 1_209_600_000,
    });
    expect(Object.fromEntries(new URLSearchParams(fetch.calls[0]!.body as string))).toEqual({
      client_id: "bc-cid",
      client_secret: "bc-secret",
      grant_type: "refresh_token",
      refresh_token: "rt",
    });
  });

  it("says a refused refresh token is a dead grant, whatever Launchpad calls it, but not a refusal of our app", async () => {
    const refusal = async (status: number, body: unknown) =>
      (await basecampApp({ ...options, fetch: fakeFetch({ status, body }) })
        .refresh("rt")
        .catch((e: unknown) => e)) as OAuth2Error;
    expect((await refusal(400, { error: "authorization_expired" })).rejected).toBe(true);
    expect((await refusal(401, {})).rejected).toBe(false);
    expect((await refusal(400, { error: "invalid_grant" })).rejected).toBe(true);
    expect((await refusal(401, { error: "invalid_client" })).rejected).toBe(false);
    expect((await refusal(500, {})).rejected).toBe(false);
    expect((await refusal(429, {})).rejected).toBe(false);
    expect(await refusal(400, {})).toBeInstanceOf(OAuth2Error);
  });
});

describe("basecampAuthorization", () => {
  it("reads who signed in and keeps only their Basecamp 4 accounts, by name", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        expires_at: "2026-12-30T12:00:00-06:00",
        identity: { id: 9999999, first_name: "Ada", last_name: "Lovelace", email_address: "ada@example.com" },
        accounts: [
          {
            product: "bc3",
            id: 2,
            name: "Zeta Co",
            href: "https://3.basecampapi.com/2",
            app_href: "https://3.basecamp.com/2",
          },
          { product: "bcx", id: 3, name: "Old Basecamp 2", href: "https://basecamp.com/3/api/v1" },
          {
            product: "bc3",
            id: 1,
            name: "Acme",
            href: "https://3.basecampapi.com/1",
            app_href: "https://3.basecamp.com/1",
          },
        ],
      },
    });
    expect(await basecampAuthorization({ token: "t", fetch })).toEqual({
      identity: { id: "9999999", name: "Ada Lovelace" },
      accounts: [
        { id: "1", name: "Acme" },
        { id: "2", name: "Zeta Co" },
      ],
    });
    expect(fetch.calls[0]!.url).toBe("https://launchpad.37signals.com/authorization.json");
    expect(fetch.calls[0]!.headers.authorization).toBe("Bearer t");
    expect(fetch.calls[0]!.headers["user-agent"]).toBe(BASECAMP_USER_AGENT);
  });

  it("throws Launchpad's status for a token it won't take", async () => {
    await expect(
      basecampAuthorization({ token: "t", fetch: fakeFetch({ status: 401, body: { error: "invalid_token" } }) }),
    ).rejects.toMatchObject({ status: 401 });
  });
});
