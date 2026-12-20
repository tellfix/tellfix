import type { FetchLike } from "../destination.ts";
import { oauth2Client, type OAuth2Client } from "../oauth2.ts";

// monday.com's OAuth 2.1 (https://developer.monday.com/apps/docs/oauth-2-1),
// which every new monday app uses: the app is made in the monday Developer
// Center. People approve it on auth.monday.com; PKCE (S256) is required. The
// endpoints are the ones auth.monday.com publishes in
// /.well-known/oauth-authorization-server. The token endpoint takes a form
// with the client secret in it (`client_secret_post`). Access tokens expire
// (`expires_in`), and each refresh hands back a new refresh token: the old
// one is single-use: a second use is refused with invalid_grant.

export const MONDAY_AUTHORIZE_URL = "https://auth.monday.com/oauth2/authorize";
export const MONDAY_TOKEN_URL = "https://auth.monday.com/oauth_ms/oauth/token";

/**
 * What Tellfix asks for: who the person is and their account (the
 * connection's label, and the subdomain in item links), reading boards (the
 * pickers, and an item's status), writing them (making items, setting the
 * status), writing updates (the report itself, with its files), and reading
 * and making the board webhooks status sync uses. A new scope later needs a
 * new app version in monday. https://developer.monday.com/apps/docs/oauth#set-up-permission-scopes
 */
export const MONDAY_SCOPES = [
  "me:read",
  "account:read",
  "boards:read",
  "boards:write",
  "updates:write",
  "webhooks:read",
  "webhooks:write",
] as const;

export interface MondayAppOptions {
  clientId: string;
  clientSecret: string;
  /** Where monday sends the browser back with `?code`: the app's redirect URL. */
  redirectUri: string;
  /** Both on auth.monday.com unless set, e.g. to the local fake. */
  authorizeUrl?: string;
  tokenUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

/** Signing in to monday.com as our app. These throw `OAuth2Error`. */
export function mondayApp(options: MondayAppOptions): OAuth2Client {
  return oauth2Client({
    name: "Monday.com",
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    redirectUri: options.redirectUri,
    authorizeUrl: options.authorizeUrl ?? MONDAY_AUTHORIZE_URL,
    tokenUrl: options.tokenUrl ?? MONDAY_TOKEN_URL,
    scopes: MONDAY_SCOPES,
    tokenBody: "form",
    ...(options.fetch && { fetch: options.fetch }),
    ...(options.now && { now: options.now }),
  });
}
