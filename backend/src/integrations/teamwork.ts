import { randomBytes } from "node:crypto";

import {
  OAuth2Error,
  TEAMWORK_WEBHOOK_EVENTS,
  TeamworkApiError,
  teamwork,
  teamworkApiBase,
  teamworkApp,
  type TeamworkApp,
  type TeamworkCatalog,
  type TeamworkTasksOptions,
} from "@tellfix/integrations";
import type { DestinationInputs, TeamworkDestinationConfig, TeamworkWebhookRef } from "@tellfix/shared";

import { asSealedCredentials, connectionContext, openCredentials, sealCredentials, UnreadableCredentialsError, type SealedCredentials } from "../store/credentials.ts";
import type { ConnectionRecord, DestinationRecord, IntegrationStore, Store } from "../store/types.ts";
import { newWebhookKey, staleWebhookKey } from "./asana.ts";
import { reportUnreadableToken, unreadableToken } from "./tokens.ts";

export { newWebhookKey, staleWebhookKey };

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
// a token Tellfix makes for them (`X-Projects-Signature`, HMAC-SHA256 of the
// body), kept sealed in the destination's config. Webhooks need a paid
// Teamwork plan: when Teamwork won't make them, the destination is saved
// with sync off and the reason, which the dashboard shows. An event is only a
// hint: the task is read from Teamwork before a report changes.

/** A Teamwork Developer Portal app of your own. */
export interface TeamworkSettings {
  clientId: string;
  clientSecret: string;
  /** Seals stored tokens and webhook tokens: INTEGRATIONS_ENCRYPTION_KEY. */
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
export function sealTeamworkGrant(encryptionKey: string, conn: ConnectionIdentity, grant: TeamworkGrant): Promise<SealedCredentials> {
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
  const plain = await openCredentials(conn.credentials, { key: settings.encryptionKey, context: connectionContext(conn) });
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

/** Whether this is one of Teamwork's ids, a positive whole number: an id
 *  goes into an API path, so nothing else is let near one. */
export function isTeamworkId(id: string): boolean {
  return /^[1-9][0-9]{0,15}$/.test(id);
}

/** A connection's external id: the user, on their site. */
export function teamworkExternalId(installationId: string, userId: string): string {
  return `${installationId}:${userId}`;
}

/** Ties a sealed webhook token to its connection and project: it won't open for any other. */
function webhookContext(conn: ConnectionIdentity, projectId: string): string {
  return `webhook:${connectionContext(conn)}:${projectId}`;
}

/** A destination webhook's signing token. Throws `UnreadableCredentialsError`
 *  when there is none, or none this key opens. */
export function openWebhookToken(settings: TeamworkSettings, conn: ConnectionRecord, projectId: string, webhook: TeamworkWebhookRef): Promise<string> {
  if (!webhook.token) throw new UnreadableCredentialsError("the webhook has no token");
  let sealed;
  try {
    sealed = asSealedCredentials(webhook.token);
  } catch (err) {
    throw new UnreadableCredentialsError("the webhook's token isn't sealed", { cause: err });
  }
  return openCredentials(sealed, { key: settings.encryptionKey, context: webhookContext(conn, projectId) });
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
export async function markRejected(store: Pick<IntegrationStore, "setConnectionStatus">, conn: ConnectionRecord): Promise<void> {
  try {
    await store.setConnectionStatus(conn.id, "needs_reauth", { credentials: conn.credentials });
  } catch (err) {
    console.error(`[integrations] could not mark connection ${conn.id} as needing a new token:`, err);
  }
}

export type PreparedTeamworkDestination =
  | { ok: true; config: TeamworkDestinationConfig; grant: TeamworkGrant }
  | { ok: false; rejected: false; unreadable: true; status: 409; error: string }
  | { ok: false; rejected: boolean; unreadable?: false; status: 409 | 422 | 502; error: string };

/**
 * What the dashboard picked, by id, as a destination to save: the project
 * checked to be one the connection reaches, and the task lists the
 * project's. `rejected`: Teamwork no longer takes the token (the connection
 * is now marked). `unreadable`: the stored token can't be opened. The
 * config has no webhook yet: `syncWebhook` adds it.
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
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(conn, err);
      return { ok: false, rejected: false, unreadable: true, status: 409, error: unreadableToken(conn.provider) };
    }
    if (err instanceof TeamworkApiError && err.status === 401) {
      await markRejected(store, conn);
      return { ok: false, rejected: true, status: 502, error: err.message };
    }
    throw err;
  }
  const invalid = (error: string) => ({ ok: false as const, rejected: false, status: 422 as const, error });
  try {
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

/** What the dashboard says when Teamwork won't make the webhooks. */
export function syncRefusedReason(err: unknown): string {
  const why = err instanceof Error ? err.message : String(err);
  // Teamwork was busy or down, or the token went: not a plan that lacks webhooks.
  const passing = err instanceof TeamworkApiError && (err.status === 401 || err.status === 429 || err.status >= 500);
  const hint = passing ? "" : " Teamwork webhooks need a paid plan, turned on for the site by an administrator.";
  return `Teamwork wouldn't add the webhooks status sync needs (${why}).${hint} Turn sync on and save again to retry.`;
}

/**
 * The webhooks a destination about to be saved needs, given what it
 * replaces (`previous`, the project's Teamwork destination and its
 * connection, if any): with sync on, the previous ones when they are the
 * same connection's, on the same Teamwork project, and Teamwork still has
 * them (one it turned off is resumed); else new ones at a new address, one
 * per event, with a new signing token. With sync off, none. When Teamwork
 * won't make them (a plan without webhooks, an address it can't reach), the
 * destination is saved with sync off and why (`syncRefused`), and any made
 * are removed. Returns the config to save and the webhooks to remove once it
 * is saved (the previous ones, when they aren't kept).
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
  delete config.syncRefused;
  const before = previous?.destination.config.webhook;
  const syncing = config.syncStatus !== false;
  const catalog = teamworkCatalogFor(grant);
  const keep =
    syncing &&
    before?.key &&
    before.token &&
    previous?.connection.id === conn.id &&
    previous.destination.config.project.id === config.project.id &&
    before.ids.length === TEAMWORK_WEBHOOK_EVENTS.length;
  if (keep && (await stillDelivers(catalog, before))) return { config: { ...config, webhook: before }, obsolete: null };
  if (syncing) {
    const key = newWebhookKey();
    const url = teamworkWebhookUrl(publicUrl, conn.id, projectId, key);
    const token = randomBytes(32).toString("hex");
    const ids: string[] = [];
    try {
      for (const event of TEAMWORK_WEBHOOK_EVENTS) ids.push((await catalog.addWebhook(config.project.id, event, url, token)).id);
      const sealed = await sealCredentials(token, { key: settings.encryptionKey, context: webhookContext(conn, projectId) });
      config.webhook = { ids, key, token: sealed };
    } catch (err) {
      console.error(`[integrations] Teamwork would not add the webhooks for project ${config.project.id}:`, errorText(err));
      for (const id of ids) await catalog.deleteWebhook(id).catch(() => false);
      config.syncStatus = false;
      config.syncRefused = syncRefusedReason(err);
    }
  }
  const obsolete = before && previous && before.ids.length > 0 ? { conn: previous.connection, webhookIds: before.ids } : null;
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
export async function removeWebhooks(settings: TeamworkSettings, conn: ConnectionRecord, webhookIds: readonly string[]): Promise<void> {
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
 * project) is deleted, as the row that names them goes too. Returns what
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

/** Removes the webhooks of every destination a connection serves, before
 *  it is disconnected. Never throws. */
export async function removeConnectionWebhooks(settings: TeamworkSettings, store: Store, conn: ConnectionRecord): Promise<void> {
  const integrations = store.integrations;
  if (!integrations) return;
  try {
    const ids: string[] = [];
    for (const project of await store.projects.listForTeams([conn.teamId])) {
      for (const dest of await integrations.listDestinations(project.id)) {
        if (dest.provider === "teamwork" && dest.connectionId === conn.id && dest.config.webhook) ids.push(...dest.config.webhook.ids);
      }
    }
    await removeWebhooks(settings, conn, ids);
  } catch (err) {
    console.error(`[integrations] could not remove Teamwork connection ${conn.id}'s webhooks:`, errorText(err));
  }
}

/** Why a sign-in went wrong, for the log: the tool's message only. */
export function signInError(err: unknown): unknown {
  return err instanceof OAuth2Error || err instanceof TeamworkApiError || err instanceof Error ? err.message : err;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
