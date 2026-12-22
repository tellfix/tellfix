import type { FetchLike } from "../destination.ts";
import { DEFAULT_TIMEOUT_MS } from "../http.ts";
import { isRecord } from "../json.ts";
import { LINEAR_API, LinearApiError, readJson, str } from "./client.ts";

export const LINEAR_AUTHORIZE_URL = "https://linear.app/oauth/authorize";

/**
 * What a destination needs and no more: read teams, labels and states for the
 * pickers and an issue's state for sync, create and update issues, and post
 * comments when comment sync is enabled. No `admin`: the webhook that reports
 * state and comment changes is the app's own, set in its settings, so no
 * workspace has to let Tellfix manage its webhooks.
 */
export const LINEAR_SCOPES = ["read", "issues:create", "comments:create"] as const;

export interface LinearAppOptions {
  clientId: string;
  clientSecret: string;
  /** Where Linear sends the browser back with `?code`. One of the app's
   *  callback URLs. */
  redirectUri: string;
  scopes?: readonly string[];
  authorizeUrl?: string;
  apiUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

/** Tokens for one workspace. Linear's access tokens last a day; the refresh
 *  token makes new ones, and is itself replaced each time it is used. */
export interface LinearTokens {
  accessToken: string;
  /** Absent for a token that doesn't expire (an app made before Linear
   *  brought in refresh tokens). */
  refreshToken?: string;
  /** When the access token stops working, in ms since the epoch. */
  expiresAt?: number;
  scopes: string[];
}

/** Installing a Linear app with OAuth 2.0. The token calls throw
 *  `LinearApiError`; a refresh token Linear no longer takes is a 401. */
export interface LinearApp {
  /** Where to send the browser. `state` comes back on the redirect: sign it,
   *  and refuse a redirect whose state isn't yours. */
  authorizeUrl(params: { state: string }): string;
  exchangeCode(code: string): Promise<LinearTokens>;
  refresh(refreshToken: string): Promise<LinearTokens>;
}

export function linearApp(options: LinearAppOptions): LinearApp {
  const now = options.now ?? Date.now;
  async function token(form: Record<string, string>): Promise<LinearTokens> {
    const doFetch = options.fetch ?? fetch;
    let res: Response;
    try {
      res = await doFetch(`${options.apiUrl ?? LINEAR_API}/oauth/token`, {
        method: "POST",
        headers: {
          accept: "application/json",
          // The client's own credentials go as Basic auth, never in a URL.
          authorization: `Basic ${btoa(`${options.clientId}:${options.clientSecret}`)}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams(form).toString(),
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
    } catch {
      throw new LinearApiError(502, "Couldn't reach Linear; try again");
    }
    const body = await readJson(res);
    if (!res.ok) {
      const code = isRecord(body) ? str(body.error) : undefined;
      const description = isRecord(body) ? str(body.error_description) : undefined;
      // invalid_grant: the code or refresh token is used up, expired or revoked.
      const status = code === "invalid_grant" ? 401 : res.status >= 500 ? 502 : res.status;
      throw new LinearApiError(status, description ?? code ?? `Linear responded ${res.status}`, code);
    }
    const accessToken = isRecord(body) ? str(body.access_token) : undefined;
    if (!isRecord(body) || !accessToken) throw new LinearApiError(502, "Linear returned no access token");
    const refreshToken = str(body.refresh_token);
    const expiresIn = typeof body.expires_in === "number" ? body.expires_in : undefined;
    // A string, space-separated; an array from apps made before December 2023.
    const scope = body.scope;
    const scopes = Array.isArray(scope)
      ? scope.filter((s): s is string => typeof s === "string")
      : (str(scope) ?? "").split(/[ ,]+/).filter(Boolean);
    return {
      accessToken,
      ...(refreshToken && { refreshToken }),
      ...(expiresIn !== undefined && { expiresAt: now() + expiresIn * 1000 }),
      scopes,
    };
  }

  return {
    authorizeUrl({ state }) {
      const url = new URL(options.authorizeUrl ?? LINEAR_AUTHORIZE_URL);
      url.search = new URLSearchParams({
        client_id: options.clientId,
        redirect_uri: options.redirectUri,
        response_type: "code",
        scope: (options.scopes ?? LINEAR_SCOPES).join(","),
        state,
        // Issues are filed by the app, not by whoever connected it: they
        // stay Tellfix's if that person leaves.
        actor: "app",
        // Always asks, so a second workspace can be picked.
        prompt: "consent",
        // Existing installs reconnecting must receive newly added scopes (such as comments:create).
        update_scopes_on_existing_token: "true",
      }).toString();
      return url.toString();
    },
    exchangeCode(code) {
      return token({ grant_type: "authorization_code", code, redirect_uri: options.redirectUri });
    },
    refresh(refreshToken) {
      return token({ grant_type: "refresh_token", refresh_token: refreshToken });
    },
  };
}
