import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { sign, verify } from "../lib/signed.ts";

// The pieces of OAuth 2.1 an MCP client (claude.ai, ChatGPT, Cursor, VS Code,
// Claude Code...) needs to connect to /mcp without anyone pasting a token:
// dynamic client registration (RFC 7591), the authorization code grant with
// PKCE (S256 only), and the redirect rules of RFC 8252. docs/mcp-server-spec.md
// has the whole flow.
//
// None of it adds a table. A registered client's id is its registration,
// signed; the request a person approves in the dashboard and the code the
// client exchanges are signed too. The one thing that must be stored, that a
// code is redeemed once, is a CLI login's device grant (RFC 8628) under
// another name: the code carries a secret whose hash is the grant's device
// code, and redeeming the grant deletes it.

/** Everything here is signed with the app secret under this label, so nothing
 *  signed for another purpose (a file link) can pass for one of these. */
const PURPOSE = "tellfix-mcp-oauth";

/** How long the dashboard's approval page may sit open. */
export const AUTHORIZE_REQUEST_LIFETIME_MS = 10 * 60_000;
/** How long an authorization code may wait to be exchanged. */
export const AUTHORIZATION_CODE_LIFETIME_MS = 5 * 60_000;

/** Longest client name kept: what the dashboard's token list can show. */
const CLIENT_NAME_MAX = 80;
// Small enough that a client's id, carried inside the approval request with
// the longest state, always fits the request the approval page sends back.
const REDIRECT_URIS_MAX = 5;
const REDIRECT_URI_MAX_LENGTH = 512;
/** Longest `state` a client may send; OAuth sets none, so this is ours. */
export const STATE_MAX_LENGTH = 1024;
/** Longest sealed approval request: what the limits above can make, and more. */
export const AUTHORIZE_REQUEST_MAX_LENGTH = 16_000;

type ClientAuthMethod = "none" | "client_secret_post" | "client_secret_basic";

/** A client as it registered: what its id says. */
export interface RegisteredClient {
  name: string;
  redirectUris: string[];
  authMethod: ClientAuthMethod;
}

/** What /api/oauth/authorize asked for, carried through the dashboard's
 *  approval page: who is asking, where the answer goes, and the PKCE
 *  challenge the code will be bound to. */
interface AuthorizeRequest {
  clientId: string;
  clientName: string;
  redirectUri: string;
  state?: string;
  codeChallenge: string;
  expiresAt: number;
}

/** A code, once opened: the grant it redeems and what it was issued for. */
interface AuthorizationCode {
  grantSecret: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  expiresAt: number;
}

function keyFor(secret: string): string {
  return `${PURPOSE}:${secret}`;
}

function seal(kind: string, data: Record<string, unknown>, secret: string): string {
  return sign(JSON.stringify({ k: kind, ...data }), keyFor(secret));
}

function unseal(kind: string, token: string, secret: string): Record<string, unknown> | null {
  const raw = verify(token, keyFor(secret));
  if (raw === null) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const record = value as Record<string, unknown>;
    return record.k === kind ? record : null;
  } catch {
    return null;
  }
}

const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const num = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);

// --- Redirect URIs ---------------------------------------------------------

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Schemes a redirect may never use: they run or read something instead of
 *  handing the code to an app. */
const BANNED_SCHEMES = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
  "about:",
  "ftp:",
  "ws:",
  "wss:",
]);

/**
 * Whether a client may register `raw` as a redirect URI: https anywhere,
 * http only to this machine (RFC 8252 7.3, a desktop client's local
 * listener), or an app's own scheme (RFC 8252 7.1: `cursor://`, `vscode://`).
 * No fragment, as OAuth requires.
 */
export function redirectUriAllowed(raw: string): boolean {
  if (raw.length > REDIRECT_URI_MAX_LENGTH) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.hash || raw.includes("#")) return false;
  if (url.protocol === "https:") return url.hostname !== "";
  if (url.protocol === "http:") return LOOPBACK_HOSTS.has(url.hostname);
  return !BANNED_SCHEMES.has(url.protocol);
}

/** Whether `given` is one of the client's redirect URIs. Exact, except that a
 *  loopback one may use any port, which a desktop client picks when it
 *  starts listening (RFC 8252 7.3). */
export function redirectUriRegistered(registered: readonly string[], given: string): boolean {
  if (registered.includes(given)) return true;
  let wanted: URL;
  try {
    wanted = new URL(given);
  } catch {
    return false;
  }
  if (wanted.protocol !== "http:" || !LOOPBACK_HOSTS.has(wanted.hostname)) return false;
  return registered.some((uri) => {
    try {
      const known = new URL(uri);
      return (
        known.protocol === "http:" &&
        known.hostname === wanted.hostname &&
        known.pathname === wanted.pathname &&
        known.search === wanted.search
      );
    } catch {
      return false;
    }
  });
}

/** Where a redirect URI sends the person, as the approval page names it: a
 *  site's host, or an app's scheme. */
export function redirectTarget(uri: string): string {
  const url = new URL(uri);
  if (url.protocol === "https:" || url.protocol === "http:") return url.host;
  return url.protocol.slice(0, -1);
}

// --- Clients ---------------------------------------------------------------

type RegistrationError = { error: "invalid_redirect_uri" | "invalid_client_metadata"; description: string };

/** RFC 7591: a client's registration request, checked, as the client it
 *  makes; or the error to answer with. Only what a public or confidential
 *  authorization-code client needs is kept. */
export function clientFromRegistration(body: unknown): RegisteredClient | RegistrationError {
  const input = typeof body === "object" && body !== null ? (body as Record<string, unknown>) : {};
  const uris = input.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > REDIRECT_URIS_MAX) {
    return {
      error: "invalid_redirect_uri",
      description: `redirect_uris must list 1 to ${REDIRECT_URIS_MAX} URIs`,
    };
  }
  const redirectUris: string[] = [];
  for (const uri of uris) {
    if (typeof uri !== "string" || !redirectUriAllowed(uri)) {
      return {
        error: "invalid_redirect_uri",
        description: `Not an allowed redirect URI: ${String(uri).slice(0, 200)}. Use https, http on localhost, or an app's own scheme`,
      };
    }
    if (!redirectUris.includes(uri)) redirectUris.push(uri);
  }

  // Left out, each means what this server does; given, it must include it.
  const lists = (value: unknown, wanted: string) =>
    value === undefined || (Array.isArray(value) && value.includes(wanted));
  if (!lists(input.grant_types, "authorization_code")) {
    return { error: "invalid_client_metadata", description: "grant_types must include authorization_code" };
  }
  if (!lists(input.response_types, "code")) {
    return { error: "invalid_client_metadata", description: "response_types must include code" };
  }

  const asked = str(input.token_endpoint_auth_method);
  const authMethod: ClientAuthMethod =
    asked === "client_secret_post" || asked === "client_secret_basic" ? asked : "none";

  const rawName = str(input.client_name)?.replace(/\s+/g, " ").trim();
  const name = (rawName || hostOf(redirectUris[0]) || "An MCP client").slice(0, CLIENT_NAME_MAX);
  return { name, redirectUris, authMethod };
}

function hostOf(uri: string | undefined): string | undefined {
  if (!uri) return undefined;
  try {
    return redirectTarget(uri);
  } catch {
    return undefined;
  }
}

/** The client id for a registration: the registration itself, signed. */
export function clientIdFor(client: RegisteredClient, secret: string): string {
  return seal("client", { n: client.name, r: client.redirectUris, a: client.authMethod }, secret);
}

/** The client an id names, or null for an id this server never issued. */
export function clientFromId(clientId: string, secret: string): RegisteredClient | null {
  const sealed = unseal("client", clientId, secret);
  if (!sealed) return null;
  const name = str(sealed.n);
  const uris = sealed.r;
  const authMethod = str(sealed.a);
  if (!name || !Array.isArray(uris) || !uris.every((uri) => typeof uri === "string")) return null;
  if (authMethod !== "none" && authMethod !== "client_secret_post" && authMethod !== "client_secret_basic") {
    return null;
  }
  return { name, redirectUris: uris as string[], authMethod };
}

/**
 * The device code a code's grant is stored under. Not the grant secret
 * itself: a code is signed, not encrypted, so anyone holding one can read
 * the secret in it, and a device grant stored under that secret's hash could
 * then be redeemed as a CLI login (POST /api/oauth/token with the device
 * code grant), with no PKCE verifier. Only this server can make this one.
 */
export function grantDeviceCode(grantSecret: string, secret: string): string {
  return createHmac("sha256", keyFor(secret)).update(`grant:${grantSecret}`).digest("base64url");
}

/** A confidential client's secret: derived from its id, so it is never stored
 *  and only this server can make it. */
export function clientSecretFor(clientId: string, secret: string): string {
  return createHmac("sha256", keyFor(secret)).update(`client-secret:${clientId}`).digest("base64url");
}

export function clientSecretMatches(clientId: string, given: string, secret: string): boolean {
  const expected = Buffer.from(clientSecretFor(clientId, secret));
  const actual = Buffer.from(given);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

// --- PKCE ------------------------------------------------------------------

const PKCE_VALUE = /^[A-Za-z0-9\-._~]{43,128}$/;

/** Whether a code_challenge can be an S256 one: 43 base64url characters. */
export function challengeLooksValid(challenge: string): boolean {
  return /^[A-Za-z0-9\-_]{43}$/.test(challenge);
}

/** RFC 7636 4.6, S256: whether the verifier is the one the challenge was made from. */
export function pkceMatches(verifier: string, challenge: string): boolean {
  if (!PKCE_VALUE.test(verifier)) return false;
  const made = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const expected = Buffer.from(challenge);
  return made.length === expected.length && timingSafeEqual(made, expected);
}

// --- The approval request and the code -------------------------------------

export function sealAuthorizeRequest(request: AuthorizeRequest, secret: string): string {
  return seal(
    "authorize",
    {
      c: request.clientId,
      n: request.clientName,
      u: request.redirectUri,
      ...(request.state !== undefined && { s: request.state }),
      ch: request.codeChallenge,
      x: request.expiresAt,
    },
    secret,
  );
}

/** The request the approval page was opened with; null when it is not one
 *  this server made, or it has run out. */
export function openAuthorizeRequest(token: string, secret: string, now: Date): AuthorizeRequest | null {
  const sealed = unseal("authorize", token, secret);
  if (!sealed) return null;
  const clientId = str(sealed.c);
  const clientName = str(sealed.n);
  const redirectUri = str(sealed.u);
  const codeChallenge = str(sealed.ch);
  const expiresAt = num(sealed.x);
  const state = str(sealed.s);
  if (!clientId || !clientName || !redirectUri || !codeChallenge || expiresAt === undefined) return null;
  if (expiresAt <= now.getTime()) return null;
  return { clientId, clientName, redirectUri, codeChallenge, expiresAt, ...(state !== undefined && { state }) };
}

export function sealAuthorizationCode(code: AuthorizationCode, secret: string): string {
  return seal(
    "code",
    { g: code.grantSecret, c: code.clientId, u: code.redirectUri, ch: code.codeChallenge, x: code.expiresAt },
    secret,
  );
}

export function openAuthorizationCode(token: string, secret: string, now: Date): AuthorizationCode | null {
  const sealed = unseal("code", token, secret);
  if (!sealed) return null;
  const grantSecret = str(sealed.g);
  const clientId = str(sealed.c);
  const redirectUri = str(sealed.u);
  const codeChallenge = str(sealed.ch);
  const expiresAt = num(sealed.x);
  if (!grantSecret || !clientId || !redirectUri || !codeChallenge || expiresAt === undefined) return null;
  if (expiresAt <= now.getTime()) return null;
  return { grantSecret, clientId, redirectUri, codeChallenge, expiresAt };
}

/** `uri` with these query parameters added, as OAuth answers a redirect. */
export function withParams(uri: string, params: Record<string, string | undefined>): string {
  const url = new URL(uri);
  for (const [name, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(name, value);
  return url.toString();
}
