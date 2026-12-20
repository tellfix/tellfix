import {
  MONDAY_API_URL,
  MondayApiError,
  OAuth2Error,
  monday,
  mondayApp,
  type MondayCatalog,
  type MondayItemsOptions,
  type OAuth2Client,
  pkceChallenge,
} from "@tellfix/integrations";
import type { DestinationInputs, MondayDestinationConfig } from "@tellfix/shared";

import { sign } from "../lib/signed.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord, DestinationRecord, IntegrationStore, Store } from "../store/types.ts";
import { freshAccess, sealStoredTokens, type FreshAccess, type OAuthTokenSet } from "./oauth-tokens.ts";
import { unreadableDestination, type PreparedDestination } from "./tokens.ts";

// The backend's side of monday.com: our app's settings, a connection's
// tokens (sealed at rest, and refreshed when the access token runs out:
// oauth-tokens.ts; monday's refresh tokens are single-use), and a stored
// destination turned into what @tellfix/integrations sends. A connection is
// one monday account per Team; its external id is the account's id, and its
// tokens are those of whoever approved the app last.
//
// Status comes back through one board webhook per destination, on its
// status column (`change_status_column_value`). It is made when the
// destination is saved with sync on and a status column, and removed when
// the destination changes board or column, turns sync off, is removed, or
// its connection is. monday checks the address with a challenge when the
// webhook is made, and signs every event with a JWT keyed with the app's
// signing secret, so the webhook keeps no secret of its own. Events go to
// /webhooks/monday/<connection id>/<project id>, so the route finds the
// destination before it reads anything else.

/** A monday.com app of your own. */
export interface MondaySettings {
  clientId: string;
  clientSecret: string;
  /** The app's Signing Secret: monday signs every webhook event's JWT with it. */
  signingSecret: string;
  /** Seals stored tokens: INTEGRATIONS_ENCRYPTION_KEY. */
  encryptionKey: string;
  /** monday.com itself unless set, e.g. to the local fake, which serves the
   *  sign-in page, the token endpoint, the API (under /v2) and the item
   *  pages from one address. */
  url?: string;
}

type ConnectionIdentity = Pick<ConnectionRecord, "teamId" | "provider" | "externalId">;
type CredentialStore = Pick<IntegrationStore, "getConnection" | "replaceCredentials">;
type TokenStore = Pick<IntegrationStore, "getConnection" | "replaceCredentials" | "setConnectionStatus">;

/** A monday board's id: digits only. */
export function isMondayId(value: string): boolean {
  return /^\d{1,30}$/.test(value);
}

export function apiUrlOf(settings: MondaySettings): string {
  return settings.url ? `${settings.url}/v2` : MONDAY_API_URL;
}

/** Where an account's items are opened: its own subdomain of monday.com,
 *  or the fake. */
export function appUrlOf(settings: MondaySettings, slug: string): string {
  return settings.url ?? `https://${slug}.monday.com`;
}

/** Where monday sends the browser back after someone approves the app: the
 *  app's redirect URL has to be this. */
export function mondayRedirectUri(publicUrl: string): string {
  return `${publicUrl}/api/integrations/monday/callback`;
}

export function mondayAppFor(settings: MondaySettings, publicUrl: string): OAuth2Client {
  return mondayApp({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: mondayRedirectUri(publicUrl),
    ...(settings.url && {
      authorizeUrl: `${settings.url}/oauth2/authorize`,
      tokenUrl: `${settings.url}/oauth_ms/oauth/token`,
    }),
  });
}

export function mondayCatalogFor(settings: MondaySettings, token: string): MondayCatalog {
  return monday({ token, apiUrl: apiUrlOf(settings) });
}

/**
 * The PKCE pair for one sign-in, worked out from its signed state with a
 * secret of ours (as Trello's is), so nothing has to be kept between the
 * redirect out and the one back, and the verifier never travels with the
 * code.
 */
export async function mondayPkce(secret: string, state: string): Promise<{ verifier: string; challenge: string }> {
  // The signature part of a signed token: base64url, 43 characters, which a verifier allows.
  const signed = sign(`monday-pkce:${state}`, secret);
  const verifier = signed.slice(signed.lastIndexOf(".") + 1);
  return { verifier, challenge: await pkceChallenge(verifier) };
}

/** Seals a connection's token pair: it won't open on any other connection. */
export function sealMondayTokens(settings: MondaySettings, conn: ConnectionIdentity, tokens: OAuthTokenSet) {
  return sealStoredTokens(settings.encryptionKey, conn, {
    accessToken: tokens.accessToken,
    ...(tokens.refreshToken && { refreshToken: tokens.refreshToken }),
    ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
  });
}

/**
 * A working access token for a monday connection, refreshed (and saved over
 * the pair it replaced: monday's refresh tokens are single-use) when it is
 * about to run out, and the sealed credentials it came from, to mark exactly
 * those rejected. Throws `UnreadableCredentialsError`, a 401
 * `MondayApiError` when monday won't take the refresh token any more
 * (revoked or used: the connection needs connecting again), and
 * `OAuth2Error` when monday can't be reached or refuses our app, which is
 * ours to fix and marks nothing.
 */
export function mondayAccess(
  settings: MondaySettings,
  store: CredentialStore,
  publicUrl: string,
  conn: ConnectionRecord,
): Promise<FreshAccess<OAuthTokenSet>> {
  const app = mondayAppFor(settings, publicUrl);
  return freshAccess<OAuthTokenSet>({
    key: settings.encryptionKey,
    store,
    conn,
    async refresh(refreshToken) {
      try {
        return await app.refresh(refreshToken);
      } catch (err) {
        if (err instanceof OAuth2Error && err.rejected) throw new MondayApiError(401, err.message);
        throw err;
      }
    },
  });
}

/** Where one destination's webhook sends status changes. */
export function mondayWebhookUrl(publicUrl: string, connectionId: string, projectId: string): string {
  return `${publicUrl}/webhooks/monday/${encodeURIComponent(connectionId)}/${encodeURIComponent(projectId)}`;
}

/** A stored destination as the options `mondayItems()` takes. */
export function itemsOptions(
  settings: MondaySettings,
  config: MondayDestinationConfig,
  token: string,
): MondayItemsOptions {
  return {
    token,
    boardId: config.board.id,
    ...(config.group && { groupId: config.group.id }),
    ...(config.featureGroup && { featureGroupId: config.featureGroup.id }),
    ...(config.status && {
      status: { columnId: config.status.column.id, ...(config.status.open && { openLabelId: config.status.open.id }) },
    }),
    appUrl: appUrlOf(settings, config.account.slug),
    apiUrl: apiUrlOf(settings),
  };
}

/** As other tools', with the token it used: adding the webhook needs it next. */
export type PreparedMondayDestination =
  | { ok: true; config: MondayDestinationConfig; token: string }
  | Extract<PreparedDestination<MondayDestinationConfig>, { ok: false }>;

/**
 * What the dashboard picked, by id, as a destination to save: the board read
 * from monday for its name, the groups checked to be the board's, the status
 * column to be one of its status columns and the labels to be the column's.
 * The account (and its subdomain, for item links) is read too, and has to
 * be the connection's: a board only counts in the account Tellfix was
 * connected to. `rejected`:
 * monday no longer takes the connection (it is already marked).
 * `unreadable`: the stored token can't be opened. The config has no webhook
 * yet: `syncWebhook` adds it.
 */
export async function prepareMondayDestination(
  settings: MondaySettings,
  store: TokenStore,
  publicUrl: string,
  conn: ConnectionRecord,
  input: DestinationInputs["monday"],
): Promise<PreparedMondayDestination> {
  let credentials = conn.credentials;
  let token: string;
  try {
    const access = await mondayAccess(settings, store, publicUrl, conn);
    credentials = access.credentials;
    token = access.token;
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) return unreadableDestination(conn, err);
    if (err instanceof OAuth2Error) return { ok: false, rejected: false, status: 502, error: err.message };
    if (!(err instanceof MondayApiError)) throw err;
    if (err.status === 401) await store.setConnectionStatus(conn.id, "needs_reauth", { credentials });
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
  const catalog = mondayCatalogFor(settings, token);
  const invalid = (error: string) => ({ ok: false as const, rejected: false, status: 422 as const, error });
  try {
    const me = await catalog.me();
    // The token now speaks for another account (someone else approved the
    // app since): its boards aren't this connection's.
    if (me.account.id !== conn.externalId) {
      return invalid(
        `This connection is for another Monday.com account than ${me.account.name}. Connect Monday.com again.`,
      );
    }
    let board;
    try {
      board = await catalog.board(input.boardId);
    } catch (err) {
      if (err instanceof MondayApiError && (err.status === 404 || err.status === 403 || err.status === 400)) {
        return invalid("Tellfix can't reach that board any more. Pick another.");
      }
      throw err;
    }
    const group = input.groupId ? board.groups.find((g) => g.id === input.groupId) : undefined;
    const featureGroup = input.featureGroupId ? board.groups.find((g) => g.id === input.featureGroupId) : undefined;
    if ((input.groupId && !group) || (input.featureGroupId && !featureGroup)) {
      return invalid(`A group you picked isn't on ${board.name} any more. Pick it again.`);
    }
    let status: MondayDestinationConfig["status"];
    if (input.status) {
      const column = board.statusColumns.find((c) => c.id === input.status?.columnId);
      if (!column) return invalid(`That status column isn't on ${board.name} any more. Pick it again.`);
      const done = column.labels.find((l) => l.id === input.status?.doneLabelId);
      const open =
        input.status.openLabelId === undefined
          ? undefined
          : column.labels.find((l) => l.id === input.status?.openLabelId);
      if (!done || (input.status.openLabelId !== undefined && !open)) {
        return invalid(`A label you picked isn't in ${column.name} any more. Pick it again.`);
      }
      if (open && open.id === done.id)
        return invalid("Pick a label other than the done one for new and reopened items.");
      status = {
        column: { id: column.id, name: column.name },
        done: { id: done.id, name: done.name },
        ...(open && { open: { id: open.id, name: open.name } }),
      };
    }
    return {
      ok: true,
      token,
      config: {
        account: me.account,
        board: { id: board.id, name: board.name },
        ...(group && { group }),
        ...(featureGroup && { featureGroup }),
        ...(status && { status }),
        ...(input.syncStatus !== undefined && { syncStatus: input.syncStatus }),
      },
    };
  } catch (err) {
    if (!(err instanceof MondayApiError)) throw err;
    // Only the tokens this request used: a refresh on the way, or a reconnect since, sealed new ones.
    if (err.status === 401) await store.setConnectionStatus(conn.id, "needs_reauth", { credentials });
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
}

type MondayDestination = Extract<DestinationRecord, { provider: "monday" }>;

/** Whether a destination's status syncs: on, with a status column. */
export function syncsStatus(config: MondayDestinationConfig): boolean {
  return config.syncStatus !== false && config.status !== undefined;
}

/**
 * The webhook a destination about to be saved needs, given what it replaces
 * (`previous`, the project's monday destination and its connection, if
 * any): while it syncs, the previous one when it is the same connection's
 * webhook on the same board and column and monday still has it, else a new
 * one; otherwise none. Making one waits on monday's challenge to
 * /webhooks/monday, so this deployment has to be reachable from monday.
 * Returns the config to save and the webhook to remove once it is saved
 * (the previous one, when it isn't kept). A webhook monday won't make is
 * logged and left out, so the destination still saves; saving again tries
 * again.
 */
export async function syncWebhook(
  settings: MondaySettings,
  publicUrl: string,
  target: { projectId: string; conn: ConnectionRecord; config: MondayDestinationConfig; token: string },
  previous: { destination: MondayDestination; connection: ConnectionRecord } | null,
): Promise<{ config: MondayDestinationConfig; obsolete: { conn: ConnectionRecord; webhookId: string } | null }> {
  const { projectId, conn, token } = target;
  const config: MondayDestinationConfig = { ...target.config };
  const before = previous?.destination.config.webhook;
  const status = config.status;
  const keep =
    syncsStatus(config) &&
    before &&
    previous.connection.id === conn.id &&
    previous.destination.config.board.id === config.board.id &&
    previous.destination.config.status?.column.id === status?.column.id;
  if (keep && (await stillThere(settings, token, config.board.id, before.id))) {
    return { config: { ...config, webhook: before }, obsolete: null };
  }
  if (syncsStatus(config) && status) {
    try {
      const made = await mondayCatalogFor(settings, token).addWebhook({
        boardId: config.board.id,
        url: mondayWebhookUrl(publicUrl, conn.id, projectId),
        columnId: status.column.id,
      });
      config.webhook = { id: made.id };
    } catch (err) {
      // Refused (a viewer, or the challenge failed) or unreachable.
      console.error(
        `[integrations] monday.com would not add the webhook for board ${config.board.id}:`,
        errorText(err),
      );
    }
  }
  return { config, obsolete: before && previous ? { conn: previous.connection, webhookId: before.id } : null };
}

/** Whether monday still has the webhook. A lookup that fails counts as yes:
 *  the webhook is kept, as it would have been. */
async function stillThere(
  settings: MondaySettings,
  token: string,
  boardId: string,
  webhookId: string,
): Promise<boolean> {
  try {
    return (await mondayCatalogFor(settings, token).webhooks(boardId)).some((w) => w.id === webhookId);
  } catch (err) {
    console.error(`[integrations] could not look up monday.com webhook ${webhookId}:`, errorText(err));
    return true;
  }
}

/** Removes one webhook in monday. Never throws: a webhook that can't be
 *  removed (a revoked token) is logged; its events are ignored. */
export async function removeWebhook(
  settings: MondaySettings,
  store: CredentialStore,
  publicUrl: string,
  conn: ConnectionRecord,
  webhookId: string,
): Promise<void> {
  try {
    const { token } = await mondayAccess(settings, store, publicUrl, conn);
    await mondayCatalogFor(settings, token).deleteWebhook(webhookId);
  } catch (err) {
    console.error(`[integrations] could not remove monday.com webhook ${webhookId}:`, errorText(err));
  }
}

/**
 * A project's monday webhook, read before its destination (or the project)
 * is deleted, as the row that names it goes too. With `connectionId`, only
 * the destination of that connection's: one of another connection's stays.
 * Returns what removes it afterwards, which never throws; a no-op when
 * there is none.
 */
export async function projectWebhookRemover(
  store: Store,
  settings: MondaySettings | null | undefined,
  publicUrl: string,
  projectId: string,
  connectionId?: string,
): Promise<() => Promise<void>> {
  const integrations = store.integrations;
  if (!settings || !integrations) return async () => {};
  const target = (await integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === "monday" && (connectionId === undefined || t.connection.id === connectionId),
  );
  const webhook = target?.destination.provider === "monday" ? target.destination.config.webhook : undefined;
  if (!target || !webhook) return async () => {};
  return () => removeWebhook(settings, integrations, publicUrl, target.connection, webhook.id);
}

/**
 * After a connection is connected again: each of its destinations that syncs
 * gets its webhook checked, and made again when monday no longer has it (an
 * app uninstalled and installed again takes its webhooks with it). A webhook
 * monday still has is kept, and one it won't make leaves the destination as
 * it was, for a save to try again. Never throws.
 */
export async function resyncConnectionWebhooks(
  settings: MondaySettings,
  store: CredentialStore & Pick<IntegrationStore, "listDestinationsByConnection" | "saveDestination">,
  publicUrl: string,
  conn: ConnectionRecord,
): Promise<void> {
  try {
    const syncing = (await store.listDestinationsByConnection(conn.id)).filter(
      (d): d is MondayDestination => d.provider === "monday" && syncsStatus(d.config),
    );
    if (syncing.length === 0) return;
    const { token } = await mondayAccess(settings, store, publicUrl, conn);
    for (const destination of syncing) {
      const { config, obsolete } = await syncWebhook(
        settings,
        publicUrl,
        { projectId: destination.projectId, conn, config: destination.config, token },
        { destination, connection: conn },
      );
      // Kept, or none made: nothing to save.
      if (config.webhook?.id === destination.config.webhook?.id) continue;
      await store.saveDestination({
        projectId: destination.projectId,
        connectionId: conn.id,
        provider: "monday",
        config,
        enabled: destination.enabled,
      });
      if (obsolete) await removeWebhook(settings, store, publicUrl, obsolete.conn, obsolete.webhookId);
    }
  } catch (err) {
    console.error(`[integrations] could not check monday.com connection ${conn.id}'s webhooks:`, errorText(err));
  }
}

/** Removes the webhook of every destination a connection serves, in every
 *  project of its Team, before it is disconnected. Never throws: one that
 *  won't go is logged and the rest still go. */
export async function removeConnectionWebhooks(
  settings: MondaySettings,
  store: CredentialStore & Pick<IntegrationStore, "listDestinationsByConnection">,
  publicUrl: string,
  conn: ConnectionRecord,
): Promise<void> {
  try {
    const webhooks = (await store.listDestinationsByConnection(conn.id)).flatMap((d) =>
      d.provider === "monday" && d.config.webhook ? [d.config.webhook.id] : [],
    );
    if (webhooks.length === 0) return;
    const catalog = mondayCatalogFor(settings, (await mondayAccess(settings, store, publicUrl, conn)).token);
    for (const id of webhooks) {
      try {
        await catalog.deleteWebhook(id);
      } catch (err) {
        console.error(
          `[integrations] could not remove monday.com webhook ${id} of connection ${conn.id}:`,
          errorText(err),
        );
      }
    }
  } catch (err) {
    console.error(`[integrations] could not remove monday.com connection ${conn.id}'s webhooks:`, errorText(err));
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
