import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import {
  BASECAMP_API_URL,
  BASECAMP_APP_URL,
  BASECAMP_LAUNCHPAD_URL,
  BASECAMP_WEBHOOK_TYPES,
  BasecampApiError,
  OAuth2Error,
  basecamp,
  basecampApp,
  basecampAuthorization,
  type BasecampAuthorization,
  type BasecampCatalog,
  type BasecampTodosOptions,
  type OAuth2Client,
} from "@tellfix/integrations";
import type { BasecampDestinationConfig, DestinationInputs } from "@tellfix/shared";

import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord, DestinationRecord, IntegrationStore, Store } from "../store/types.ts";
import { freshAccess, sealStoredTokens, type FreshAccess, type OAuthTokenSet } from "./oauth-tokens.ts";
import { unreadableDestination, type PreparedDestination } from "./tokens.ts";

// The backend's side of Basecamp: our Launchpad app's settings, a
// connection's tokens (sealed at rest, and refreshed when the two-week
// access token runs out: oauth-tokens.ts), and a stored destination turned
// into what @tellfix/integrations sends. A connection is one 37signals
// identity per Team; its external id is the identity's id, and it reaches
// every Basecamp 4 account the person is in. Each destination names the
// account its project is in. Launchpad's refresh tokens can lapse too: a
// refused refresh marks the connection as needing a reconnect.
//
// Status comes back through one webhook per destination, on its Basecamp
// project, for to-dos. It is made when the destination is saved with sync
// on, and removed when the destination changes project, turns sync off, is
// removed, or its connection is. Basecamp signs nothing, so each webhook's
// address ends in a key made for it, 32 random bytes no one can guess:
// /webhooks/basecamp/<connection id>/<project id>/<key>. Only the key's
// SHA-256 is kept, in the destination's config; an event whose key doesn't
// match is answered 404. An event only says which to-do to look at: the
// to-do is read from Basecamp before a report changes.

/** A Basecamp (Launchpad) app of your own. */
export interface BasecampSettings {
  clientId: string;
  clientSecret: string;
  /** Seals stored tokens: INTEGRATIONS_ENCRYPTION_KEY. */
  encryptionKey: string;
  /** Basecamp itself unless set, e.g. to the local fake, which serves
   *  Launchpad (the authorize page, the token endpoint, /authorization.json),
   *  the API (under /api) and the to-do pages from one address. */
  url?: string;
}

type ConnectionIdentity = Pick<ConnectionRecord, "teamId" | "provider" | "externalId">;
type CredentialStore = Pick<IntegrationStore, "getConnection" | "replaceCredentials">;
type TokenStore = Pick<IntegrationStore, "getConnection" | "replaceCredentials" | "setConnectionStatus">;

/** A Basecamp id (an account's, project's or to-do list's): digits only.
 *  Each goes into an API path, so nothing that could step out of it (`/`,
 *  `..`, `?`, `%`) is let through. */
export function isBasecampId(value: string): boolean {
  return /^\d{1,20}$/.test(value);
}

export function launchpadUrlOf(settings: BasecampSettings): string {
  return settings.url ?? BASECAMP_LAUNCHPAD_URL;
}

export function apiUrlOf(settings: BasecampSettings): string {
  return settings.url ? `${settings.url}/api` : BASECAMP_API_URL;
}

export function appUrlOf(settings: BasecampSettings): string {
  return settings.url ?? BASECAMP_APP_URL;
}

/** Where Launchpad sends the browser back after someone approves the app:
 *  the app's redirect URL has to be this. */
export function basecampRedirectUri(publicUrl: string): string {
  return `${publicUrl}/api/integrations/basecamp/callback`;
}

export function basecampAppFor(settings: BasecampSettings, publicUrl: string): OAuth2Client {
  return basecampApp({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: basecampRedirectUri(publicUrl),
    launchpadUrl: launchpadUrlOf(settings),
  });
}

export function basecampCatalogFor(settings: BasecampSettings, token: string, accountId: string): BasecampCatalog {
  return basecamp({ token, accountId, apiUrl: apiUrlOf(settings) });
}

/** Who a token is, and the Basecamp 4 accounts it reaches. */
export function basecampAuthorizationFor(settings: BasecampSettings, token: string): Promise<BasecampAuthorization> {
  return basecampAuthorization({ token, launchpadUrl: launchpadUrlOf(settings) });
}

/** Seals a connection's token pair: it won't open on any other connection. */
export function sealBasecampTokens(settings: BasecampSettings, conn: ConnectionIdentity, tokens: OAuthTokenSet) {
  return sealStoredTokens(settings.encryptionKey, conn, {
    accessToken: tokens.accessToken,
    ...(tokens.refreshToken && { refreshToken: tokens.refreshToken }),
    ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
  });
}

/**
 * A working access token for a Basecamp connection, refreshed (and saved
 * over the pair it replaced) when it is about to run out, and the sealed
 * credentials it came from, to mark exactly those rejected. Throws
 * `UnreadableCredentialsError`, a 401 `BasecampApiError` when Launchpad
 * won't take the refresh token any more (lapsed or revoked: the connection
 * needs connecting again), and `OAuth2Error` when Launchpad can't be reached
 * or refuses our app, which is ours to fix and marks nothing.
 */
export function basecampAccess(
  settings: BasecampSettings,
  store: CredentialStore,
  publicUrl: string,
  conn: ConnectionRecord,
): Promise<FreshAccess<OAuthTokenSet>> {
  const app = basecampAppFor(settings, publicUrl);
  return freshAccess<OAuthTokenSet>({
    key: settings.encryptionKey,
    store,
    conn,
    async refresh(refreshToken) {
      try {
        return await app.refresh(refreshToken);
      } catch (err) {
        if (err instanceof OAuth2Error && err.rejected) throw new BasecampApiError(401, err.message);
        throw err;
      }
    },
  });
}

/** A new webhook's key: 32 random bytes, as hex. */
export function newWebhookKey(): string {
  return randomBytes(32).toString("hex");
}

/** What is kept of a key: its SHA-256, as hex. */
export function webhookKeyHash(key: string): string {
  return createHash("sha256").update(key).digest("hex");
}

/** Whether `key` is the one whose hash a destination keeps. */
export function webhookKeyMatches(key: string, keyHash: string | undefined): boolean {
  if (!keyHash || !/^[0-9a-f]{64}$/.test(key)) return false;
  const a = Buffer.from(webhookKeyHash(key), "hex");
  const b = Buffer.from(keyHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Where one destination's webhook sends to-do events. */
export function basecampWebhookUrl(publicUrl: string, connectionId: string, projectId: string, key: string): string {
  return `${publicUrl}/webhooks/basecamp/${encodeURIComponent(connectionId)}/${encodeURIComponent(projectId)}/${encodeURIComponent(key)}`;
}

/** A stored destination as the options `basecampTodos()` takes. */
export function todosOptions(
  settings: BasecampSettings,
  config: BasecampDestinationConfig,
  token: string,
): BasecampTodosOptions {
  return {
    token,
    accountId: config.account.id,
    projectId: config.project.id,
    todolistId: config.todolist.id,
    ...(config.featureTodolist && { featureTodolistId: config.featureTodolist.id }),
    apiUrl: apiUrlOf(settings),
    appUrl: appUrlOf(settings),
  };
}

/** As other tools', with the token it used: adding the webhook needs it next. */
export type PreparedBasecampDestination =
  | { ok: true; config: BasecampDestinationConfig; token: string }
  | Extract<PreparedDestination<BasecampDestinationConfig>, { ok: false }>;

/** Why a token couldn't be had, as `prepareBasecampDestination` answers. A
 *  refresh token Launchpad refused marks the connection. */
async function tokenFailure(
  store: TokenStore,
  conn: ConnectionRecord,
  err: unknown,
): Promise<Exclude<PreparedBasecampDestination, { ok: true }>> {
  if (err instanceof UnreadableCredentialsError) return unreadableDestination(conn, err);
  if (err instanceof OAuth2Error) return { ok: false, rejected: false, status: 502, error: err.message };
  if (!(err instanceof BasecampApiError)) throw err;
  if (err.status === 401) await store.setConnectionStatus(conn.id, "needs_reauth", { credentials: conn.credentials });
  return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
}

/**
 * What the dashboard picked, by id, as a destination to save: the token
 * checked to still be the connection's 37signals identity, the account to
 * be one of the Basecamp 4 accounts Launchpad says it reaches, the project
 * looked up in that account, checked active and with a To-dos tool, and
 * each to-do list read to be the project's. `rejected`: Basecamp no longer takes the connection
 * (it is already marked). `unreadable`: the stored token can't be opened.
 * The config has no webhook yet: `syncWebhook` adds it.
 */
export async function prepareBasecampDestination(
  settings: BasecampSettings,
  store: TokenStore,
  publicUrl: string,
  conn: ConnectionRecord,
  input: DestinationInputs["basecamp"],
): Promise<PreparedBasecampDestination> {
  let access: FreshAccess<OAuthTokenSet>;
  try {
    access = await basecampAccess(settings, store, publicUrl, conn);
  } catch (err) {
    return tokenFailure(store, conn, err);
  }
  const { token, credentials } = access;
  const invalid = (error: string) => ({ ok: false as const, rejected: false, status: 422 as const, error });
  try {
    const who = await basecampAuthorizationFor(settings, token);
    // The token now speaks for someone else (another person approved the
    // app since): their accounts aren't this connection's.
    if (who.identity.id !== conn.externalId) {
      return invalid(
        `This connection is for another Basecamp person than ${who.identity.name}. Connect Basecamp again.`,
      );
    }
    const account = who.accounts.find((a) => a.id === input.accountId);
    if (!account) return invalid("Tellfix can't reach that Basecamp account any more. Pick another.");
    const catalog = basecampCatalogFor(settings, token, account.id);
    let project;
    try {
      project = await catalog.project(input.projectId);
    } catch (err) {
      if (err instanceof BasecampApiError && (err.status === 404 || err.status === 403)) {
        return invalid("Tellfix can't reach that project any more. Pick another.");
      }
      throw err;
    }
    if (!project.active)
      return invalid(`${project.name} is archived or in the trash in Basecamp. Pick another project.`);
    if (!project.todosetId)
      return invalid(`${project.name} has its To-dos turned off in Basecamp. Turn them on, or pick another project.`);
    // Each list read on its own: one past the pages the picker reads still counts.
    const todolist = await catalog.todolist(project.id, input.todolistId);
    const featureTodolist =
      input.featureTodolistId && input.featureTodolistId !== input.todolistId
        ? await catalog.todolist(project.id, input.featureTodolistId)
        : input.featureTodolistId
          ? todolist
          : undefined;
    if (!todolist || (input.featureTodolistId && !featureTodolist)) {
      return invalid(`A to-do list you picked isn't in ${project.name} any more. Pick it again.`);
    }
    return {
      ok: true,
      token,
      config: {
        account,
        project: { id: project.id, name: project.name },
        todolist,
        ...(featureTodolist && { featureTodolist }),
        ...(input.syncStatus !== undefined && { syncStatus: input.syncStatus }),
      },
    };
  } catch (err) {
    if (!(err instanceof BasecampApiError)) throw err;
    // Only the tokens this request used: a refresh on the way, or a reconnect since, sealed new ones.
    if (err.status === 401) await store.setConnectionStatus(conn.id, "needs_reauth", { credentials });
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
}

type BasecampDestination = Extract<DestinationRecord, { provider: "basecamp" }>;

/** Whether a destination's status syncs: on unless turned off. */
export function syncsStatus(config: BasecampDestinationConfig): boolean {
  return config.syncStatus !== false;
}

/**
 * The webhook a destination about to be saved needs, given what it replaces
 * (`previous`, the project's Basecamp destination and its connection, if
 * any): with sync on, the previous one when it is the same connection's
 * webhook on the same Basecamp project and Basecamp still delivers to it,
 * else a new one; with sync off, none. Returns the config to save and the
 * webhook to remove once it is saved (the previous one, when it isn't kept).
 * A webhook Basecamp won't make (an address that isn't HTTPS, a person who
 * can't add one) is logged and left out, so the destination still saves;
 * saving again tries again.
 */
export async function syncWebhook(
  settings: BasecampSettings,
  publicUrl: string,
  target: { projectId: string; conn: ConnectionRecord; config: BasecampDestinationConfig; token: string },
  previous: { destination: BasecampDestination; connection: ConnectionRecord } | null,
): Promise<{
  config: BasecampDestinationConfig;
  obsolete: { conn: ConnectionRecord; accountId: string; webhookId: string } | null;
}> {
  const { projectId, conn, token } = target;
  const config: BasecampDestinationConfig = { ...target.config };
  delete config.webhook;
  const before = previous?.destination.config.webhook;
  const syncing = syncsStatus(config);
  const catalog = basecampCatalogFor(settings, token, config.account.id);
  const keep =
    syncing &&
    before &&
    before.keyHash &&
    previous.connection.id === conn.id &&
    previous.destination.config.account.id === config.account.id &&
    previous.destination.config.project.id === config.project.id;
  if (keep && (await stillDelivers(catalog, before.id)))
    return { config: { ...config, webhook: before }, obsolete: null };
  if (syncing) {
    const key = newWebhookKey();
    try {
      const made = await catalog.addWebhook(
        config.project.id,
        basecampWebhookUrl(publicUrl, conn.id, projectId, key),
        BASECAMP_WEBHOOK_TYPES,
      );
      config.webhook = { id: made.id, keyHash: webhookKeyHash(key) };
    } catch (err) {
      console.error(
        `[integrations] Basecamp would not add the webhook for project ${config.project.id}:`,
        errorText(err),
      );
    }
  }
  const obsolete =
    before && previous
      ? { conn: previous.connection, accountId: previous.destination.config.account.id, webhookId: before.id }
      : null;
  return { config, obsolete };
}

/** Whether Basecamp still has the webhook and still sends to it (it turns
 *  one off after ten failed deliveries in a row): saving again is how it is
 *  made again. A lookup that fails counts as yes: it is kept, as it would
 *  have been. */
async function stillDelivers(catalog: BasecampCatalog, webhookId: string): Promise<boolean> {
  try {
    return (await catalog.webhook(webhookId))?.active === true;
  } catch (err) {
    console.error(`[integrations] could not look up Basecamp webhook ${webhookId}:`, errorText(err));
    return true;
  }
}

/** Removes one webhook in Basecamp. Never throws: a webhook that can't be
 *  removed (a revoked token) is logged; its events then go to a key no
 *  destination keeps, are answered 404, and Basecamp turns it off. */
export async function removeWebhook(
  settings: BasecampSettings,
  store: CredentialStore,
  publicUrl: string,
  conn: ConnectionRecord,
  accountId: string,
  webhookId: string,
): Promise<void> {
  try {
    const { token } = await basecampAccess(settings, store, publicUrl, conn);
    await basecampCatalogFor(settings, token, accountId).deleteWebhook(webhookId);
  } catch (err) {
    console.error(`[integrations] could not remove Basecamp webhook ${webhookId}:`, errorText(err));
  }
}

/**
 * A project's Basecamp webhook, read before its destination (or the
 * project) is deleted, as the row that names it goes too. With
 * `connectionId`, only the destination of that connection's: one of another
 * connection's stays. Returns what removes it afterwards, which never
 * throws; a no-op when there is none.
 */
export async function projectWebhookRemover(
  store: Store,
  settings: BasecampSettings | null | undefined,
  publicUrl: string,
  projectId: string,
  connectionId?: string,
): Promise<() => Promise<void>> {
  const integrations = store.integrations;
  if (!settings || !integrations) return async () => {};
  const target = (await integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === "basecamp" && (connectionId === undefined || t.connection.id === connectionId),
  );
  const config = target?.destination.provider === "basecamp" ? target.destination.config : undefined;
  if (!target || !config?.webhook) return async () => {};
  const webhookId = config.webhook.id;
  return () => removeWebhook(settings, integrations, publicUrl, target.connection, config.account.id, webhookId);
}

/**
 * After a connection is connected again: each of its destinations that syncs
 * gets its webhook checked, and made again when Basecamp no longer has it or
 * has turned it off (a grant revoked can take its webhooks with it, and ten
 * failed deliveries turn one off). A webhook Basecamp still delivers to is
 * kept, and one it won't make leaves the destination as it was, for a save
 * to try again. Never throws.
 */
export async function resyncConnectionWebhooks(
  settings: BasecampSettings,
  store: CredentialStore & Pick<IntegrationStore, "listDestinationsByConnection" | "saveDestination">,
  publicUrl: string,
  conn: ConnectionRecord,
): Promise<void> {
  try {
    const syncing = (await store.listDestinationsByConnection(conn.id)).filter(
      (d): d is BasecampDestination => d.provider === "basecamp" && syncsStatus(d.config),
    );
    if (syncing.length === 0) return;
    const { token } = await basecampAccess(settings, store, publicUrl, conn);
    for (const destination of syncing) {
      try {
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
          provider: "basecamp",
          config,
          enabled: destination.enabled,
        });
        if (obsolete)
          await removeWebhook(settings, store, publicUrl, obsolete.conn, obsolete.accountId, obsolete.webhookId);
      } catch (err) {
        console.error(
          `[integrations] could not check Basecamp webhook of destination ${destination.id}:`,
          errorText(err),
        );
      }
    }
  } catch (err) {
    console.error(`[integrations] could not check Basecamp connection ${conn.id}'s webhooks:`, errorText(err));
  }
}

/** Removes the webhook of every destination a connection serves, in every
 *  project of its Team, before it is disconnected. Never throws: one that
 *  won't go is logged and the rest still go. */
export async function removeConnectionWebhooks(
  settings: BasecampSettings,
  store: CredentialStore & Pick<IntegrationStore, "listDestinationsByConnection">,
  publicUrl: string,
  conn: ConnectionRecord,
): Promise<void> {
  try {
    const webhooks = (await store.listDestinationsByConnection(conn.id)).flatMap((d) =>
      d.provider === "basecamp" && d.config.webhook
        ? [{ accountId: d.config.account.id, id: d.config.webhook.id }]
        : [],
    );
    if (webhooks.length === 0) return;
    const { token } = await basecampAccess(settings, store, publicUrl, conn);
    for (const hook of webhooks) {
      try {
        await basecampCatalogFor(settings, token, hook.accountId).deleteWebhook(hook.id);
      } catch (err) {
        console.error(
          `[integrations] could not remove Basecamp webhook ${hook.id} of connection ${conn.id}:`,
          errorText(err),
        );
      }
    }
  } catch (err) {
    console.error(`[integrations] could not remove Basecamp connection ${conn.id}'s webhooks:`, errorText(err));
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
