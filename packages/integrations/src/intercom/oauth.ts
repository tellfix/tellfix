import type { FetchLike } from "../destination.ts";
import { utf8 } from "../encoding.ts";
import { jsonRequest } from "../http.ts";
import { INTERCOM_API_URL, INTERCOM_APP_URL, IntercomApiError, isRecord, str } from "./client.ts";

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
      // In the body, so the client secret is never in a URL or a log of one.
      const form = new URLSearchParams({ code, client_id: options.clientId, client_secret: options.clientSecret });
      const { status, body } = await jsonRequest({
        method: "POST",
        url: `${options.apiUrl ?? INTERCOM_API_URL}/auth/eagle/token`,
        headers: { accept: "application/json" },
        body: utf8(form.toString()),
        contentType: "application/x-www-form-urlencoded",
        fetch: options.fetch,
      });
      if (status !== 200) throw new IntercomApiError(status, body);
      // Intercom names it both ways.
      const token = isRecord(body) ? (str(body.access_token) ?? str(body.token)) : undefined;
      if (!token) throw new IntercomApiError(502, { errors: [{ message: "Intercom returned no access token" }] });
      return token;
    },
  };
}
