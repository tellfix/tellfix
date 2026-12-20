import { errorMessage, type FetchLike } from "./destination.ts";
import { base64url, utf8 } from "./encoding.ts";
import { DEFAULT_TIMEOUT_MS } from "./http.ts";
import { isRecord, nonEmptyStr as str } from "./json.ts";

// The OAuth 2.0 authorization code grant with PKCE and refresh tokens, as
// tools with short-lived access tokens use it (Trello through Atlassian,
// Asana, Notion, monday.com, Basecamp and Wrike). Each tool gives its endpoints, scopes and
// whether its token endpoint takes JSON or a form; the rest is the same.

export interface OAuth2ClientOptions {
  clientId: string;
  clientSecret: string;
  /** Where the tool sends the browser back with `?code`: the app's redirect URL. */
  redirectUri: string;
  authorizeUrl: string;
  tokenUrl: string;
  /** Sent space-separated. */
  scopes: readonly string[];
  /** More query parameters for the authorize URL, such as `prompt`. */
  authorizeParams?: Record<string, string>;
  /** How the token endpoint takes its parameters. A form unless set. */
  tokenBody?: "json" | "form";
  /** Send `redirect_uri` with a refresh too, for a tool that asks for it there. */
  refreshRedirectUri?: boolean;
  /** How the client proves itself to the token endpoint: its id and secret
   *  in the body (the default), or as HTTP Basic (Notion). */
  clientAuth?: "body" | "basic";
  /** Whether the tool takes PKCE. On unless set; Notion doesn't. */
  pkce?: boolean;
  /** More headers for the token endpoint, such as Notion's `Notion-Version`. */
  tokenHeaders?: Record<string, string>;
  /** Hand back the rest of the token endpoint's answer as `details`. */
  keepDetails?: boolean;
  /** Take a token answer with no refresh token, as Notion may give one: its
   *  `refreshToken` is then empty, and the access token is kept until the
   *  tool rejects it. Without this, an answer with none is refused. */
  refreshTokenOptional?: boolean;
  /** What a token's lifetime is when the endpoint doesn't say (`expires_in`), in seconds. An hour unless set. */
  defaultExpiresIn?: number;
  /** Whether a refusal means the grant itself is dead, for a tool whose token
   *  endpoint doesn't say `invalid_grant` (`OAuth2Error.rejected`). */
  rejects?: (refusal: { status: number; code: string }) => boolean;
  /** The tool's name, for messages. */
  name: string;
  fetch?: FetchLike;
  now?: () => number;
}

/** What the token endpoint handed back. */
export interface OAuth2Tokens {
  accessToken: string;
  /** Empty only with `refreshTokenOptional`, when the endpoint sent none. */
  refreshToken: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** The rest of what the endpoint answered, without the tokens: who signed
   *  in, as some tools say there (Notion's workspace). */
  details?: Record<string, unknown>;
}

/**
 * The token endpoint refused, or couldn't be reached (`status` 0). `code` is
 * its `error` field; `rejected` is true when the grant itself is dead (an
 * `invalid_grant`, a revoked or used refresh token): only signing in again
 * brings it back. A refusal for anything else (the endpoint down, a bad
 * client secret, which some servers answer `unauthorized_client` or
 * `access_denied`) is ours to fix, so it isn't `rejected`: marking every
 * connection for a reconnect over a bad deploy would be worse.
 */
export class OAuth2Error extends Error {
  readonly status: number;
  readonly code: string;
  readonly #rejected: boolean | undefined;
  /** `rejected` overrides the reading of `code`, for a tool that words a dead grant its own way. */
  constructor(status: number, code: string, message: string, rejected?: boolean) {
    super(message);
    this.name = "OAuth2Error";
    this.status = status;
    this.code = code;
    this.#rejected = rejected;
  }
  get rejected(): boolean {
    return this.#rejected ?? this.code === "invalid_grant";
  }
}

export interface OAuth2Client {
  /** Where to send the browser. `state` comes back on the redirect: sign it,
   *  and refuse a redirect whose state isn't yours. The challenge is left out
   *  for a tool without PKCE. */
  authorizeUrl(params: { state: string; codeChallenge?: string }): string;
  /** The tokens for a code, proved with the PKCE verifier it was asked with
   *  (none for a tool without PKCE). */
  exchangeCode(code: string, codeVerifier?: string): Promise<OAuth2Tokens>;
  /** A fresh access token. Refresh tokens may be single-use: store the new
   *  one it returns (the old one is kept when none comes back). */
  refresh(refreshToken: string): Promise<OAuth2Tokens>;
}

export function oauth2Client(options: OAuth2ClientOptions): OAuth2Client {
  const now = options.now ?? Date.now;

  async function token(params: Record<string, string>, previous?: string): Promise<OAuth2Tokens> {
    const doFetch = options.fetch ?? fetch;
    // The client secret goes in the body or a header, never in a URL or a log of one.
    const basic = options.clientAuth === "basic";
    const all = basic ? params : { client_id: options.clientId, client_secret: options.clientSecret, ...params };
    const json = options.tokenBody === "json";
    let res: Response;
    try {
      res = await doFetch(options.tokenUrl, {
        method: "POST",
        headers: {
          "content-type": json ? "application/json" : "application/x-www-form-urlencoded",
          accept: "application/json",
          ...(basic && { authorization: `Basic ${btoa(`${options.clientId}:${options.clientSecret}`)}` }),
          ...options.tokenHeaders,
        },
        body: json ? JSON.stringify(all) : new URLSearchParams(all).toString(),
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
    } catch (err) {
      throw new OAuth2Error(0, "network", `${options.name} sign-in could not be reached: ${errorMessage(err)}`);
    }
    const body: unknown = await res.json().catch(() => null);
    const b = isRecord(body) ? body : {};
    const access = str(b.access_token);
    if (!res.ok || !access) {
      const code = str(b.error) ?? "";
      const description = str(b.error_description) ?? str(b.message);
      const rejected = options.rejects?.({ status: res.status, code });
      throw new OAuth2Error(
        res.status,
        code,
        description || code || `${options.name} sign-in answered HTTP ${res.status}`,
        rejected,
      );
    }
    const refresh = str(b.refresh_token) ?? previous;
    if (!refresh && !options.refreshTokenOptional) {
      throw new OAuth2Error(res.status, "no_refresh_token", `${options.name} returned no refresh token`);
    }
    const fallback = options.defaultExpiresIn ?? 3600;
    const expiresIn = typeof b.expires_in === "number" ? b.expires_in : Number(b.expires_in ?? fallback);
    const { access_token: _a, refresh_token: _r, ...details } = b;
    return {
      ...(options.keepDetails && { details }),
      accessToken: access,
      refreshToken: refresh ?? "",
      expiresAt: now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : fallback) * 1000,
    };
  }

  return {
    authorizeUrl({ state, codeChallenge }) {
      const pkce = options.pkce !== false;
      if (pkce && !codeChallenge) throw new Error(`${options.name} sign-in needs a PKCE challenge`);
      const url = new URL(options.authorizeUrl);
      url.search = new URLSearchParams({
        client_id: options.clientId,
        response_type: "code",
        redirect_uri: options.redirectUri,
        ...(options.scopes.length > 0 && { scope: options.scopes.join(" ") }),
        state,
        ...(pkce && codeChallenge && { code_challenge: codeChallenge, code_challenge_method: "S256" }),
        ...options.authorizeParams,
      }).toString();
      return url.toString();
    },
    exchangeCode(code, codeVerifier) {
      if (options.pkce !== false && !codeVerifier) {
        return Promise.reject(new Error(`${options.name} sign-in needs the PKCE verifier`));
      }
      return token({
        grant_type: "authorization_code",
        code,
        ...(options.pkce !== false && codeVerifier && { code_verifier: codeVerifier }),
        redirect_uri: options.redirectUri,
      });
    },
    refresh(refreshToken) {
      return token(
        {
          grant_type: "refresh_token",
          refresh_token: refreshToken,
          ...(options.refreshRedirectUri && { redirect_uri: options.redirectUri }),
        },
        refreshToken,
      );
    },
  };
}

/** The S256 PKCE challenge for a verifier. */
export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", utf8(verifier));
  return base64url(new Uint8Array(digest));
}
