import {
  OAuth2Error,
  TRELLO_API_URL,
  TRELLO_APP_URL,
  TrelloApiError,
  pkceChallenge,
  trello,
  trelloApp,
  type OAuth2Client,
  type TrelloCardsOptions,
  type TrelloCatalog,
} from "@tellfix/integrations";
import type { DestinationInputs, TrelloDestinationConfig } from "@tellfix/shared";

import { sign } from "../lib/signed.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord, IntegrationStore } from "../store/types.ts";
import { freshAccess, sealStoredTokens, type FreshAccess, type OAuthTokenSet } from "./oauth-tokens.ts";
import { reportUnreadableToken, unreadableToken } from "./tokens.ts";

// The backend's side of Trello: our OAuth 2.0 client's settings (a Power-Up's
// client, on Atlassian's sign-in), a connection's tokens (sealed at rest, and
// refreshed as the hour-long access token runs out: oauth-tokens.ts), and a
// stored destination turned into what @tellfix/integrations sends. A
// connection is one Trello member per Team; its external id is the member's
// id, and it reaches every board they can.
//
// Status comes back through one Trello webhook per card, made on the card
// right after it is filed when the destination syncs (it has a done list and
// sync isn't off). Every card webhook of a connection calls
// /webhooks/trello/<connection id>, signed with our client secret over the
// body and that address. Trello can't list an OAuth 2.0 client's webhooks,
// and Tellfix doesn't keep their ids: a webhook whose card no longer syncs
// (the destination changed or went, sync is off, or the connection is gone)
// is answered 410 on its next event, which makes Trello delete it.

/** A Trello OAuth 2.0 client of your own. */
export interface TrelloSettings {
  clientId: string;
  /** Also what Trello signs webhook events with. */
  clientSecret: string;
  /** Trello Auth credentials for the Power-Up's member privacy feed only. */
  privacy?: { pluginId: string; secret: string };
  /** Seals stored tokens: INTEGRATIONS_ENCRYPTION_KEY. */
  encryptionKey: string;
  /** Atlassian's sign-in and Trello itself unless set, e.g. to the local
   *  fake, which serves the sign-in page, the token endpoint, the API and
   *  the card pages from one address. */
  url?: string;
}

/** A Trello board, list or label id (Trello's are 24 hex digits): letters,
 *  digits, `_` and `-` only. Each goes into an API path, so nothing that
 *  could step out of it (`/`, `..`, `?`, `%`) is let through. */
export function isTrelloId(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(value);
}

export function apiUrlOf(settings: TrelloSettings): string {
  return settings.url ?? TRELLO_API_URL;
}

export function appUrlOf(settings: TrelloSettings): string {
  return settings.url ?? TRELLO_APP_URL;
}

/** Where Atlassian sends the browser back after someone approves the app:
 *  the OAuth 2.0 client's callback URL has to be this. */
function trelloRedirectUri(publicUrl: string): string {
  return `${publicUrl}/api/integrations/trello/callback`;
}

export function trelloAppFor(settings: TrelloSettings, publicUrl: string): OAuth2Client {
  return trelloApp({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: trelloRedirectUri(publicUrl),
    ...(settings.url && { authorizeUrl: `${settings.url}/authorize`, tokenUrl: `${settings.url}/oauth/token` }),
  });
}

export function trelloCatalogFor(settings: TrelloSettings, token: string): TrelloCatalog {
  return trello({ token, apiUrl: apiUrlOf(settings) });
}

/** Where every card webhook of a connection sends events. Trello signs
 *  each with this address, so it has to be exactly what the webhook was
 *  made with. */
export function trelloWebhookUrl(publicUrl: string, connectionId: string): string {
  return `${publicUrl}/webhooks/trello/${encodeURIComponent(connectionId)}`;
}

/**
 * The PKCE pair for one sign-in, worked out from its signed state with a
 * secret of ours (as GitLab's is), so nothing has to be kept between the
 * redirect out and the one back, and the verifier never travels with the
 * code.
 */
export async function trelloPkce(secret: string, state: string): Promise<{ verifier: string; challenge: string }> {
  // The signature part of a signed token: base64url, 43 characters, which a verifier allows.
  const signed = sign(`trello-pkce:${state}`, secret);
  const verifier = signed.slice(signed.lastIndexOf(".") + 1);
  return { verifier, challenge: await pkceChallenge(verifier) };
}

type ConnectionIdentity = Pick<ConnectionRecord, "teamId" | "provider" | "externalId">;
type CredentialStore = Pick<IntegrationStore, "getConnection" | "replaceCredentials">;

/** Seals a connection's token pair: it won't open on any other connection. */
export function sealTrelloTokens(settings: TrelloSettings, conn: ConnectionIdentity, tokens: OAuthTokenSet) {
  return sealStoredTokens(settings.encryptionKey, conn, {
    accessToken: tokens.accessToken,
    ...(tokens.refreshToken && { refreshToken: tokens.refreshToken }),
    ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
  });
}

/**
 * A working access token for a Trello connection, refreshed (and saved over
 * the pair it replaced) when it is about to run out, and the sealed
 * credentials it came from, to mark exactly those rejected. Throws
 * `UnreadableCredentialsError`, a 401 `TrelloApiError` when Atlassian won't
 * take the refresh token any more (revoked, used or expired: the connection
 * needs connecting again), and `OAuth2Error` when Atlassian can't be reached
 * or refuses our client, which is ours to fix and marks nothing.
 */
export function trelloAccess(
  settings: TrelloSettings,
  store: CredentialStore,
  conn: ConnectionRecord,
): Promise<FreshAccess<OAuthTokenSet>> {
  // A refresh sends no redirect URI, so no public URL is needed here.
  const app = trelloAppFor(settings, "");
  return freshAccess<OAuthTokenSet>({
    key: settings.encryptionKey,
    store,
    conn,
    async refresh(refreshToken) {
      try {
        return await app.refresh(refreshToken);
      } catch (err) {
        if (err instanceof OAuth2Error && err.rejected) throw new TrelloApiError(401, err.message);
        throw err;
      }
    },
  });
}

/** A stored destination as the options `trelloCards()` takes. Cards get a
 *  webhook only when the destination syncs. */
export function cardsOptions(
  settings: TrelloSettings,
  publicUrl: string,
  conn: ConnectionRecord,
  config: TrelloDestinationConfig,
  token: string,
): TrelloCardsOptions {
  return {
    token,
    listId: config.list.id,
    labelIds: config.labels.map((l) => l.id),
    ...(syncs(config) && { webhookUrl: trelloWebhookUrl(publicUrl, conn.id) }),
    apiUrl: apiUrlOf(settings),
    appUrl: appUrlOf(settings),
  };
}

/** Whether cards move with their reports: there is a done list, and sync isn't off. */
export function syncs(
  config: TrelloDestinationConfig,
): config is TrelloDestinationConfig & { doneList: { id: string } } {
  return config.doneList !== undefined && config.syncStatus !== false;
}

type PreparedTrelloDestination =
  | { ok: true; config: TrelloDestinationConfig }
  | { ok: false; rejected: false; unreadable: true; status: 409; error: string }
  | { ok: false; rejected: boolean; unreadable?: false; status: 409 | 422 | 502; error: string };

/**
 * What the dashboard picked, by id, as a destination to save: the board
 * looked up in Trello for its name and lists, both lists checked to be the
 * board's open ones (and not the same list), and the labels the board's.
 * `rejected`: Trello no longer takes the connection (it is already marked).
 * `unreadable`: the stored token can't be opened.
 */
export async function prepareTrelloDestination(
  settings: TrelloSettings,
  store: Pick<IntegrationStore, "getConnection" | "replaceCredentials" | "setConnectionStatus">,
  conn: ConnectionRecord,
  input: DestinationInputs["trello"],
): Promise<PreparedTrelloDestination> {
  let credentials = conn.credentials;
  let token: string;
  try {
    const access = await trelloAccess(settings, store, conn);
    credentials = access.credentials;
    token = access.token;
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(conn, err);
      return { ok: false, rejected: false, unreadable: true, status: 409, error: unreadableToken(conn.provider) };
    }
    if (err instanceof OAuth2Error) return { ok: false, rejected: false, status: 502, error: err.message };
    if (!(err instanceof TrelloApiError)) throw err;
    if (err.status === 401) await store.setConnectionStatus(conn.id, "needs_reauth", { credentials });
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
  const catalog = trelloCatalogFor(settings, token);
  const invalid = (error: string) => ({ ok: false as const, rejected: false, status: 422 as const, error });
  try {
    let board;
    try {
      board = await catalog.board(input.boardId);
    } catch (err) {
      if (err instanceof TrelloApiError && (err.status === 404 || err.status === 400)) {
        return invalid("Tellfix can't reach that board any more. Pick another.");
      }
      throw err;
    }
    if (board.closed) return invalid(`${board.name} is closed in Trello. Pick another board.`);
    const lists = await catalog.lists(board.id);
    const list = lists.find((l) => l.id === input.listId);
    if (!list) return invalid(`That list isn't open on ${board.name} any more. Pick another.`);
    const doneList = input.doneListId ? lists.find((l) => l.id === input.doneListId) : undefined;
    if (input.doneListId && !doneList)
      return invalid(`That done list isn't open on ${board.name} any more. Pick another.`);
    if (doneList?.id === list.id)
      return invalid("New cards and resolved ones can't go to the same list. Pick another done list.");
    const wanted = [...new Set(input.labelIds)];
    const boardLabels = wanted.length > 0 ? await catalog.labels(board.id) : [];
    const labels = wanted.map((id) => boardLabels.find((l) => l.id === id));
    if (labels.some((l) => !l)) return invalid(`A label you picked isn't on ${board.name} any more. Pick them again.`);
    return {
      ok: true,
      config: {
        board: { id: board.id, name: board.name },
        list,
        ...(doneList && { doneList }),
        labels: labels.filter((l) => l !== undefined),
        ...(input.syncStatus !== undefined && { syncStatus: input.syncStatus }),
      },
    };
  } catch (err) {
    if (!(err instanceof TrelloApiError)) throw err;
    // Only the tokens this request used: a refresh on the way, or a reconnect since, sealed new ones.
    if (err.status === 401) await store.setConnectionStatus(conn.id, "needs_reauth", { credentials });
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
}
