import type { FetchLike } from "../destination.ts";
import { oauth2Client, type OAuth2Client } from "../oauth2.ts";
import { NOTION_VERSION } from "./client.ts";

// Notion's OAuth for public integrations
// (https://developers.notion.com/docs/authorization). The integration is
// made in Notion's developer portal with installation scope "Any
// workspace". People approve it on api.notion.com, and pick there which
// pages and databases it may use: there are no scopes, and no PKCE. The
// token endpoint takes JSON, with the client id and secret as HTTP Basic,
// and a `Notion-Version` header. It answers an access token and a refresh
// token, but no `expires_in`; every refresh hands out a new pair, so the
// new refresh token is stored each time. Each rotation is a moment where a
// crash could lose the new pair, so Tellfix rotates only daily
// (NOTION_TOKEN_LIFETIME_S), not hourly as for tools whose tokens expire.

export const NOTION_AUTHORIZE_URL = "https://api.notion.com/v1/oauth/authorize";
export const NOTION_TOKEN_URL = "https://api.notion.com/v1/oauth/token";
/** How long Tellfix treats a Notion access token as good before refreshing it, in seconds. */
export const NOTION_TOKEN_LIFETIME_S = 24 * 60 * 60;

export interface NotionAppOptions {
  clientId: string;
  clientSecret: string;
  /** Where Notion sends the browser back with `?code`: one of the integration's redirect URIs. */
  redirectUri: string;
  /** Both on api.notion.com unless set, e.g. to the local fake. */
  authorizeUrl?: string;
  tokenUrl?: string;
  fetch?: FetchLike;
  now?: () => number;
}

/** Signing in to Notion as our public integration. These throw `OAuth2Error`. */
export function notionApp(options: NotionAppOptions): OAuth2Client {
  return oauth2Client({
    name: "Notion",
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    redirectUri: options.redirectUri,
    authorizeUrl: options.authorizeUrl ?? NOTION_AUTHORIZE_URL,
    tokenUrl: options.tokenUrl ?? NOTION_TOKEN_URL,
    scopes: [],
    // The workspace's owner picks what to share, as the person signing in.
    authorizeParams: { owner: "user" },
    tokenBody: "json",
    clientAuth: "basic",
    pkce: false,
    // Which workspace, and the bot that is Tellfix in it.
    keepDetails: true,
    defaultExpiresIn: NOTION_TOKEN_LIFETIME_S,
    // A grant made before Notion handed out refresh tokens has none, and its
    // access token doesn't expire.
    refreshTokenOptional: true,
    tokenHeaders: { "notion-version": NOTION_VERSION },
    ...(options.fetch && { fetch: options.fetch }),
    ...(options.now && { now: options.now }),
  });
}
