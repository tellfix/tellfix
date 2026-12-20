import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import { JiraApiError } from "./client.ts";
import { JIRA_SCOPES, jiraApp } from "./oauth.ts";

const options = {
  clientId: "cid",
  clientSecret: "shh",
  redirectUri: "https://app.tellfix.app/api/integrations/jira/callback",
};

describe("jiraApp", () => {
  it("sends the browser to Atlassian's consent screen for the Jira API, with a refresh token", () => {
    const url = new URL(jiraApp(options).authorizeUrl({ state: "st" }));
    expect(url.origin + url.pathname).toBe("https://auth.atlassian.com/authorize");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      audience: "api.atlassian.com",
      client_id: "cid",
      scope: JIRA_SCOPES.join(" "),
      redirect_uri: options.redirectUri,
      state: "st",
      response_type: "code",
      prompt: "consent",
    });
    expect(JIRA_SCOPES).toContain("offline_access");
  });

  it("exchanges a code for tokens with a JSON body, and works out when they expire", async () => {
    const fetch = fakeFetch({ status: 200, body: { access_token: "at", refresh_token: "rt", expires_in: 3600 } });
    const before = Date.now();
    const tokens = await jiraApp({ ...options, fetch }).exchangeCode("code-1");
    expect(tokens).toMatchObject({ accessToken: "at", refreshToken: "rt" });
    expect(tokens.expiresAt).toBeGreaterThanOrEqual(before + 3600_000);
    expect(fetch.calls[0]).toMatchObject({
      url: "https://auth.atlassian.com/oauth/token",
      method: "POST",
      body: {
        grant_type: "authorization_code",
        code: "code-1",
        client_id: "cid",
        client_secret: "shh",
        redirect_uri: options.redirectUri,
      },
    });
  });

  it("refreshes, and reports a refresh token Atlassian won't take as a 401", async () => {
    const ok = fakeFetch({ status: 200, body: { access_token: "at2", refresh_token: "rt2", expires_in: 60 } });
    expect(await jiraApp({ ...options, fetch: ok }).refresh("rt1")).toMatchObject({
      accessToken: "at2",
      refreshToken: "rt2",
    });
    expect(ok.calls[0]?.body).toMatchObject({ grant_type: "refresh_token", refresh_token: "rt1" });

    const dead = fakeFetch({
      status: 403,
      body: { error: "invalid_grant", error_description: "Unknown or invalid refresh token." },
    });
    const err = await jiraApp({ ...options, fetch: dead })
      .refresh("rt1")
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JiraApiError);
    expect(err).toMatchObject({ status: 401, message: "Unknown or invalid refresh token." });

    const down = fakeFetch({ status: 503, body: {} });
    expect(
      await jiraApp({ ...options, fetch: down })
        .refresh("rt1")
        .catch((e: unknown) => e),
    ).toMatchObject({ status: 503 });
  });

  it("lists the sites the grant reaches, without a trailing slash", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: [
        { id: "c1", name: "acme", url: "https://acme.atlassian.net/", scopes: ["read:jira-work"] },
        { id: "c2", url: "https://beta.atlassian.net" },
        { name: "no id" },
      ],
    });
    const sites = await jiraApp({ ...options, fetch }).accessibleResources("at");
    expect(sites).toEqual([
      { id: "c1", name: "acme", url: "https://acme.atlassian.net", scopes: ["read:jira-work"] },
      { id: "c2", name: "https://beta.atlassian.net", url: "https://beta.atlassian.net", scopes: [] },
    ]);
    expect(fetch.calls[0]).toMatchObject({
      url: "https://api.atlassian.com/oauth/token/accessible-resources",
      headers: { authorization: "Bearer at" },
    });
  });
});
