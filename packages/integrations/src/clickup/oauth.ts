import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";
import { CLICKUP_API_URL, CLICKUP_APP_URL, ClickupApiError, clickupRequest, str } from "./client.ts";

export const CLICKUP_AUTHORIZE_URL = `${CLICKUP_APP_URL}/api`;

export interface ClickupAppOptions {
  clientId: string;
  clientSecret: string;
  /** Where ClickUp sends the browser back with `?code`: the app's redirect URL. */
  redirectUri: string;
  authorizeUrl?: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

/**
 * Installing our ClickUp OAuth app. ClickUp has no scopes: the person picks
 * which of their Workspaces the app may use, and the token acts as them in
 * those. `exchangeCode` throws `ClickupApiError`.
 */
export interface ClickupApp {
  /** Where to send the browser. `state` comes back on the redirect: sign it,
   *  and refuse a redirect whose state isn't yours. */
  authorizeUrl(params: { state: string }): string;
  /** The access token for a code. It doesn't expire (ClickUp says that may
   *  change), and there is no refresh token. */
  exchangeCode(code: string): Promise<string>;
}

export function clickupApp(options: ClickupAppOptions): ClickupApp {
  return {
    authorizeUrl({ state }) {
      const url = new URL(options.authorizeUrl ?? CLICKUP_AUTHORIZE_URL);
      url.search = new URLSearchParams({
        client_id: options.clientId,
        redirect_uri: options.redirectUri,
        state,
      }).toString();
      return url.toString();
    },
    async exchangeCode(code) {
      // In the body, so the client secret is never in a URL or a log of one.
      const res = await clickupRequest({
        method: "POST",
        path: "/api/v2/oauth/token",
        body: { client_id: options.clientId, client_secret: options.clientSecret, code },
        apiUrl: options.apiUrl ?? CLICKUP_API_URL,
        fetch: options.fetch,
      });
      if (res.status !== 200) throw new ClickupApiError(res.status, res.body);
      const token = isRecord(res.body) ? str(res.body.access_token) : undefined;
      if (!token) throw new ClickupApiError(502, { err: "ClickUp returned no access token" });
      return token;
    },
  };
}
