import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  clientFromId,
  clientFromRegistration,
  clientIdFor,
  openAuthorizationCode,
  openAuthorizeRequest,
  pkceMatches,
  redirectTarget,
  redirectUriAllowed,
  redirectUriRegistered,
  sealAuthorizationCode,
  sealAuthorizeRequest,
} from "./mcp-oauth.ts";

const SECRET = "test-secret";

describe("redirect URIs an MCP client may register", () => {
  it.each([
    "https://claude.ai/api/mcp/auth_callback",
    "https://chatgpt.com/connector_platform_oauth_redirect",
    "http://localhost:33418/callback",
    "http://127.0.0.1/callback",
    "http://[::1]:8080/cb",
    "cursor://anysphere.cursor-retrieval/oauth/callback",
    "vscode://vscode.github-authentication/did-authenticate",
  ])("takes %s", (uri) => {
    expect(redirectUriAllowed(uri)).toBe(true);
  });

  it.each([
    "http://evil.test/cb",
    "javascript:alert(1)",
    "data:text/html,hi",
    "file:///etc/passwd",
    "https://good.test/cb#frag",
    "not a url",
  ])("refuses %s", (uri) => {
    expect(redirectUriAllowed(uri)).toBe(false);
  });

  it("matches exactly, except for the port of a loopback one (RFC 8252 7.3)", () => {
    const registered = ["http://127.0.0.1:1000/callback", "https://app.test/cb"];
    expect(redirectUriRegistered(registered, "https://app.test/cb")).toBe(true);
    expect(redirectUriRegistered(registered, "http://127.0.0.1:54321/callback")).toBe(true);
    expect(redirectUriRegistered(registered, "http://127.0.0.1:54321/other")).toBe(false);
    expect(redirectUriRegistered(registered, "http://localhost:1000/callback")).toBe(false);
    expect(redirectUriRegistered(registered, "https://app.test:8443/cb")).toBe(false);
    expect(redirectUriRegistered(registered, "https://app.test/cb?x=1")).toBe(false);
  });

  it("names where approving sends the person", () => {
    expect(redirectTarget("https://claude.ai/api/mcp/auth_callback")).toBe("claude.ai");
    expect(redirectTarget("cursor://anysphere.cursor-retrieval/oauth/callback")).toBe("cursor");
  });
});

describe("registered clients", () => {
  it("are their signed id, which only this server can make or read", () => {
    const client = clientFromRegistration({ client_name: "  Claude  ", redirect_uris: ["https://claude.ai/cb"] });
    if ("error" in client) throw new Error(client.description);
    expect(client).toEqual({ name: "Claude", redirectUris: ["https://claude.ai/cb"], authMethod: "none" });
    const id = clientIdFor(client, SECRET);
    expect(clientFromId(id, SECRET)).toEqual(client);
    expect(clientFromId(id, "another-secret")).toBeNull();
    expect(clientFromId(`${id.slice(0, -2)}xx`, SECRET)).toBeNull();
  });

  it("are named after their redirect when they give no name", () => {
    const client = clientFromRegistration({ redirect_uris: ["https://app.test/cb"] });
    expect(client).toMatchObject({ name: "app.test" });
  });

  it("must ask for the authorization code grant", () => {
    expect(
      clientFromRegistration({ redirect_uris: ["https://app.test/cb"], grant_types: ["client_credentials"] }),
    ).toMatchObject({ error: "invalid_client_metadata" });
    expect(clientFromRegistration({ redirect_uris: [] })).toMatchObject({ error: "invalid_redirect_uri" });
  });

  it("cannot pass one sealed thing off as another", () => {
    const client = clientFromRegistration({ redirect_uris: ["https://app.test/cb"] });
    if ("error" in client) throw new Error(client.description);
    const id = clientIdFor(client, SECRET);
    expect(openAuthorizationCode(id, SECRET, new Date())).toBeNull();
    expect(openAuthorizeRequest(id, SECRET, new Date())).toBeNull();
  });
});

describe("approval requests and codes", () => {
  it("expire", () => {
    const now = new Date("2026-12-06T12:00:00Z");
    const later = new Date(now.getTime() + 60_000);
    const request = sealAuthorizeRequest(
      {
        clientId: "c",
        clientName: "n",
        redirectUri: "https://a.test/cb",
        codeChallenge: "x",
        expiresAt: later.getTime(),
      },
      SECRET,
    );
    expect(openAuthorizeRequest(request, SECRET, now)).toMatchObject({ clientId: "c" });
    expect(openAuthorizeRequest(request, SECRET, later)).toBeNull();

    const code = sealAuthorizationCode(
      {
        grantSecret: "g",
        clientId: "c",
        redirectUri: "https://a.test/cb",
        codeChallenge: "x",
        expiresAt: later.getTime(),
      },
      SECRET,
    );
    expect(openAuthorizationCode(code, SECRET, now)).toMatchObject({ grantSecret: "g" });
    expect(openAuthorizationCode(code, SECRET, later)).toBeNull();
  });
});

describe("PKCE", () => {
  it("matches only the verifier the S256 challenge was made from", () => {
    const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    expect(challenge).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    expect(pkceMatches(verifier, challenge)).toBe(true);
    expect(pkceMatches(`${verifier.slice(0, -1)}A`, challenge)).toBe(false);
    expect(pkceMatches("short", challenge)).toBe(false);
  });
});
