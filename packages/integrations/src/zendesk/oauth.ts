import type { FetchLike } from "../destination.ts";
import { isRecord } from "../github/client.ts";
import { ZendeskApiError, str, zendeskRequest } from "./client.ts";

// Zendesk's OAuth authorization code grant, on the account's own address.
// An app that many accounts sign in to needs a global OAuth client: built
// as a local one (its identifier starts `zdg-`) in a Zendesk developer
// account, then made global by Zendesk through the Marketplace portal.
// https://developer.zendesk.com/documentation/marketplace/building-a-marketplace-app/set-up-a-global-oauth-client/
// The token doesn't expire unless the token request asks it to, and there is
// no refresh token; revoking the client in Zendesk ends it (a 401 then).
// Tellfix sends a PKCE challenge too, as Zendesk allows.

/**
 * What Tellfix asks for: `read` (the person, the groups, a ticket's status,
 * webhooks and triggers) and `write` (new tickets and their uploads, a
 * ticket's status, and the webhook and trigger status sync needs).
 */
export const ZENDESK_SCOPES = ["read", "write"] as const;

export interface ZendeskAppOptions {
  clientId: string;
  clientSecret: string;
  /** Where Zendesk sends the browser back with `?code`: one of the client's redirect URLs. */
  redirectUri: string;
  fetch?: FetchLike;
}

/** Signing in to one Zendesk account as our OAuth client. `exchangeCode`
 *  throws `ZendeskApiError`. */
export interface ZendeskApp {
  /** Where to send the browser, on the account's address. `state` comes back
   *  on the redirect: sign it, and refuse a redirect whose state isn't yours. */
  authorizeUrl(params: { baseUrl: string; state: string; codeChallenge: string }): string;
  /** The access token for a code, proved with the PKCE verifier it was asked with. */
  exchangeCode(params: { baseUrl: string; code: string; codeVerifier: string }): Promise<string>;
}

export function zendeskApp(options: ZendeskAppOptions): ZendeskApp {
  return {
    authorizeUrl({ baseUrl, state, codeChallenge }) {
      const url = new URL(`${baseUrl}/oauth/authorizations/new`);
      url.search = new URLSearchParams({
        response_type: "code",
        client_id: options.clientId,
        redirect_uri: options.redirectUri,
        scope: ZENDESK_SCOPES.join(" "),
        state,
        code_challenge: codeChallenge,
        code_challenge_method: "S256",
      }).toString();
      return url.toString();
    },
    async exchangeCode({ baseUrl, code, codeVerifier }) {
      // In the body, so the client secret is never in a URL or a log of one.
      const res = await zendeskRequest({
        method: "POST",
        path: "/oauth/tokens",
        body: {
          grant_type: "authorization_code",
          code,
          client_id: options.clientId,
          client_secret: options.clientSecret,
          redirect_uri: options.redirectUri,
          scope: ZENDESK_SCOPES.join(" "),
          code_verifier: codeVerifier,
        },
        baseUrl,
        fetch: options.fetch,
      });
      if (res.status !== 200) throw new ZendeskApiError(res.status, res.body);
      const token = isRecord(res.body) ? str(res.body.access_token) : undefined;
      if (!token) throw new ZendeskApiError(502, { error: "Zendesk returned no access token" });
      return token;
    },
  };
}
