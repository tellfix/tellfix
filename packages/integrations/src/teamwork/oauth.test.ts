import { describe, expect, it } from "vitest";

import { OAuth2Error } from "../oauth2.ts";
import { fakeFetch } from "../test/fake-fetch.ts";
import { teamworkApp, teamworkIdentity } from "./oauth.ts";

const options = {
  clientId: "tw-cid",
  clientSecret: "tw-secret",
  redirectUri: "https://api.tellfix.app/api/integrations/teamwork/callback",
};
const tokenBody = {
  access_token: "tw-token",
  installation: {
    apiEndPoint: "https://acme.eu.teamwork.com/",
    company: { id: 1, name: "Acme" },
    id: 42,
    name: "Acme site",
    region: "EU",
    url: "http://acme.eu.teamwork.com/",
  },
  status: "ok",
};

describe("teamworkApp", () => {
  it("sends people to Teamwork's launchpad sign-in with the client id, redirect and state", () => {
    const url = new URL(teamworkApp(options).authorizeUrl({ state: "st" }));
    expect(`${url.origin}${url.pathname}`).toBe("https://www.teamwork.com/launchpad/login");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: "tw-cid",
      redirect_uri: options.redirectUri,
      state: "st",
    });
  });
  it("exchanges the code as JSON, keeping the installation's site", async () => {
    const fetch = fakeFetch({ status: 200, body: tokenBody });
    expect(await teamworkApp({ ...options, fetch }).exchangeCode("code")).toEqual({
      accessToken: "tw-token",
      apiBase: "https://acme.eu.teamwork.com",
      installation: { id: "42", name: "Acme" },
    });
    const call = fetch.calls[0]!;
    expect(call.url).toBe("https://www.teamwork.com/launchpad/v1/token.json");
    expect(call.headers["content-type"]).toBe("application/json");
    expect(call.body).toEqual({
      code: "code",
      client_id: "tw-cid",
      client_secret: "tw-secret",
      redirect_uri: options.redirectUri,
    });
  });
  it("refuses a site a token shouldn't go to", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { ...tokenBody, installation: { ...tokenBody.installation, apiEndPoint: "http://10.0.0.1/" } },
    });
    await expect(teamworkApp({ ...options, fetch }).exchangeCode("code")).rejects.toThrow(/Teamwork site/);
  });
  it("throws Teamwork's refusal as an OAuth2Error", async () => {
    const fetch = fakeFetch({
      status: 401,
      body: { errors: ["provided redirect_uri does not match the one in token"] },
    });
    const err = (await teamworkApp({ ...options, fetch })
      .exchangeCode("code")
      .catch((e: unknown) => e)) as OAuth2Error;
    expect(err).toBeInstanceOf(OAuth2Error);
    expect(err.status).toBe(401);
    expect(err.message).toBe("provided redirect_uri does not match the one in token");
  });
  it("against a local fake, signs in there and takes its own origin as the site", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: { ...tokenBody, installation: { ...tokenBody.installation, apiEndPoint: "http://localhost:8809/" } },
    });
    const app = teamworkApp({ ...options, baseUrl: "http://localhost:8809", fetch });
    expect(app.authorizeUrl({ state: "s" })).toMatch(/^http:\/\/localhost:8809\/launchpad\/login\?/);
    expect((await app.exchangeCode("c")).apiBase).toBe("http://localhost:8809");
    expect(fetch.calls[0]!.url).toBe("http://localhost:8809/launchpad/v1/token.json");
  });
});

describe("teamworkIdentity", () => {
  it("names the user", async () => {
    const fetch = fakeFetch({ status: 200, body: { person: { id: 9, firstName: "Ada", lastName: "Lovelace" } } });
    expect(await teamworkIdentity({ token: "t", apiBase: "https://acme.teamwork.com", fetch })).toEqual({
      userId: "9",
      name: "Ada Lovelace",
    });
    expect(fetch.calls[0]!.url).toBe("https://acme.teamwork.com/projects/api/v3/me.json");
  });
  it("throws Teamwork's 401 for a token it doesn't take", async () => {
    const fetch = fakeFetch({ status: 401, body: { MESSAGE: "Invalid token" } });
    await expect(teamworkIdentity({ token: "t", apiBase: "https://acme.teamwork.com", fetch })).rejects.toMatchObject({
      status: 401,
    });
  });
});
