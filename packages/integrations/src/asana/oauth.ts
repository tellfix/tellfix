import type { FetchLike } from "../destination.ts";
import { oauth2Client, type OAuth2Client } from "../oauth2.ts";

// Asana's OAuth 2.0 (https://developers.asana.com/docs/oauth): the app is
// made at https://app.asana.com/0/my-apps. People approve it on
// app.asana.com; the token endpoint takes a form with the client secret in
// it. Access tokens last an hour (`expires_in: 3600`); the refresh token is
// long-lived. PKCE (S256) is supported, and the authorize URL takes the
// scopes space-separated.

export const ASANA_AUTHORIZE_URL = "https://app.asana.com/-/oauth_authorize";
export const ASANA_TOKEN_URL = "https://app.asana.com/-/oauth_token";

/**
 * What Tellfix asks for, granular rather than Full permissions: reading and
 * writing tasks (filing one, putting it in a section, and reading or
 * setting `completed`), uploading attachments, reading workspaces and
 * projects (the pickers; sections are read with `projects:read`), who the
 * person is (the connection's label), and making, listing and removing the
 * webhooks status sync uses. https://developers.asana.com/docs/oauth-scopes
 */
export const ASANA_SCOPES = [
  "tasks:read",
  "tasks:write",
  "attachments:write",
  "workspaces:read",
  "projects:read",
  "users:read",
  "webhooks:read",
  "webhooks:write",
  "webhooks:delete",
] as const;

export interface AsanaAppOptions {
  clientId: string;
  clientSecret: string;
  /** Where Asana sends the browser back with `?code`: the app's redirect URL. */
  redirectUri: string;
  /** Both on app.asana.com unless set, e.g. to the local fake. */
  authorizeUrl?: string;
  tokenUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

/** Signing in to Asana as our OAuth app. These throw `OAuth2Error`. */
export function asanaApp(options: AsanaAppOptions): OAuth2Client {
  return oauth2Client({
    name: "Asana",
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    redirectUri: options.redirectUri,
    authorizeUrl: options.authorizeUrl ?? ASANA_AUTHORIZE_URL,
    tokenUrl: options.tokenUrl ?? ASANA_TOKEN_URL,
    scopes: ASANA_SCOPES,
    tokenBody: "form",
    // Asana's token endpoint lists redirect_uri for both grants.
    refreshRedirectUri: true,
    ...(options.fetch && { fetch: options.fetch }),
    ...(options.now && { now: options.now }),
  });
}
