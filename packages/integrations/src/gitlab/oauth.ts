import type { FetchLike } from "../destination.ts";
import { DEFAULT_TIMEOUT_MS } from "../http.ts";
import { GITLAB_URL, GitlabApiError, gitlabErrorMessage, isRecord, readJson, str, unreachable } from "./client.ts";

/**
 * `api` is the only scope that creates issues and project webhooks:
 * `read_api` can do neither.
 */
export const GITLAB_SCOPES = ["api"] as const;

export interface GitlabAppOptions {
  clientId: string;
  clientSecret: string;
  /** Where GitLab sends the browser back with `?code`. The app's redirect URI. */
  redirectUri: string;
  /** The server the app is registered on. Default https://gitlab.com. */
  baseUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

/** A user's tokens. GitLab's access tokens last two hours; using the refresh
 *  token makes a new pair and ends the old one. */
export interface GitlabTokens {
  accessToken: string;
  refreshToken?: string;
  /** When the access token stops working, in ms since the epoch. */
  expiresAt?: number;
}

/** Signing in to GitLab with OAuth 2.0 and PKCE. The token calls throw
 *  `GitlabApiError`; a code or refresh token GitLab no longer takes is a 401. */
export interface GitlabApp {
  /** Where to send the browser. `state` comes back on the redirect: sign it,
   *  and refuse a redirect whose state isn't yours. `codeChallenge` is the
   *  S256 challenge of the verifier `exchangeCode` is then given. */
  authorizeUrl(params: { state: string; codeChallenge: string }): string;
  exchangeCode(code: string, codeVerifier: string): Promise<GitlabTokens>;
  refresh(refreshToken: string): Promise<GitlabTokens>;
}

export function gitlabApp(options: GitlabAppOptions): GitlabApp {
  const baseUrl = options.baseUrl ?? GITLAB_URL;
  const now = options.now ?? Date.now;

  async function token(form: Record<string, string>): Promise<GitlabTokens> {
    const doFetch = options.fetch ?? fetch;
    let res: Response;
    try {
      res = await doFetch(`${baseUrl}/oauth/token`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
        // In the body, never in a URL, where it could end up in a log.
        body: new URLSearchParams({
          client_id: options.clientId,
          client_secret: options.clientSecret,
          ...form,
        }).toString(),
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
    } catch (err) {
      throw unreachable(err);
    }
    const body = await readJson(res);
    if (!res.ok) {
      const code = isRecord(body) ? str(body.error) : undefined;
      // invalid_grant: the code or refresh token is used up, expired or revoked.
      const status = code === "invalid_grant" ? 401 : res.status >= 500 ? 502 : res.status;
      throw new GitlabApiError(status, gitlabErrorMessage(res.status, body));
    }
    const accessToken = isRecord(body) ? str(body.access_token) : undefined;
    if (!isRecord(body) || !accessToken) throw new GitlabApiError(502, "GitLab returned no access token");
    const refreshToken = str(body.refresh_token);
    const expiresIn = typeof body.expires_in === "number" ? body.expires_in : undefined;
    return {
      accessToken,
      ...(refreshToken && { refreshToken }),
      ...(expiresIn !== undefined && { expiresAt: now() + expiresIn * 1000 }),
    };
  }

  return {
    authorizeUrl({ state, codeChallenge }) {
      const url = new URL(`${baseUrl}/oauth/authorize`);
      url.search = new URLSearchParams({
        client_id: options.clientId,
        redirect_uri: options.redirectUri,
        response_type: "code",
        scope: GITLAB_SCOPES.join(" "),
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      }).toString();
      return url.toString();
    },
    exchangeCode(code, codeVerifier) {
      return token({
        grant_type: "authorization_code",
        code,
        code_verifier: codeVerifier,
        redirect_uri: options.redirectUri,
      });
    },
    // No redirect URI: a refresh isn't tied to one, and a caller refreshing
    // in the background may not know it.
    refresh(refreshToken) {
      return token({ grant_type: "refresh_token", refresh_token: refreshToken });
    },
  };
}
