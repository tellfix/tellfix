import type { FetchLike } from "../destination.ts";
import { oauth2Client, type OAuth2Tokens } from "../oauth2.ts";
import { WRIKE_DEFAULT_HOST, WrikeApiError, dataOf, idOf, str, wrikeApiBase, wrikeRequest } from "./client.ts";

// Wrike's OAuth 2.0 (https://developers.wrike.com/oauth-20-authorization/),
// for an app made in the Wrike App Console. People approve it at
// login.wrike.com/oauth2/authorize/v4, choosing the account; the token
// endpoint takes a form with the client secret in it. There is no PKCE.
// Access tokens last an hour (`expires_in`, which Wrike sends as a string).
// Every refresh answers a new refresh token and voids the old one, so the
// backend stores the new one before anything else uses the grant
// (oauth-tokens.ts). The token response also names the `host` of the
// account's data centre: the API is there, and Wrike asks for refreshes to
// go there too (its guide's example posts to login.wrike.com, which serves
// the US data centre; the host is what its note asks for). Wrike doesn't
// document its refusal bodies, so a refusal of a refresh that isn't about
// our app counts as a dead grant.

export const WRIKE_LOGIN_URL = "https://login.wrike.com";
/** Everything the user can do, which creating tasks, reading workflows and
 *  managing webhooks need. Wrike separates scopes with commas. */
export const WRIKE_SCOPE = "Default";
/** Refusals that are about our app, not the person's grant. Not
 *  invalid_request: Wrike doesn't document what a dead refresh token gets,
 *  and that code is the usual answer to one. */
const OURS = new Set(["invalid_client", "unauthorized_client", "unsupported_grant_type", "invalid_scope"]);

export interface WrikeAppOptions {
  clientId: string;
  clientSecret: string;
  /** Where Wrike sends the browser back with `?code`: the app's redirect URL. */
  redirectUri: string;
  /** Wrike unless set, e.g. to the local fake, which serves the sign-in, the
   *  token endpoint and the API from one address. */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

/** A token set, with the data centre its account is in. */
export interface WrikeTokens extends OAuth2Tokens {
  host: string;
}

export interface WrikeApp {
  authorizeUrl(params: { state: string }): string;
  /** Throws `OAuth2Error`, or `Error` for a host outside Wrike. */
  exchangeCode(code: string): Promise<WrikeTokens>;
  /** At the grant's own data centre. Throws `OAuth2Error`. */
  refresh(refreshToken: string, host: string): Promise<WrikeTokens>;
}

/** Signing in to Wrike as our App Console app. */
export function wrikeApp(options: WrikeAppOptions): WrikeApp {
  const login = options.baseUrl ?? WRIKE_LOGIN_URL;
  const client = (tokenUrl: string) =>
    oauth2Client({
      name: "Wrike",
      clientId: options.clientId,
      clientSecret: options.clientSecret,
      redirectUri: options.redirectUri,
      authorizeUrl: `${login}/oauth2/authorize/v4`,
      tokenUrl,
      scopes: [],
      authorizeParams: { scope: WRIKE_SCOPE },
      pkce: false,
      tokenBody: "form",
      keepDetails: true,
      defaultExpiresIn: 3600,
      // Only a refusal that names a code, and not one about our own app: a
      // wrong client secret must not mark every connection at once.
      rejects: ({ status, code }) => status >= 400 && status < 500 && status !== 429 && !!code && !OURS.has(code),
      ...(options.fetch && { fetch: options.fetch }),
      ...(options.now && { now: options.now }),
    });
  /** The tokens with their host, checked to be Wrike's (or the fake's). */
  const withHost = (tokens: OAuth2Tokens, fallback: string): WrikeTokens => {
    const named = str(tokens.details?.host)?.trim().toLowerCase();
    const host = named || fallback;
    wrikeApiBase(host, options.baseUrl);
    const { details: _details, ...rest } = tokens;
    return { ...rest, host };
  };
  const defaultHost = options.baseUrl ? new URL(options.baseUrl).host : WRIKE_DEFAULT_HOST;
  return {
    authorizeUrl: ({ state }) => client(`${login}/oauth2/token`).authorizeUrl({ state }),
    async exchangeCode(code) {
      return withHost(await client(`${login}/oauth2/token`).exchangeCode(code), defaultHost);
    },
    async refresh(refreshToken, host) {
      // The host was checked when it was stored; checked again before use.
      const base = wrikeApiBase(host, options.baseUrl);
      const origin = base.slice(0, -"/api/v4".length);
      return withHost(await client(`${origin}/oauth2/token`).refresh(refreshToken), host);
    },
  };
}

/** Who a token is, in which Wrike account. */
export interface WrikeIdentity {
  userId: string;
  name: string;
  accountId: string;
  accountName: string;
}

/** The token's user (`GET /contacts?me=true`) and account (`GET /account`).
 *  Throws `WrikeApiError`; a 401 is a token Wrike no longer takes. */
export async function wrikeIdentity(opts: {
  token: string;
  apiBase: string;
  fetch?: FetchLike;
}): Promise<WrikeIdentity> {
  const via = { token: opts.token, apiBase: opts.apiBase, ...(opts.fetch && { fetch: opts.fetch }) };
  const me = await wrikeRequest({ ...via, method: "GET", path: "/contacts?me=true" });
  if (me.status !== 200) throw new WrikeApiError(me.status, me.body);
  const account = await wrikeRequest({ ...via, method: "GET", path: "/account" });
  if (account.status !== 200) throw new WrikeApiError(account.status, account.body);
  const person = dataOf(me.body)[0];
  const acc = dataOf(account.body)[0];
  const userId = idOf(person?.id);
  const accountId = idOf(acc?.id);
  if (!person || !userId || !acc || !accountId)
    throw new WrikeApiError(502, "Wrike returned an unexpected contact or account body");
  const name = [str(person.firstName), str(person.lastName)].filter(Boolean).join(" ").trim();
  return { userId, name: name || userId, accountId, accountName: str(acc.name) || accountId };
}
