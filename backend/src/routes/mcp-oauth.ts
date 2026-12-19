import type { McpConnectAnswer, McpConnectRequest } from "@tellfix/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";

import {
  AUTHORIZATION_CODE_LIFETIME_MS,
  AUTHORIZE_REQUEST_LIFETIME_MS,
  challengeLooksValid,
  clientFromId,
  clientFromRegistration,
  clientIdFor,
  clientSecretFor,
  clientSecretMatches,
  grantDeviceCode,
  openAuthorizationCode,
  openAuthorizeRequest,
  pkceMatches,
  redirectTarget,
  redirectUriRegistered,
  sealAuthorizationCode,
  sealAuthorizeRequest,
  STATE_MAX_LENGTH,
  AUTHORIZE_REQUEST_MAX_LENGTH,
  withParams,
  type RegisteredClient,
} from "../auth/mcp-oauth.ts";
import { hashToken, newDeviceCode, newToken, newUserCode } from "../auth/tokens.ts";
import { clientIp, type RateLimit } from "../lib/rate-limit.ts";
import { sessionOnly } from "../middleware/apiAuth.ts";
import { requireModule } from "../store/modules.ts";
import { CLI_TOKEN_IDLE_MS, cliTokenExpiry } from "../store/token-rules.ts";
import type { AppEnv } from "../types.ts";

// OAuth for MCP clients: how claude.ai, ChatGPT, Cursor, VS Code and the rest
// connect to /mcp with a person's approval instead of a pasted token. The
// metadata that points them here is in routes/mcp.ts; the helpers that sign
// what passes between the steps are in auth/mcp-oauth.ts.
//
//   1. POST /api/oauth/register  the client registers (RFC 7591)
//   2. GET  /api/oauth/authorize the person's browser arrives, and is sent
//                                 on to the dashboard's /connect page
//   3. POST /api/connect          they approve there (signed in as usual);
//                                 the answer is the client's redirect, code
//                                 and all
//   4. POST /api/oauth/token      the client trades the code and its PKCE
//                                 verifier for an API token
//
// The token is a CLI login's (kind `cli`): it lasts until 90 days pass
// without use, and is listed, and revoked, under API tokens.

export const AUTHORIZATION_CODE_GRANT = "authorization_code";

/** Where a person answers an MCP client's request, on the dashboard. */
const CONNECT_PATH = "/connect";

/** A client's token, as its owner sees it listed under API tokens. */
function tokenName(clientName: string): string {
  return `${clientName} (MCP)`;
}

// A user code is 8 of 20 letters; see USER_CODE_DRAWS in routes/oauth.ts.
const USER_CODE_DRAWS = 5;

type TokenError = "invalid_request" | "invalid_client" | "invalid_grant" | "unsupported_grant_type";

function tokenError(c: Context<AppEnv>, error: TokenError, description: string) {
  c.header("Cache-Control", "no-store");
  if (error === "invalid_client") {
    c.header("WWW-Authenticate", 'Basic realm="tellfix"');
    return c.json({ error, error_description: description }, 401);
  }
  return c.json({ error, error_description: description }, 400);
}

function secretOf(c: Context<AppEnv>): string {
  return c.get("deps").options.secret;
}

// --- 1. Registration -------------------------------------------------------

/** POST /api/oauth/register: any client may register; what it gets is an id
 *  that names its redirect URIs, so registering opens nothing by itself. */
export async function register(c: Context<AppEnv>, limit: RateLimit) {
  if (limit.limited(clientIp(c), Date.now())) return c.json({ error: "Too many requests" }, 429);
  const input: unknown = await c.req.json().catch(() => null);
  const client = clientFromRegistration(input);
  if ("error" in client) {
    return c.json({ error: client.error, error_description: client.description }, 400);
  }
  const secret = secretOf(c);
  const clientId = clientIdFor(client, secret);
  c.header("Cache-Control", "no-store");
  return c.json(
    {
      client_id: clientId,
      ...(client.authMethod !== "none" && {
        client_secret: clientSecretFor(clientId, secret),
        client_secret_expires_at: 0,
      }),
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: client.name,
      redirect_uris: client.redirectUris,
      grant_types: [AUTHORIZATION_CODE_GRANT],
      response_types: ["code"],
      token_endpoint_auth_method: client.authMethod,
    },
    201,
  );
}

// --- 2. Authorization ------------------------------------------------------

/** GET /api/oauth/authorize. Every mistake is answered here, never by
 *  redirecting: anyone can register a client with any redirect URI, so a
 *  redirect before the person has seen /connect would make this an open
 *  redirector (RFC 9700 4.11.2). Only their answer on /connect goes back. */
export function authorize(c: Context<AppEnv>) {
  const q = (name: string) => c.req.query(name);
  const secret = secretOf(c);
  const clientId = q("client_id");
  const client = clientId ? clientFromId(clientId, secret) : null;
  if (!clientId || !client) {
    return c.json({ error: "invalid_client", error_description: "Unknown client_id: register the client first" }, 400);
  }

  const asked = q("redirect_uri");
  const [onlyUri, ...otherUris] = client.redirectUris;
  const redirectUri = asked ?? (otherUris.length === 0 ? onlyUri : undefined);
  if (!redirectUri || !redirectUriRegistered(client.redirectUris, redirectUri)) {
    return c.json(
      { error: "invalid_request", error_description: "redirect_uri is not one this client registered" },
      400,
    );
  }

  const state = q("state");
  const back = (error: string, description: string) => c.json({ error, error_description: description }, 400);

  if (state !== undefined && state.length > STATE_MAX_LENGTH) {
    return back("invalid_request", `state must be at most ${STATE_MAX_LENGTH} characters`);
  }
  if (q("response_type") !== "code") return back("unsupported_response_type", "response_type must be code");
  const challenge = q("code_challenge");
  if (!challenge || !challengeLooksValid(challenge)) {
    return back("invalid_request", "A PKCE code_challenge is required");
  }
  if (q("code_challenge_method") !== "S256") return back("invalid_request", "code_challenge_method must be S256");
  const resource = q("resource");
  if (resource !== undefined && !resourceIsOurs(c, resource)) {
    return back("invalid_target", `resource must be ${mcpUrl(c)}`);
  }

  const request = sealAuthorizeRequest(
    {
      clientId,
      clientName: client.name,
      redirectUri,
      ...(state !== undefined && { state }),
      codeChallenge: challenge,
      expiresAt: Date.now() + AUTHORIZE_REQUEST_LIFETIME_MS,
    },
    secret,
  );
  const page = new URL(CONNECT_PATH, c.get("deps").options.dashboardOrigin);
  page.searchParams.set("request", request);
  return c.redirect(page.toString(), 302);
}

/** The OAuth issuer: this API. */
export function issuerOf(c: Context<AppEnv>): string {
  return withoutTrailingSlashes(c.get("deps").options.publicUrl);
}

/** The MCP endpoint, as clients are told to address it. */
export function mcpUrl(c: Context<AppEnv>): string {
  return `${issuerOf(c)}/mcp`;
}

function withoutTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end--;
  return url.slice(0, end);
}

/** RFC 8707: a client names the server it wants a token for. Ours is /mcp;
 *  the API's own origin is accepted too, as some clients send that. */
function resourceIsOurs(c: Context<AppEnv>, resource: string): boolean {
  const normalized = withoutTrailingSlashes(resource);
  return normalized === mcpUrl(c) || normalized === issuerOf(c);
}

// --- 3. The person's answer ------------------------------------------------

const answerSchema = z.object({
  request: z.string().min(1).max(AUTHORIZE_REQUEST_MAX_LENGTH),
  decision: z.enum(["approve", "deny"]),
});

function openRequest(c: Context<AppEnv>, token: string | undefined) {
  return token ? openAuthorizeRequest(token, secretOf(c), new Date()) : null;
}

/** A grant that is approved from the start, redeemed by the code's secret. */
async function approvedGrant(c: Context<AppEnv>, userId: string, clientName: string, grantSecret: string) {
  // Keyed so that the secret a code carries is not itself a device code.
  const tokens = requireModule(c.get("store"), "tokens");
  const now = new Date();
  const ip = clientIp(c);
  const input = {
    deviceCodeHash: await hashToken(grantDeviceCode(grantSecret, secretOf(c))),
    clientName: tokenName(clientName),
    ip: ip === "unknown" ? null : ip,
    expiresAt: new Date(now.getTime() + AUTHORIZATION_CODE_LIFETIME_MS),
  };
  for (let draw = 0; draw < USER_CODE_DRAWS; draw++) {
    const grant = await tokens.createGrant({ ...input, userCode: newUserCode() }, now);
    if (grant) return tokens.decideGrant(grant.userCode, { status: "approved", userId }, now);
  }
  return null;
}

/** /api/connect: an MCP client's request as the person answering it sees it.
 *  Dashboard session only, like answering a CLI login: a token must not be
 *  able to approve one. */
export const connectRoute = new Hono<AppEnv>()
  .use(sessionOnly)
  .get("/", (c) => {
    const request = openRequest(c, c.req.query("request"));
    if (!request) return c.json({ error: "This request has expired or is not valid" }, 404);
    return c.json<McpConnectRequest>({
      clientName: request.clientName,
      redirectTarget: redirectTarget(request.redirectUri),
      expiresAt: new Date(request.expiresAt).toISOString(),
    });
  })
  .post("/", async (c) => {
    const userId = c.get("authUser").token?.sub;
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    const parsed = answerSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "request and decision (approve or deny) are required" }, 400);
    const request = openRequest(c, parsed.data.request);
    if (!request) return c.json({ error: "This request has expired or is not valid" }, 404);

    const { redirectUri, state } = request;
    const iss = issuerOf(c);
    if (parsed.data.decision === "deny") {
      return c.json<McpConnectAnswer>({
        redirectTo: withParams(redirectUri, {
          error: "access_denied",
          error_description: "The request was denied",
          state,
          iss,
        }),
      });
    }

    const grantSecret = newDeviceCode();
    const grant = await approvedGrant(c, userId, request.clientName, grantSecret);
    if (!grant) return c.json({ error: "Could not approve the request: try again" }, 503);
    const code = sealAuthorizationCode(
      {
        grantSecret,
        clientId: request.clientId,
        redirectUri,
        codeChallenge: request.codeChallenge,
        expiresAt: Date.now() + AUTHORIZATION_CODE_LIFETIME_MS,
      },
      secretOf(c),
    );
    return c.json<McpConnectAnswer>({ redirectTo: withParams(redirectUri, { code, state, iss }) });
  });

// --- 4. The code for a token -----------------------------------------------

/** Who the client says it is at the token endpoint: HTTP Basic, or
 *  client_id (and client_secret) in the body. */
function clientCredentials(c: Context<AppEnv>, input: Record<string, unknown>) {
  const header = c.req.header("authorization") ?? "";
  const basic = header.slice(0, 6).toLowerCase() === "basic " ? header.slice(6).trim() : "";
  if (basic) {
    try {
      const decoded = atob(basic);
      const colon = decoded.indexOf(":");
      if (colon > 0) {
        return {
          id: decodeURIComponent(decoded.slice(0, colon)),
          secret: decodeURIComponent(decoded.slice(colon + 1)),
        };
      }
    } catch {
      return null;
    }
  }
  const id = typeof input.client_id === "string" ? input.client_id : undefined;
  const secret = typeof input.client_secret === "string" ? input.client_secret : undefined;
  return id ? { id, ...(secret !== undefined && { secret }) } : null;
}

function clientAuthenticates(client: RegisteredClient, clientId: string, given: string | undefined, secret: string) {
  if (client.authMethod === "none") return true;
  return given !== undefined && clientSecretMatches(clientId, given, secret);
}

/** POST /api/oauth/token with grant_type=authorization_code. */
export async function exchangeCode(c: Context<AppEnv>, input: Record<string, unknown>) {
  const secret = secretOf(c);
  const credentials = clientCredentials(c, input);
  const client = credentials ? clientFromId(credentials.id, secret) : null;
  if (!credentials || !client || !clientAuthenticates(client, credentials.id, credentials.secret, secret)) {
    return tokenError(c, "invalid_client", "Unknown client, or a wrong client secret");
  }

  const codeParam = typeof input.code === "string" ? input.code : "";
  const verifier = typeof input.code_verifier === "string" ? input.code_verifier : "";
  if (!codeParam || !verifier) return tokenError(c, "invalid_request", "code and code_verifier are required");
  const code = openAuthorizationCode(codeParam, secret, new Date());
  if (!code) return tokenError(c, "invalid_grant", "The code has expired or is not valid");
  if (code.clientId !== credentials.id) return tokenError(c, "invalid_grant", "The code was issued to another client");
  const redirectUri = typeof input.redirect_uri === "string" ? input.redirect_uri : undefined;
  if (redirectUri !== undefined && redirectUri !== code.redirectUri) {
    return tokenError(c, "invalid_grant", "redirect_uri does not match the authorization request");
  }
  if (!pkceMatches(verifier, code.codeChallenge)) {
    return tokenError(c, "invalid_grant", "code_verifier does not match the code_challenge");
  }

  const token = newToken();
  const tokens = requireModule(c.get("store"), "tokens");
  const made = await tokens.redeemGrant(await hashToken(grantDeviceCode(code.grantSecret, secret)), {
    tokenHash: await hashToken(token),
    name: tokenName(client.name),
    expiresAt: cliTokenExpiry(new Date()),
  });
  if (!made) return tokenError(c, "invalid_grant", "The code has already been used");
  c.header("Cache-Control", "no-store");
  return c.json({ access_token: token, token_type: "Bearer", expires_in: CLI_TOKEN_IDLE_MS / 1000 });
}
