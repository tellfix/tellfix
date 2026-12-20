import type { FetchLike } from "../destination.ts";
import { oauth2Client, type OAuth2Client } from "../oauth2.ts";

// Trello's OAuth 2.0 (3LO) is Atlassian's: the app is a Power-Up's OAuth 2.0
// client, made at https://trello.com/apps/admin, and people approve it on
// auth.atlassian.com. The token endpoint takes JSON. Access tokens last an
// hour; `offline_access` brings a refresh token, which works once (each
// refresh hands back a new one) and expires after 90 days unused.
// https://developer.atlassian.com/cloud/trello/guides/rest-api/oauth-2-confidential-client-usage/

export const TRELLO_AUTHORIZE_URL = "https://auth.atlassian.com/authorize";
export const TRELLO_TOKEN_URL = "https://auth.atlassian.com/oauth/token";

/**
 * What Tellfix asks for: reading boards (the pickers, a card's list, and
 * webhooks on cards), writing them (cards and their attachments, moving
 * them), who the person is (the connection's label), and a refresh token.
 */
export const TRELLO_SCOPES = [
  "read:board:trello",
  "write:board:trello",
  "read:member:trello",
  "offline_access",
] as const;

export interface TrelloAppOptions {
  clientId: string;
  clientSecret: string;
  /** Where Atlassian sends the browser back with `?code`: the client's callback URL. */
  redirectUri: string;
  /** Both on auth.atlassian.com unless set, e.g. to the local fake. */
  authorizeUrl?: string;
  tokenUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

/** Signing in to Trello as our OAuth 2.0 client. These throw `OAuth2Error`. */
export function trelloApp(options: TrelloAppOptions): OAuth2Client {
  return oauth2Client({
    name: "Trello",
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    redirectUri: options.redirectUri,
    authorizeUrl: options.authorizeUrl ?? TRELLO_AUTHORIZE_URL,
    tokenUrl: options.tokenUrl ?? TRELLO_TOKEN_URL,
    scopes: TRELLO_SCOPES,
    // Atlassian requires it: the consent screen every time.
    authorizeParams: { prompt: "consent" },
    tokenBody: "json",
    ...(options.fetch && { fetch: options.fetch }),
    ...(options.now && { now: options.now }),
  });
}
