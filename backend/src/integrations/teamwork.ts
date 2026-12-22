import { createHmac } from "node:crypto";

import {
  TEAMWORK_WEBHOOK_EVENTS,
  TeamworkApiError,
  teamwork,
  teamworkApiBase,
  teamworkApp,
  teamworkIdentity,
  type TeamworkApp,
  type TeamworkCatalog,
  type TeamworkIdentity,
  type TeamworkTasksOptions,
} from "@tellfix/integrations";
import type { DestinationInputs, TeamworkDestinationConfig, TeamworkWebhookRef } from "@tellfix/shared";

import {
  connectionContext,
  openCredentials,
  sealCredentials,
  UnreadableCredentialsError,
  type SealedCredentials,
} from "../store/credentials.ts";
import type { ConnectionRecord, DestinationRecord, IntegrationStore, Store } from "../store/types.ts";
import { newWebhookKey, staleWebhookKey } from "./asana.ts";
import type { ReviewableSettings } from "./review.ts";
import { unreadableDestination, type PreparedDestination } from "./tokens.ts";
import { webhookKeyHash, webhookKeyMatches } from "./wrike.ts";

export { newWebhookKey, staleWebhookKey, webhookKeyHash, webhookKeyMatches };

// The backend's side of Teamwork (Teamwork.com Projects): our Developer
// Portal app's settings, a connection's token (sealed at rest with the site
// its installation names), and a stored destination turned into what
// @tellfix/integrations sends. A connection is one Teamwork user on one site
// (its external id is `<installation id>:<user id>`). Teamwork's tokens
// don't expire and there is no refresh token: a 401 marks the connection as
// needing a reconnect.
//
// Status comes back through two webhooks per destination on its Teamwork
// project, one for TASK.COMPLETED and one for TASK.REOPENED: made when the
// destination is saved with sync on, removed when it changes project, turns
// sync off, is removed, or its connection is. They share one address,
// /webhooks/teamwork/<connection id>/<project id>/<key>, and are signed with
// a token made for that address (`X-Projects-Signature`, HMAC-SHA256 of the
// body): HMAC-SHA256 of the address's parts, keyed with
// INTEGRATIONS_ENCRYPTION_KEY, so it is never stored; the destination keeps
// the key's SHA-256. Webhooks need a paid Teamwork plan: when Teamwork won't
// make them, the destination is saved without them, Tellfix still moves
// tasks when reports change, and the dashboard's card says the other way is
// off until a save makes them. An event is only a hint: the task is read
// from Teamwork, by the id it was filed with, before a report changes.

/** A Teamwork Developer Portal app of your own. */
export interface TeamworkSettings extends ReviewableSettings {
  clientId: string;
  clientSecret: string;
  /** Seals stored tokens and makes webhook tokens: INTEGRATIONS_ENCRYPTION_KEY. */
  encryptionKey: string;
  /** Teamwork itself unless set, e.g. to the local fake, which serves the
   *  sign-in, the token endpoint and the API (as the installation's site) from one address. */
  url?: string;
}

type ConnectionIdentity = Pick<ConnectionRecord, "teamId" | "provider" | "externalId">;
type TokenStore = Pick<IntegrationStore, "setConnectionStatus">;

/** Where Teamwork sends the browser back after someone approves the app:
 *  the app's redirect URL has to be this. */
export function teamworkRedirectUri(publicUrl: string): string {
  return `${publicUrl}/api/integrations/teamwork/callback`;
}

export function teamworkAppFor(settings: TeamworkSettings, publicUrl: string): TeamworkApp {
  return teamworkApp({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: teamworkRedirectUri(publicUrl),
    ...(settings.url && { baseUrl: settings.url }),
  });
}

/** A token that works, and the site it is for. */
export interface TeamworkGrant {
  token: string;
  apiBase: string;
}

/** Seals a token with its site, for one connection: it won't open on any other. */
export function sealTeamworkGrant(
  encryptionKey: string,
  conn: ConnectionIdentity,
  grant: TeamworkGrant,
): Promise<SealedCredentials> {
  return sealCredentials(JSON.stringify({ accessToken: grant.token, apiBase: grant.apiBase }), {
    key: encryptionKey,
    context: connectionContext(conn),
  });
}

/**
 * A connection's token and site. Throws `UnreadableCredentialsError` when it
 * has none this key opens, and a 401 `TeamworkApiError`, as for a token
 * Teamwork refused, for a site this server won't send a token to (connected
 * through another TEAMWORK_URL): only connecting again gets one it will
 * use. Given `store`, it marks the connection before throwing that.
 */
export async function teamworkGrant(
  settings: TeamworkSettings,
  conn: ConnectionRecord,
  store?: Pick<IntegrationStore, "setConnectionStatus">,
): Promise<TeamworkGrant> {
  if (!conn.credentials) throw new UnreadableCredentialsError("the connection has no token");
  const plain = await openCredentials(conn.credentials, {
    key: settings.encryptionKey,
    context: connectionContext(conn),
  });
  let stored: { accessToken?: unknown; apiBase?: unknown };
  try {
    stored = JSON.parse(plain) as typeof stored;
  } catch {
    throw new UnreadableCredentialsError("the stored credentials aren't a Teamwork grant");
  }
  if (typeof stored.accessToken !== "string" || typeof stored.apiBase !== "string") {
    throw new UnreadableCredentialsError("the stored credentials aren't a Teamwork grant");
  }
  try {
    return { token: stored.accessToken, apiBase: teamworkApiBase(stored.apiBase, settings.url) };
  } catch {
    if (store) await markRejected(store, conn);
    throw new TeamworkApiError(401, { MESSAGE: "the connection's Teamwork site isn't one this server uses" });
  }
}

export function teamworkCatalogFor(grant: TeamworkGrant): TeamworkCatalog {
  return teamwork({ token: grant.token, apiBase: grant.apiBase });
}

export function teamworkIdentityFor(grant: TeamworkGrant): Promise<TeamworkIdentity> {
  return teamworkIdentity({ token: grant.token, apiBase: grant.apiBase });
}

/** Whether this is one of Teamwork's ids, a positive whole number: an id
 *  goes into an API path, so nothing else is let near one. */
export function isTeamworkId(id: string): boolean {
  return /^[1-9][0-9]{0,15}$/.test(id);
}

/** A connection's external id: the user, on their site. */
export function teamworkExternalId(installationId: string, userId: string): string {
  return `${installationId}:${userId}`;
}

/** The token the webhooks at one address are signed with: made from the
 *  address's parts and the deployment's key, never stored. */
export function teamworkWebhookToken(
  settings: Pick<TeamworkSettings, "encryptionKey">,
  connectionId: string,
  projectId: string,
  key: string,
): string {
  return createHmac("sha256", settings.encryptionKey)
    .update(`teamwork-webhook\n${connectionId}\n${projectId}\n${key}`)
    .digest("hex");
}

/** Where one destination's webhooks send events. */
export function teamworkWebhookUrl(publicUrl: string, connectionId: string, projectId: string, key: string): string {
  return `${publicUrl}/webhooks/teamwork/${encodeURIComponent(connectionId)}/${encodeURIComponent(projectId)}/${encodeURIComponent(key)}`;
}

/** A stored destination as the options `teamworkTasks()` takes. */
export function tasksOptions(config: TeamworkDestinationConfig, grant: TeamworkGrant): TeamworkTasksOptions {
  return {
    token: grant.token,
    apiBase: grant.apiBase,
    tasklistId: config.tasklist.id,
    ...(config.featureTasklist && { featureTasklistId: config.featureTasklist.id }),
  };
}

/** Marks a connection whose token Teamwork refused (a 401), unless it has
 *  been given a new token since. Never throws. */
export async function markRejected(
  store: Pick<IntegrationStore, "setConnectionStatus">,
  conn: ConnectionRecord,
): Promise<void> {
  try {
    await store.setConnectionStatus(conn.id, "needs_reauth", { credentials: conn.credentials });
  } catch (err) {
    console.error(`[integrations] could not mark connection ${conn.id} as needing a new token:`, err);
  }
}

/** As other tools', with the grant it used: adding the webhooks needs it next. */
export type PreparedTeamworkDestination =
  | { ok: true; config: TeamworkDestinationConfig; grant: TeamworkGrant }
  | Extract<PreparedDestination<TeamworkDestinationConfig>, { ok: false }>;

/** The Teamwork user a connection is for: the part of its external id after the site's. */
function connectionUserId(conn: Pick<ConnectionRecord, "externalId">): string {
  return conn.externalId.slice(conn.externalId.indexOf(":") + 1);
}

/**
 * What the dashboard picked, by id, as a destination to save: the token
 * checked to still be the connection's Teamwork user (its site is sealed
 * with it), the project to be one the connection reaches, and the task
 * lists the project's. `rejected`: Teamwork no longer takes the token (the
 * connection is now marked). `unreadable`: the stored token can't be
 * opened. The config has no webhook yet: `syncWebhook` adds it.
 */
export async function prepareTeamworkDestination(
  settings: TeamworkSettings,
  store: TokenStore,
  conn: ConnectionRecord,
  input: DestinationInputs["teamwork"],
): Promise<PreparedTeamworkDestination> {
  let grant: TeamworkGrant;
  try {
    grant = await teamworkGrant(settings, conn);
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) return unreadableDestination(conn, err);
    if (err instanceof TeamworkApiError && err.status === 401) {
      await markRejected(store, conn);
      return { ok: false, rejected: true, status: 502, error: err.message };
    }
    throw err;
  }
  const invalid = (error: string) => ({ ok: false as const, rejected: false, status: 422 as const, error });
  try {
    // The token now speaks for someone else: its projects aren't this connection's.
    const who = await teamworkIdentityFor(grant);
    if (who.userId !== connectionUserId(conn)) {
      return invalid(`This connection is for another Teamwork user than ${who.name}. Connect Teamwork again.`);
    }
    const catalog = teamworkCatalogFor(grant);
    const project = (await catalog.projects()).find((p) => p.id === input.projectId);
    if (!project) return invalid("Tellfix can't reach that Teamwork project any more. Pick another.");
    const lists = await catalog.tasklists(project.id);
    const tasklist = lists.find((l) => l.id === input.tasklistId);
    const featureTasklist = input.featureTasklistId ? lists.find((l) => l.id === input.featureTasklistId) : undefined;
    if (!tasklist || (input.featureTasklistId && !featureTasklist)) {
      return invalid(`A task list you picked isn't in ${project.name} any more. Pick it again.`);
    }
    return {
      ok: true,
      grant,
      config: {
        project,
        tasklist,
        ...(featureTasklist && { featureTasklist }),
        ...(input.syncStatus !== undefined && { syncStatus: input.syncStatus }),
      },
    };
  } catch (err) {
    if (!(err instanceof TeamworkApiError)) throw err;
    if (err.status === 401) await markRejected(store, conn);
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
}

type TeamworkDestination = Extract<DestinationRecord, { provider: "teamwork" }>;

/**
 * The webhooks a destination about to be saved needs, given what it
 * replaces (`previous`, the project's Teamwork destination and its
 * connection, if any): with sync on, the previous ones when they are the
 * same connection's, on the same Teamwork project, and Teamwork still has
 * them (one it turned off is resumed); else new ones at a new address, one
 * per event. With sync off, none. Returns the config to save and the
 * webhooks to remove once it is saved (the previous ones, when they aren't
 * kept). New webhooks are all made or none are: when Teamwork won't make
 * one (a plan without webhooks, an address it can't reach), it is logged,
 * the ones just made are removed, and the destination saves without
 * webhooks, which its card warns about; saving again tries again.
 */
export async function syncWebhook(
  settings: TeamworkSettings,
  publicUrl: string,
  target: { projectId: string; conn: ConnectionRecord; config: TeamworkDestinationConfig; grant: TeamworkGrant },
  previous: { destination: TeamworkDestination; connection: ConnectionRecord } | null,
): Promise<{ config: TeamworkDestinationConfig; obsolete: { conn: ConnectionRecord; webhookIds: string[] } | null }> {
  const { projectId, conn, grant } = target;
  const config: TeamworkDestinationConfig = { ...target.config };
  delete config.webhook;
  const before = previous?.destination.config.webhook;
  const syncing = config.syncStatus !== false;
  const catalog = teamworkCatalogFor(grant);
  const keep =
    syncing &&
    before?.keyHash &&
    previous?.connection.id === conn.id &&
    previous.destination.config.project.id === config.project.id &&
    before.ids.length === TEAMWORK_WEBHOOK_EVENTS.length;
  if (keep && (await stillDelivers(catalog, before))) return { config: { ...config, webhook: before }, obsolete: null };
  if (syncing) {
    const key = newWebhookKey();
    const url = teamworkWebhookUrl(publicUrl, conn.id, projectId, key);
    const token = teamworkWebhookToken(settings, conn.id, projectId, key);
    const ids: string[] = [];
    try {
      for (const event of TEAMWORK_WEBHOOK_EVENTS)
        ids.push((await catalog.addWebhook(config.project.id, event, url, token)).id);
      config.webhook = { ids, keyHash: webhookKeyHash(key) };
    } catch (err) {
      // Not one event syncing and the other silently not: none, and the card says so.
      console.error(
        `[integrations] Teamwork would not add the webhooks for project ${config.project.id}:`,
        errorText(err),
      );
      for (const id of ids) {
        await catalog.deleteWebhook(id).catch((e: unknown) => {
          console.error(`[integrations] could not remove Teamwork webhook ${id}:`, errorText(e));
        });
      }
    }
  }
  const obsolete =
    before && previous && before.ids.length > 0 ? { conn: previous.connection, webhookIds: before.ids } : null;
  return { config, obsolete };
}

/** Whether Teamwork still has every webhook, resuming one it turned off
 *  (after dropping events it couldn't deliver). A lookup that fails counts
 *  as yes: they are kept, as they would have been. */
async function stillDelivers(catalog: TeamworkCatalog, webhook: TeamworkWebhookRef): Promise<boolean> {
  for (const id of webhook.ids) {
    try {
      const found = await catalog.webhook(id);
      if (!found) return false;
      if (!found.active) {
        try {
          await catalog.resumeWebhook(id);
        } catch (err) {
          console.error(`[integrations] Teamwork would not resume webhook ${id}:`, errorText(err));
          return false;
        }
      }
    } catch (err) {
      console.error(`[integrations] could not look up Teamwork webhook ${id}:`, errorText(err));
    }
  }
  return true;
}

/** Removes webhooks in Teamwork. Never throws: one that can't be removed (a
 *  revoked token) is logged; its events then go to a key no destination
 *  keeps, are refused, and Teamwork turns it off. */
export async function removeWebhooks(
  settings: TeamworkSettings,
  conn: ConnectionRecord,
  webhookIds: readonly string[],
): Promise<void> {
  if (webhookIds.length === 0) return;
  try {
    const catalog = teamworkCatalogFor(await teamworkGrant(settings, conn));
    for (const id of webhookIds) {
      await catalog.deleteWebhook(id).catch((err: unknown) => {
        console.error(`[integrations] could not remove Teamwork webhook ${id}:`, errorText(err));
      });
    }
  } catch (err) {
    console.error(`[integrations] could not remove Teamwork webhooks ${webhookIds.join(", ")}:`, errorText(err));
  }
}

/**
 * A project's Teamwork webhooks, read before its destination (or the
 * project) is deleted, as the row that names them goes too. With
 * `connectionId`, only the destination of that connection's. Returns what
 * removes them afterwards, which never throws; a no-op when there are none.
 */
export async function projectWebhookRemover(
  store: Store,
  settings: TeamworkSettings | null | undefined,
  projectId: string,
  connectionId?: string,
): Promise<() => Promise<void>> {
  const integrations = store.integrations;
  if (!settings || !integrations) return async () => {};
  const target = (await integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === "teamwork" && (connectionId === undefined || t.connection.id === connectionId),
  );
  const config = target?.destination.provider === "teamwork" ? target.destination.config : undefined;
  if (!target || !config?.webhook) return async () => {};
  const ids = config.webhook.ids;
  return () => removeWebhooks(settings, target.connection, ids);
}

/**
 * After a connection is connected again: each of its destinations that syncs
 * gets its webhooks checked, and made again when Teamwork no longer has one
 * or won't resume one it turned off (an app removed and approved again can
 * take its webhooks with it, and dropped events turn them off). Webhooks
 * Teamwork still delivers to are kept, and ones it won't make leave the
 * destination as it was, for a save to try again. Never throws.
 */
export async function resyncConnectionWebhooks(
  settings: TeamworkSettings,
  store: TokenStore & Pick<IntegrationStore, "listDestinationsByConnection" | "saveDestination">,
  publicUrl: string,
  conn: ConnectionRecord,
): Promise<void> {
  try {
    const syncing = (await store.listDestinationsByConnection(conn.id)).filter(
      (d): d is TeamworkDestination => d.provider === "teamwork" && d.config.syncStatus !== false,
    );
    if (syncing.length === 0) return;
    const grant = await teamworkGrant(settings, conn);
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
        const kept = new Set(destination.config.webhook?.ids);
        const made = config.webhook.ids.filter((id) => !kept.has(id));
        // Saved by someone else while Teamwork was asked (the card, just
        // after the reconnect): theirs stands, and these webhooks go.
        const now = (await store.listDestinationsByConnection(conn.id)).find((d) => d.id === destination.id);
        if (
          !now ||
          JSON.stringify(now.config) !== JSON.stringify(destination.config) ||
          now.enabled !== destination.enabled
        ) {
          await removeWebhooks(settings, conn, made);
          continue;
        }
        try {
          await store.saveDestination({
            projectId: destination.projectId,
            connectionId: conn.id,
            provider: "teamwork",
            config,
            enabled: destination.enabled,
          });
        } catch (err) {
          // Webhooks just made, that nothing stored names, would never be removed.
          await removeWebhooks(settings, conn, made);
          throw err;
        }
        if (obsolete) await removeWebhooks(settings, obsolete.conn, obsolete.webhookIds);
      } catch (err) {
        console.error(
          `[integrations] could not check the Teamwork webhooks of destination ${destination.id}:`,
          errorText(err),
        );
      }
    }
  } catch (err) {
    console.error(`[integrations] could not check Teamwork connection ${conn.id}'s webhooks:`, errorText(err));
  }
}

/** Removes the webhooks of every destination a connection serves, in every
 *  project of its Team, before it is disconnected. Never throws: one that
 *  won't go is logged and the rest still go. */
export async function removeConnectionWebhooks(
  settings: TeamworkSettings,
  store: Pick<IntegrationStore, "listDestinationsByConnection">,
  conn: ConnectionRecord,
): Promise<void> {
  try {
    const ids = (await store.listDestinationsByConnection(conn.id)).flatMap((d) =>
      d.provider === "teamwork" && d.config.webhook ? d.config.webhook.ids : [],
    );
    // Each on its own (removeWebhooks): one that won't go doesn't stop the rest.
    await removeWebhooks(settings, conn, ids);
  } catch (err) {
    console.error(`[integrations] could not remove Teamwork connection ${conn.id}'s webhooks:`, errorText(err));
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
