import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";
import { INTERCOM_API_URL, INTERCOM_APP_URL, IntercomApiError, str } from "./client.ts";

// Installing our Intercom app with OAuth. Intercom's apps for other
// workspaces have to use OAuth rather than ask for access tokens. What the
// token may do is set on the app in the Developer Hub (its permissions), not
// asked for here. The token doesn't expire, and there is no refresh token.
// https://developers.intercom.com/docs/build-an-integration/learn-more/authentication/setting-up-oauth

export interface IntercomAppOptions {
  clientId: string;
  clientSecret: string;
  /** Where Intercom sends the browser back with `?code`: the app's redirect URL. */
  redirectUri: string;
  /** app.intercom.com unless set, e.g. to the local fake. */
  appUrl?: string;
  /** api.intercom.io unless set. */
  apiUrl?: string;
  fetch?: FetchLike;
}

/** `exchangeCode` throws `IntercomApiError`. */
export interface IntercomApp {
  /** Where to send the browser. `state` comes back on the redirect: sign it,
   *  and refuse a redirect whose state isn't yours. */
  authorizeUrl(params: { state: string }): string;
  /** The access token for a code. */
  exchangeCode(code: string): Promise<string>;
}

export function intercomApp(options: IntercomAppOptions): IntercomApp {
  return {
    authorizeUrl({ state }) {
      const url = new URL(`${options.appUrl ?? INTERCOM_APP_URL}/oauth`);
      url.search = new URLSearchParams({
        client_id: options.clientId,
        redirect_uri: options.redirectUri,
        state,
      }).toString();
      return url.toString();
    },
    async exchangeCode(code) {
      const doFetch = options.fetch ?? fetch;
      // In the body, so the client secret is never in a URL or a log of one.
      const res = await doFetch(`${options.apiUrl ?? INTERCOM_API_URL}/auth/eagle/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
        body: new URLSearchParams({ code, client_id: options.clientId, client_secret: options.clientSecret }).toString(),
        signal: AbortSignal.timeout(15_000),
      });
      const body: unknown = await res.json().catch(() => null);
      if (res.status !== 200) throw new IntercomApiError(res.status, body);
      // Intercom names it both ways.
      const token = isRecord(body) ? (str(body.access_token) ?? str(body.token)) : undefined;
      if (!token) throw new IntercomApiError(502, { errors: [{ message: "Intercom returned no access token" }] });
      return token;
    },
  };
}
