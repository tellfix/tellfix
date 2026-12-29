import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { linearApp, LINEAR_SCOPES } from "./oauth.ts";

const options = {
  clientId: "lin-client",
  clientSecret: "shh",
  redirectUri: "https://api.example.com/api/integrations/linear/callback",
  now: () => 1_000_000,
};

const granted = {
  access_token: "lin_oauth_access",
  token_type: "Bearer",
  expires_in: 86399,
  scope: "read issues:create comments:create",
  refresh_token: "lin_refresh_1",
};

describe("linearApp", () => {
  it("asks only for what a destination needs", () => {
    expect([...LINEAR_SCOPES]).toEqual(["read", "issues:create", "comments:create"]);
  });

  it("builds the authorize URL: the app files the issues, and a workspace can always be picked", () => {
    const url = new URL(linearApp(options).authorizeUrl({ state: "signed.state" }));
    expect(`${url.origin}${url.pathname}`).toBe("https://linear.app/oauth/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "lin-client",
      redirect_uri: options.redirectUri,
      response_type: "code",
      scope: "read,issues:create,comments:create",
      state: "signed.state",
      actor: "app",
      prompt: "consent",
      update_scopes_on_existing_token: "true",
    });
    expect(url.toString()).not.toContain("shh");
  });

  it("exchanges the code with the client's credentials as Basic auth", async () => {
    const fetch = fakeFetch({ status: 200, body: granted });
    const tokens = await linearApp({ ...options, fetch }).exchangeCode("code-1");

    expect(tokens).toEqual({
      accessToken: "lin_oauth_access",
      refreshToken: "lin_refresh_1",
      expiresAt: 1_000_000 + 86399 * 1000,
      scopes: ["read", "issues:create", "comments:create"],
    });
    const call = fetch.calls[0]!;
    expect(call.url).toBe("https://api.linear.app/oauth/token");
    expect(call.headers.authorization).toBe(`Basic ${btoa("lin-client:shh")}`);
    expect(call.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(call.body as string))).toEqual({
      grant_type: "authorization_code",
      code: "code-1",
      redirect_uri: options.redirectUri,
    });
    expect(call.body).not.toContain("shh");
  });

  it("refreshes, and reads an array of scopes and a token that doesn't expire", async () => {
    const fetch = fakeFetch({ status: 200, body: { access_token: "old_style", scope: ["read", "write"] } });
    const tokens = await linearApp({ ...options, fetch }).refresh("lin_refresh_1");
    expect(tokens).toEqual({ accessToken: "old_style", scopes: ["read", "write"] });
    expect(Object.fromEntries(new URLSearchParams(fetch.calls[0]!.body as string))).toEqual({
      grant_type: "refresh_token",
      refresh_token: "lin_refresh_1",
    });
  });

  it("calls a refresh token Linear won't take a 401", async () => {
    const fetch = fakeFetch(
      { status: 400, body: { error: "invalid_grant", error_description: "refresh token is revoked" } },
      { status: 503, body: "upstream" },
      new TypeError("down"),
      { status: 200, body: { token_type: "Bearer" } },
    );
    const app = linearApp({ ...options, fetch });
    await expect(app.refresh("r")).rejects.toMatchObject({
      status: 401,
      code: "invalid_grant",
      message: "refresh token is revoked",
    });
    await expect(app.refresh("r")).rejects.toMatchObject({ status: 502 });
    await expect(app.refresh("r")).rejects.toMatchObject({ status: 502, message: "Couldn't reach Linear; try again" });
    await expect(app.exchangeCode("c")).rejects.toMatchObject({
      status: 502,
      message: "Linear returned no access token",
    });
  });
});
