import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import {
  OAuth2Error,
  WRIKE_DEFAULT_HOST,
  WrikeApiError,
  wrike,
  wrikeApiBase,
  wrikeApp,
  wrikeIdentity,
  type WrikeApp,
  type WrikeCatalog,
  type WrikeIdentity,
  type WrikeTasksOptions,
} from "@tellfix/integrations";
import type { DestinationInputs, WrikeDestinationConfig, WrikeFolderRef, WrikeWebhookRef } from "@tellfix/shared";

import { UnreadableCredentialsError, type SealedCredentials } from "../store/credentials.ts";
import type { ConnectionRecord, DestinationRecord, IntegrationStore, Store } from "../store/types.ts";
import { newWebhookKey, staleWebhookKey } from "./asana.ts";
import { freshAccess, openStoredTokens, sealStoredTokens, type OAuthTokenSet } from "./oauth-tokens.ts";
import { unreadableDestination, type PreparedDestination } from "./tokens.ts";

export { newWebhookKey, staleWebhookKey };

// The backend's side of Wrike: our App Console app's settings, a
// connection's tokens (sealed at rest with the data centre's host, and
// refreshed when the hour-long access token runs out: oauth-tokens.ts, which
// also keeps two refreshes from racing, as each one voids the refresh token
// it used), and a stored destination turned into what @tellfix/integrations
// sends. A connection is one Wrike user in one account (its external id is
// `<account id>:<user id>`); a refused refresh, or a 401, marks it as
// needing a reconnect.
//
// Status comes back through webhooks on the destination's folders, for
// TaskStatusChanged: made when the destination is saved with sync on,
// removed when it changes folders, turns sync off, is removed, or its
// connection is. They share one address per destination,
// /webhooks/wrike/<connection id>/<project id>/<key>, and are signed with a
// secret made for that address: HMAC-SHA256 of the address's parts, keyed
// with INTEGRATIONS_ENCRYPTION_KEY. Wrike checks the secret with a handshake
// while the webhook is being made, before the destination that would hold
// it is saved, so the secret is made again from the address each time
// rather than stored; it is per destination and only the deployment can
// make it, as a sealed one would be. The destination keeps the key's
// SHA-256. An event is only a hint: the task is read from Wrike before a
// report changes.

/** A Wrike App Console app of your own. */
export interface WrikeSettings {
  clientId: string;
  clientSecret: string;
  /** Seals stored tokens and makes webhook secrets: INTEGRATIONS_ENCRYPTION_KEY. */
  encryptionKey: string;
  /** Wrike itself unless set, e.g. to the local fake, which serves the
   *  sign-in, the token endpoint and the API (as its own host) from one address. */
  url?: string;
}

type ConnectionIdentity = Pick<ConnectionRecord, "teamId" | "provider" | "externalId">;
type CredentialStore = Pick<IntegrationStore, "getConnection" | "replaceCredentials">;
type TokenStore = Pick<IntegrationStore, "getConnection" | "replaceCredentials" | "setConnectionStatus">;

/** What a Wrike connection stores: its token pair, and the data centre's
 *  host its grant is for. */
export interface StoredWrikeTokens extends OAuthTokenSet {
  host?: string;
}

/** A Wrike id (a space's or folder's): letters and digits only. Each goes
 *  into an API path, so nothing that could step out of it (`/`, `..`, `?`,
 *  `%`) is let through. */
export function isWrikeId(value: string): boolean {
  return /^[A-Za-z0-9]{1,64}$/.test(value);
}

/** Seals a connection's token pair with its host: it won't open on any
 *  other connection. */
export function sealWrikeTokens(
  settings: Pick<WrikeSettings, "encryptionKey">,
  conn: ConnectionIdentity,
  tokens: StoredWrikeTokens,
) {
  const stored: StoredWrikeTokens = {
    accessToken: tokens.accessToken,
    ...(tokens.refreshToken && { refreshToken: tokens.refreshToken }),
    ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
    ...(tokens.host && { host: tokens.host }),
  };
  return sealStoredTokens(settings.encryptionKey, conn, stored);
}

/** Where Wrike sends the browser back after someone approves the app: the
 *  app's redirect URL has to be this. */
export function wrikeRedirectUri(publicUrl: string): string {
  return `${publicUrl}/api/integrations/wrike/callback`;
}

export function wrikeAppFor(settings: WrikeSettings, publicUrl: string): WrikeApp {
  return wrikeApp({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: wrikeRedirectUri(publicUrl),
    ...(settings.url && { baseUrl: settings.url }),
  });
}

/** The API base for a grant's host. Throws for a host that isn't Wrike's. */
export function apiBaseOf(settings: WrikeSettings, host: string | undefined): string {
  return wrikeApiBase(host ?? (settings.url ? new URL(settings.url).host : WRIKE_DEFAULT_HOST), settings.url);
}

/** A token that works, and where its API is. */
export interface WrikeGrant {
  token: string;
  apiBase: string;
  /** The sealed credentials the token came from: what a 401 marks. Absent
   *  for a token not yet stored (the sign-in callback's). */
  credentials?: SealedCredentials | null;
}

/**
 * A working access token for a Wrike connection, refreshed at its data
 * centre (and saved over the pair it replaced: a refresh voids the refresh
 * token it used) when it is about to run out, with that data centre's API
 * base and the sealed credentials it came from. Throws
 * `UnreadableCredentialsError`, a 401 `WrikeApiError` when Wrike won't take
 * the refresh token any more or the grant is for a host that isn't this
 * server's Wrike (the connection needs connecting again), and `OAuth2Error`
 * when Wrike can't be reached or refuses our app, which is ours to fix and
 * marks nothing.
 */
export async function wrikeGrant(
  settings: WrikeSettings,
  store: CredentialStore,
  publicUrl: string,
  conn: ConnectionRecord,
): Promise<Required<WrikeGrant>> {
  const app = wrikeAppFor(settings, publicUrl);
  const access = await freshAccess<StoredWrikeTokens>({
    key: settings.encryptionKey,
    store,
    conn,
    async refresh(refreshToken) {
      // A grant is refreshed at its own data centre's host, which is kept
      // beside the pair and never changes: read it off the connection.
      const { host } = await openStoredTokens<StoredWrikeTokens>(settings.encryptionKey, conn);
      const at = host ?? (settings.url ? new URL(settings.url).host : WRIKE_DEFAULT_HOST);
      // Never a refresh token, or our client secret, to a host this server
      // doesn't take (WRIKE_URL changed since): only connecting again helps.
      if (!hostAllowed(settings, at)) throw foreignHost();
      try {
        // The host it names again is the one it was refreshed at: the stored one stays.
        const tokens = await app.refresh(refreshToken, at);
        return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAt: tokens.expiresAt };
      } catch (err) {
        if (err instanceof OAuth2Error && err.rejected) throw new WrikeApiError(401, { errorDescription: err.message });
        throw err;
      }
    },
  });
  let apiBase: string;
  try {
    apiBase = apiBaseOf(settings, access.stored.host);
  } catch {
    // Connected through another Wrike (WRIKE_URL changed): only connecting
    // again gets a grant this server will use.
    throw foreignHost();
  }
  return { token: access.token, apiBase, credentials: access.credentials };
}

function hostAllowed(settings: WrikeSettings, host: string): boolean {
  try {
    wrikeApiBase(host, settings.url);
    return true;
  } catch {
    return false;
  }
}

function foreignHost(): WrikeApiError {
  return new WrikeApiError(401, { errorDescription: "the connection's Wrike host isn't this server's" });
}

export function wrikeCatalogFor(grant: WrikeGrant): WrikeCatalog {
  return wrike({ token: grant.token, apiBase: grant.apiBase });
}

export function wrikeIdentityFor(grant: WrikeGrant): Promise<WrikeIdentity> {
  return wrikeIdentity({ token: grant.token, apiBase: grant.apiBase });
}

/** A connection's external id: the user, in their account. */
export function wrikeExternalId(identity: Pick<WrikeIdentity, "accountId" | "userId">): string {
  return `${identity.accountId}:${identity.userId}`;
}

/** What is kept of a webhook key: its SHA-256, as hex. */
export function webhookKeyHash(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** Whether `key` is the one whose hash a destination keeps. */
export function webhookKeyMatches(key: string, keyHash: string | undefined): boolean {
  if (!keyHash || !/^[0-9a-f]{64}$/.test(keyHash) || key.length > 200) return false;
  const a = Buffer.from(webhookKeyHash(key), "hex");
  const b = Buffer.from(keyHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The secret the webhooks at one address are signed with: made from the
 *  address's parts and the deployment's key, never stored. */
export function wrikeWebhookSecret(
  settings: Pick<WrikeSettings, "encryptionKey">,
  connectionId: string,
  projectId: string,
  key: string,
): string {
  return createHmac("sha256", settings.encryptionKey)
    .update(`wrike-webhook\n${connectionId}\n${projectId}\n${key}`)
    .digest("hex");
}

/** Where one destination's webhooks send status changes. */
export function wrikeWebhookUrl(publicUrl: string, connectionId: string, projectId: string, key: string): string {
  return `${publicUrl}/webhooks/wrike/${encodeURIComponent(connectionId)}/${encodeURIComponent(projectId)}/${encodeURIComponent(key)}`;
}

/** A stored destination as the options `wrikeTasks()` takes. */
export function tasksOptions(config: WrikeDestinationConfig, grant: WrikeGrant): WrikeTasksOptions {
  return {
    token: grant.token,
    apiBase: grant.apiBase,
    folderId: config.folder.id,
    ...(config.featureFolder && { featureFolderId: config.featureFolder.id }),
  };
}

/** As other tools', with the grant it used and the space's folders: adding
 *  the webhooks needs them next. */
export type PreparedWrikeDestination =
  | { ok: true; config: WrikeDestinationConfig; grant: WrikeGrant; folders: WrikeFolderRef[] }
  | Extract<PreparedDestination<WrikeDestinationConfig>, { ok: false }>;

/** Why a token couldn't be had, as `prepareWrikeDestination` answers. A
 *  refresh token Wrike refused marks the connection. */
async function tokenFailure(
  store: TokenStore,
  conn: ConnectionRecord,
  err: unknown,
): Promise<Exclude<PreparedWrikeDestination, { ok: true }>> {
  if (err instanceof UnreadableCredentialsError) return unreadableDestination(conn, err);
  if (err instanceof OAuth2Error) return { ok: false, rejected: false, status: 502, error: err.message };
  if (!(err instanceof WrikeApiError)) throw err;
  if (err.status === 401) await store.setConnectionStatus(conn.id, "needs_reauth", { credentials: conn.credentials });
  return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
}

/**
 * What the dashboard picked, by id, as a destination to save: the token
 * checked to still be the connection's Wrike user in its account, the space
 * to be one the connection reaches, and the folders the space's.
 * `rejected`: Wrike no longer takes the connection (it is already marked).
 * `unreadable`: the stored token can't be opened. The config has no webhook
 * yet: `syncWebhook` adds it.
 */
export async function prepareWrikeDestination(
  settings: WrikeSettings,
  store: TokenStore,
  publicUrl: string,
  conn: ConnectionRecord,
  input: DestinationInputs["wrike"],
): Promise<PreparedWrikeDestination> {
  let grant: WrikeGrant;
  try {
    grant = await wrikeGrant(settings, store, publicUrl, conn);
  } catch (err) {
    return tokenFailure(store, conn, err);
  }
  const invalid = (error: string) => ({ ok: false as const, rejected: false, status: 422 as const, error });
  try {
    // The token now speaks for someone else, or another account (someone
    // approved the app again as another user): its spaces aren't this
    // connection's.
    const who = await wrikeIdentityFor(grant);
    if (wrikeExternalId(who) !== conn.externalId) {
      return invalid(
        `This connection is for another Wrike user or account than ${who.name} (${who.accountName}). Connect Wrike again.`,
      );
    }
    const catalog = wrikeCatalogFor(grant);
    const space = (await catalog.spaces()).find((s) => s.id === input.spaceId);
    if (!space) return invalid("Tellfix can't reach that Wrike space any more. Pick another.");
    const folders = await catalog.folders(space.id);
    const folder = folders.find((f) => f.id === input.folderId);
    const featureFolder = input.featureFolderId ? folders.find((f) => f.id === input.featureFolderId) : undefined;
    if (!folder || (input.featureFolderId && !featureFolder)) {
      return invalid(`A folder or project you picked isn't in ${space.name} any more. Pick it again.`);
    }
    return {
      ok: true,
      grant,
      folders,
      config: {
        space,
        folder: { id: folder.id, name: folder.name },
        ...(featureFolder && { featureFolder: { id: featureFolder.id, name: featureFolder.name } }),
        ...(input.syncStatus !== undefined && { syncStatus: input.syncStatus }),
      },
    };
  } catch (err) {
    if (!(err instanceof WrikeApiError)) throw err;
    // Only the tokens this request used: a refresh on the way, or a reconnect since, sealed new ones.
    if (err.status === 401)
      await store.setConnectionStatus(conn.id, "needs_reauth", { credentials: grant.credentials ?? conn.credentials });
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
}

type WrikeDestination = Extract<DestinationRecord, { provider: "wrike" }>;

/** The folders a destination files into, once each. */
export function destinationFolders(config: Pick<WrikeDestinationConfig, "folder" | "featureFolder">): string[] {
  return [...new Set([config.folder.id, ...(config.featureFolder ? [config.featureFolder.id] : [])])];
}

/**
 * The folders a destination's webhooks go on: each it files into, except one
 * inside another of them (by the space's tree, `folders`). A webhook is
 * recursive, so the outer one already tells Tellfix about the inner one's
 * tasks, and a second would deliver each change twice. Without the tree,
 * every folder.
 */
export function webhookFolders(
  config: Pick<WrikeDestinationConfig, "folder" | "featureFolder">,
  folders: readonly WrikeFolderRef[] | null,
): string[] {
  const own = destinationFolders(config);
  if (!folders || own.length < 2) return own;
  const parentOf = new Map(folders.map((f) => [f.id, f.parentId]));
  const inside = (id: string) => {
    const seen = new Set<string>();
    for (let up = parentOf.get(id); up && !seen.has(up); up = parentOf.get(up)) {
      if (own.includes(up)) return true;
      seen.add(up);
    }
    return false;
  };
  return own.filter((id) => !inside(id));
}

/**
 * The webhooks a destination about to be saved needs, given what it
 * replaces (`previous`, the project's Wrike destination and its connection,
 * if any): with sync on, the previous ones when they are the same
 * connection's, on the same folders, and Wrike still has them (a suspended
 * one is turned back on); else new ones at a new address, one per folder
 * (`webhookFolders`: none inside another; `folders` is the space's tree,
 * read here when not given). With sync off, none. Returns the config to save
 * and the webhooks to remove once it is saved (the previous ones, when they
 * aren't kept). New webhooks are all made or none are: when Wrike won't make
 * one (an address it can't reach, a failed handshake, a user who can't), it
 * is logged, the ones just made are removed, and the destination saves
 * without webhooks, which its card warns about; saving again tries again.
 */
export async function syncWebhook(
  settings: WrikeSettings,
  publicUrl: string,
  target: {
    projectId: string;
    conn: ConnectionRecord;
    config: WrikeDestinationConfig;
    grant: WrikeGrant;
    folders?: WrikeFolderRef[];
  },
  previous: { destination: WrikeDestination; connection: ConnectionRecord } | null,
): Promise<{ config: WrikeDestinationConfig; obsolete: { conn: ConnectionRecord; webhookIds: string[] } | null }> {
  const { projectId, conn, grant } = target;
  const config: WrikeDestinationConfig = { ...target.config };
  delete config.webhook;
  const before = previous?.destination.config.webhook;
  const syncing = config.syncStatus !== false;
  const catalog = wrikeCatalogFor(grant);
  let tree = target.folders ?? null;
  if (!tree && syncing && destinationFolders(config).length > 1) {
    tree = await catalog.folders(config.space.id).catch((err: unknown) => {
      console.error(`[integrations] could not read Wrike space ${config.space.id}'s folders:`, errorText(err));
      return null;
    });
  }
  const folders = webhookFolders(config, tree);
  const sameFolders =
    before !== undefined &&
    before.hooks.length === folders.length &&
    folders.every((f) => before.hooks.some((h) => h.folderId === f));
  const keep = syncing && before?.keyHash && previous?.connection.id === conn.id && sameFolders;
  if (keep && (await stillDelivers(catalog, before))) return { config: { ...config, webhook: before }, obsolete: null };
  if (syncing) {
    const key = newWebhookKey();
    const url = wrikeWebhookUrl(publicUrl, conn.id, projectId, key);
    const secret = wrikeWebhookSecret(settings, conn.id, projectId, key);
    const hooks: WrikeWebhookRef["hooks"] = [];
    let complete = true;
    for (const folderId of folders) {
      try {
        const made = await catalog.addWebhook(folderId, url, secret);
        hooks.push({ id: made.id, folderId });
      } catch (err) {
        console.error(`[integrations] Wrike would not add the webhook for folder ${folderId}:`, errorText(err));
        complete = false;
        break;
      }
    }
    if (complete && hooks.length > 0) {
      config.webhook = { hooks, keyHash: webhookKeyHash(key) };
    } else {
      // Not some folders syncing and others silently not: none, and the card says so.
      for (const hook of hooks) {
        await catalog.deleteWebhook(hook.id).catch((err: unknown) => {
          console.error(`[integrations] could not remove Wrike webhook ${hook.id}:`, errorText(err));
        });
      }
    }
  }
  const obsolete =
    before && previous && before.hooks.length > 0
      ? { conn: previous.connection, webhookIds: before.hooks.map((h) => h.id) }
      : null;
  return { config, obsolete };
}

/** Whether Wrike still has every webhook, turning a suspended one (three
 *  failed deliveries, or a 4xx answer) back on. A lookup that fails counts
 *  as yes: they are kept, as they would have been. */
async function stillDelivers(catalog: WrikeCatalog, webhook: WrikeWebhookRef): Promise<boolean> {
  for (const hook of webhook.hooks) {
    try {
      const found = await catalog.webhook(hook.id);
      if (!found) return false;
      if (!found.active) {
        try {
          await catalog.activateWebhook(hook.id);
        } catch (err) {
          // Still suspended: new webhooks take over.
          console.error(`[integrations] Wrike would not turn webhook ${hook.id} back on:`, errorText(err));
          return false;
        }
      }
    } catch (err) {
      console.error(`[integrations] could not look up Wrike webhook ${hook.id}:`, errorText(err));
    }
  }
  return true;
}

/** Removes webhooks in Wrike. Never throws: one that can't be removed (a
 *  revoked token) is logged; its events then go to a key no destination
 *  keeps, are refused, and Wrike suspends it. */
export async function removeWebhooks(
  settings: WrikeSettings,
  store: CredentialStore,
  publicUrl: string,
  conn: ConnectionRecord,
  webhookIds: readonly string[],
): Promise<void> {
  if (webhookIds.length === 0) return;
  try {
    const catalog = wrikeCatalogFor(await wrikeGrant(settings, store, publicUrl, conn));
    for (const id of webhookIds) {
      await catalog.deleteWebhook(id).catch((err: unknown) => {
        console.error(`[integrations] could not remove Wrike webhook ${id}:`, errorText(err));
      });
    }
  } catch (err) {
    console.error(`[integrations] could not remove Wrike webhooks ${webhookIds.join(", ")}:`, errorText(err));
  }
}

/**
 * A project's Wrike webhooks, read before its destination (or the project)
 * is deleted, as the row that names them goes too. With `connectionId`,
 * only the destination of that connection's: one of another connection's
 * stays. Returns what removes them afterwards, which never throws; a no-op
 * when there are none.
 */
export async function projectWebhookRemover(
  store: Store,
  settings: WrikeSettings | null | undefined,
  publicUrl: string,
  projectId: string,
  connectionId?: string,
): Promise<() => Promise<void>> {
  const integrations = store.integrations;
  if (!settings || !integrations) return async () => {};
  const target = (await integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === "wrike" && (connectionId === undefined || t.connection.id === connectionId),
  );
  const config = target?.destination.provider === "wrike" ? target.destination.config : undefined;
  if (!target || !config?.webhook) return async () => {};
  const ids = config.webhook.hooks.map((h) => h.id);
  return () => removeWebhooks(settings, integrations, publicUrl, target.connection, ids);
}

/**
 * After a connection is connected again: each of its destinations that syncs
 * gets its webhooks checked, and made again when Wrike no longer has one or
 * won't turn a suspended one back on (a grant revoked can take its webhooks
 * with it, and failed deliveries suspend them). Webhooks Wrike still
 * delivers to are kept, and ones it won't make leave the destination as it
 * was, for a save to try again. Never throws.
 */
export async function resyncConnectionWebhooks(
  settings: WrikeSettings,
  store: TokenStore & Pick<IntegrationStore, "listDestinationsByConnection" | "saveDestination">,
  publicUrl: string,
  conn: ConnectionRecord,
): Promise<void> {
  try {
    const syncing = (await store.listDestinationsByConnection(conn.id)).filter(
      (d): d is WrikeDestination => d.provider === "wrike" && d.config.syncStatus !== false,
    );
    if (syncing.length === 0) return;
    const grant = await wrikeGrant(settings, store, publicUrl, conn);
    for (const destination of syncing) {
      try {
        const { config, obsolete } = await syncWebhook(
          settings,
          publicUrl,
          { projectId: destination.projectId, conn, config: destination.config, grant },
          { destination, connection: conn },
        );
        // Kept, or none made: nothing to save.
        if (!config.webhook || config.webhook.keyHash === destination.config.webhook?.keyHash) continue;
        await store.saveDestination({
          projectId: destination.projectId,
          connectionId: conn.id,
          provider: "wrike",
          config,
          enabled: destination.enabled,
        });
        if (obsolete) await removeWebhooks(settings, store, publicUrl, obsolete.conn, obsolete.webhookIds);
      } catch (err) {
        console.error(
          `[integrations] could not check the Wrike webhooks of destination ${destination.id}:`,
          errorText(err),
        );
      }
    }
  } catch (err) {
    console.error(`[integrations] could not check Wrike connection ${conn.id}'s webhooks:`, errorText(err));
  }
}

/** Removes the webhooks of every destination a connection serves, in every
 *  project of its Team, before it is disconnected. Never throws: one that
 *  won't go is logged and the rest still go. */
export async function removeConnectionWebhooks(
  settings: WrikeSettings,
  store: CredentialStore & Pick<IntegrationStore, "listDestinationsByConnection">,
  publicUrl: string,
  conn: ConnectionRecord,
): Promise<void> {
  try {
    const ids = (await store.listDestinationsByConnection(conn.id)).flatMap((d) =>
      d.provider === "wrike" && d.config.webhook ? d.config.webhook.hooks.map((h) => h.id) : [],
    );
    // Each on its own (removeWebhooks): one that won't go doesn't stop the rest.
    await removeWebhooks(settings, store, publicUrl, conn, ids);
  } catch (err) {
    console.error(`[integrations] could not remove Wrike connection ${conn.id}'s webhooks:`, errorText(err));
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
