import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { ClickupApiError, clickupErrorMessage } from "./client.ts";
import { clickupApp } from "./oauth.ts";

const options = {
  clientId: "CLIENT1",
  clientSecret: "shh",
  redirectUri: "https://api.example.com/api/integrations/clickup/callback",
};

describe("clickupApp", () => {
  it("builds the authorize URL with the client, redirect and state", () => {
    const url = new URL(clickupApp(options).authorizeUrl({ state: "signed.state" }));
    expect(`${url.origin}${url.pathname}`).toBe("https://app.clickup.com/api");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "CLIENT1",
      redirect_uri: options.redirectUri,
      state: "signed.state",
    });
    // The secret is for the exchange only.
    expect(url.toString()).not.toContain("shh");
  });

  it("takes another authorize URL, such as the local fake's", () => {
    const url = new URL(
      clickupApp({ ...options, authorizeUrl: "http://localhost:8793/api" }).authorizeUrl({ state: "s" }),
    );
    expect(`${url.origin}${url.pathname}`).toBe("http://localhost:8793/api");
  });

  it("exchanges the code with the client's credentials in the body", async () => {
    const fetch = fakeFetch({ status: 200, body: { access_token: "12345_abc" } });
    const token = await clickupApp({ ...options, fetch }).exchangeCode("code-1");

    expect(token).toBe("12345_abc");
    const call = fetch.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://api.clickup.com/api/v2/oauth/token");
    expect(call.body).toEqual({ client_id: "CLIENT1", client_secret: "shh", code: "code-1" });
    expect(call.headers["content-type"]).toBe("application/json");
    // No token yet, and the secret is never in the URL.
    expect(call.headers.authorization).toBeUndefined();
    expect(call.url).not.toContain("shh");
  });

  it("throws ClickUp's error for a code it won't take", async () => {
    const fetch = fakeFetch({ status: 401, body: { err: "Code invalid", ECODE: "OAUTH_014" } });
    const err = await clickupApp({ ...options, fetch })
      .exchangeCode("old")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ClickupApiError);
    expect((err as ClickupApiError).status).toBe(401);
    expect((err as ClickupApiError).message).toBe("Code invalid (OAUTH_014)");
  });

  it("throws when ClickUp answers without a token", async () => {
    const fetch = fakeFetch({ status: 200, body: {} });
    await expect(clickupApp({ ...options, fetch }).exchangeCode("c")).rejects.toThrow("no access token");
  });
});

describe("clickupErrorMessage", () => {
  it("uses ClickUp's message, else says what the status means", () => {
    expect(clickupErrorMessage(401, { err: "Token invalid", ECODE: "OAUTH_025" })).toBe("Token invalid (OAUTH_025)");
    expect(clickupErrorMessage(400, { err: "Status does not exist" })).toBe("Status does not exist");
    expect(clickupErrorMessage(401, null)).toBe("ClickUp rejected the token");
    expect(clickupErrorMessage(429, "")).toContain("rate limiting");
    expect(clickupErrorMessage(500, null)).toBe("ClickUp answered HTTP 500");
  });
});
