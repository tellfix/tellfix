import {
  CLICKUP_API_URL,
  CLICKUP_APP_URL,
  CLICKUP_AUTHORIZE_URL,
  CLICKUP_WEBHOOK_EVENTS,
  clickup,
  clickupApp,
  ClickupApiError,
  isClickupDoneStatus,
  type ClickupApp,
  type ClickupCatalog,
  type ClickupTasksOptions,
} from "@tellfix/integrations";
import type { ClickupDestinationConfig, ClickupWebhookRef, DestinationInputs } from "@tellfix/shared";

import {
  asSealedCredentials,
  connectionContext,
  openCredentials,
  sealCredentials,
  UnreadableCredentialsError,
} from "../store/credentials.ts";
import type { ConnectionRecord, DestinationRecord, Store } from "../store/types.ts";
import { openToken, reportUnreadableToken, unreadableToken } from "./tokens.ts";

// The backend's side of ClickUp: our OAuth app's settings, a connection's
// token (sealed at rest, like Slack's), and a stored destination turned into
// what @tellfix/integrations sends. A connection is one ClickUp user per
// Team, made by approving the app with OAuth; its external id is the user's
// id, and it reaches the Workspaces they picked when they approved it.
//
// Status comes back through one ClickUp webhook per destination, made in
// the destination's Workspace for its list when the destination is saved
// with sync on, and removed when the destination changes list, turns sync
// off, is removed, or its connection is. ClickUp makes each webhook's
// signing secret; it is kept sealed in the destination's config, beside the
// webhook's id, and is never sent to the dashboard. Events go to
// /webhooks/clickup/<connection id>/<project id>, so the route can find the
// secret before it reads anything else.

/** A ClickUp OAuth app of your own. */
export interface ClickupSettings {
  clientId: string;
  clientSecret: string;
  /** Seals stored tokens and webhook secrets: INTEGRATIONS_ENCRYPTION_KEY. */
  encryptionKey: string;
  /** ClickUp itself unless set, e.g. to the local fake, which serves the
   *  sign-in page, the API and the task pages from one address. */
  url?: string;
}

export function apiUrlOf(settings: ClickupSettings): string {
  return settings.url ?? CLICKUP_API_URL;
}

export function appUrlOf(settings: ClickupSettings): string {
  return settings.url ?? CLICKUP_APP_URL;
}

/** Where ClickUp sends the browser back after someone approves the app: the
 *  OAuth app's redirect URL has to be this. */
export function clickupRedirectUri(publicUrl: string): string {
  return `${publicUrl}/api/integrations/clickup/callback`;
}

export function clickupAppFor(settings: ClickupSettings, publicUrl: string): ClickupApp {
  return clickupApp({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: clickupRedirectUri(publicUrl),
    authorizeUrl: settings.url ? `${settings.url}/api` : CLICKUP_AUTHORIZE_URL,
    apiUrl: apiUrlOf(settings),
  });
}

export function clickupCatalogFor(settings: ClickupSettings, token: string): ClickupCatalog {
  return clickup({ token, apiUrl: apiUrlOf(settings) });
}

/** Where one destination's webhook sends task events. */
export function clickupWebhookUrl(publicUrl: string, connectionId: string, projectId: string): string {
  return `${clickupWebhookPrefix(publicUrl, connectionId)}${encodeURIComponent(projectId)}`;
}

/** What every webhook a connection made starts with, to find them again. */
function clickupWebhookPrefix(publicUrl: string, connectionId: string): string {
  return `${publicUrl}/webhooks/clickup/${encodeURIComponent(connectionId)}/`;
}

/** Ties a sealed webhook secret to its connection and project: it won't open
 *  for any other. */
function secretContext(conn: Pick<ConnectionRecord, "teamId" | "provider" | "externalId">, projectId: string): string {
  return `webhook:${connectionContext(conn)}:${projectId}`;
}

/** Seals a webhook's signing secret for one connection's destination in one project. */
export function sealWebhookSecret(
  settings: ClickupSettings,
  conn: Pick<ConnectionRecord, "teamId" | "provider" | "externalId">,
  projectId: string,
  secret: string,
): Promise<string> {
  return sealCredentials(secret, { key: settings.encryptionKey, context: secretContext(conn, projectId) });
}

/** A destination webhook's signing secret. Throws `UnreadableCredentialsError`
 *  when there is none, or none this key opens. */
export function openWebhookSecret(
  settings: ClickupSettings,
  conn: ConnectionRecord,
  projectId: string,
  webhook: ClickupWebhookRef,
): Promise<string> {
  if (!webhook.secret) throw new UnreadableCredentialsError("the webhook has no secret");
  let sealed;
  try {
    sealed = asSealedCredentials(webhook.secret);
  } catch (err) {
    throw new UnreadableCredentialsError("the webhook's secret isn't sealed", { cause: err });
  }
  return openCredentials(sealed, { key: settings.encryptionKey, context: secretContext(conn, projectId) });
}

/** A stored destination as the options `clickupTasks()` takes. */
export function tasksOptions(
  settings: ClickupSettings,
  config: ClickupDestinationConfig,
  token: string,
): ClickupTasksOptions {
  return {
    token,
    listId: config.list.id,
    ...(config.status && { status: config.status }),
    tags: config.tags,
    apiUrl: apiUrlOf(settings),
    appUrl: appUrlOf(settings),
  };
}

export type PreparedClickupDestination =
  | { ok: true; config: ClickupDestinationConfig; token: string }
  | { ok: false; rejected: false; unreadable: true; status: 409; error: string }
  | { ok: false; rejected: boolean; unreadable?: false; status: 422 | 502; error: string };

/**
 * What the dashboard picked, by id, as a destination to save: the list
 * looked up in ClickUp for its name, folder and statuses, and checked to be
 * in the space, and the space in the Workspace. Both statuses have to be the
 * list's, and the done one of type closed or done; without one, the list's
 * first closed status is used. `rejected`: ClickUp no longer accepts the
 * token. `unreadable`: the stored token can't be opened. The config has no
 * webhook yet: `syncWebhook` adds it.
 */
export async function prepareClickupDestination(
  settings: ClickupSettings,
  conn: ConnectionRecord,
  input: DestinationInputs["clickup"],
): Promise<PreparedClickupDestination> {
  let token: string;
  try {
    token = await openToken(settings.encryptionKey, conn);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    reportUnreadableToken(conn, err);
    return { ok: false, rejected: false, unreadable: true, status: 409, error: unreadableToken(conn.provider) };
  }
  const catalog = clickupCatalogFor(settings, token);
  const invalid = (error: string) => ({ ok: false as const, rejected: false, status: 422 as const, error });
  try {
    const workspace = (await catalog.workspaces()).find((w) => w.id === input.workspaceId);
    if (!workspace) return invalid("Tellfix can't reach that Workspace any more. Connect ClickUp again and allow it.");
    const space = (await catalog.spaces(workspace.id)).find((s) => s.id === input.spaceId);
    if (!space) return invalid(`That space isn't in ${workspace.name} any more, or is archived. Pick another.`);
    let list;
    try {
      list = await catalog.list(input.listId);
    } catch (err) {
      if (err instanceof ClickupApiError && err.status === 404)
        return invalid("That list isn't in ClickUp any more. Pick another.");
      throw err;
    }
    if (list.space.id !== space.id) return invalid(`${list.name} isn't in the ${space.name} space. Pick another list.`);
    if (input.folderId && list.folder?.id !== input.folderId) {
      return invalid(`${list.name} has moved to another folder. Pick it again.`);
    }
    const status = input.status ? list.statuses.find((s) => s.name === input.status) : undefined;
    if (input.status && !status)
      return invalid(`${list.name} has no status called ${input.status} any more. Pick another.`);
    if (status && isClickupDoneStatus(status.type)) {
      return invalid(`New tasks can't start in ${status.name}, a closed status. Pick another.`);
    }
    const done = input.doneStatus
      ? list.statuses.find((s) => s.name === input.doneStatus)
      : (list.statuses.find((s) => s.type === "closed") ?? list.statuses.find((s) => s.type === "done"));
    if (!done) {
      return invalid(
        input.doneStatus
          ? `${list.name} has no status called ${input.doneStatus} any more. Pick another.`
          : `${list.name} has no closed status for resolved reports. Add one in ClickUp, or pick one.`,
      );
    }
    if (!isClickupDoneStatus(done.type))
      return invalid(`${done.name} isn't a closed or done status. Pick one that is.`);
    const tags = [...new Set(input.tags.map((t) => t.trim()).filter(Boolean))];
    return {
      ok: true,
      token,
      config: {
        workspace: { id: workspace.id, name: workspace.name },
        space: { id: space.id, name: space.name },
        ...(list.folder && { folder: list.folder }),
        list: { id: list.id, name: list.name },
        ...(status && { status: status.name }),
        doneStatus: done.name,
        tags,
        ...(input.syncStatus !== undefined && { syncStatus: input.syncStatus }),
      },
    };
  } catch (err) {
    if (!(err instanceof ClickupApiError)) throw err;
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
}

type ClickupDestination = Extract<DestinationRecord, { provider: "clickup" }>;

/**
 * The webhook a destination about to be saved needs, given what it replaces
 * (`previous`, the project's ClickUp destination and its connection, if
 * any): with sync on, the previous one when it is the same connection's
 * webhook for the same list, else a new one; with sync off, none. Returns
 * the config to save and the webhook to remove once it is saved (the
 * previous one, when it isn't kept). A webhook ClickUp won't make is logged
 * and left out, so the destination still saves; saving again tries again.
 */
export async function syncWebhook(
  settings: ClickupSettings,
  publicUrl: string,
  target: { projectId: string; conn: ConnectionRecord; config: ClickupDestinationConfig; token: string },
  previous: { destination: ClickupDestination; connection: ConnectionRecord } | null,
): Promise<{ config: ClickupDestinationConfig; obsolete: { conn: ConnectionRecord; webhookId: string } | null }> {
  const { projectId, conn, token } = target;
  const config: ClickupDestinationConfig = { ...target.config };
  const before = previous?.destination.config.webhook;
  const syncing = config.syncStatus !== false;
  const keep =
    syncing &&
    before &&
    previous.connection.id === conn.id &&
    previous.destination.config.list.id === config.list.id &&
    previous.destination.config.workspace.id === config.workspace.id;
  if (keep && (await stillDelivers(settings, token, config.workspace.id, before.id))) {
    return { config: { ...config, webhook: before }, obsolete: null };
  }
  if (syncing) {
    try {
      const made = await clickupCatalogFor(settings, token).addWebhook(config.workspace.id, {
        endpoint: clickupWebhookUrl(publicUrl, conn.id, projectId),
        listId: config.list.id,
        events: CLICKUP_WEBHOOK_EVENTS,
      });
      config.webhook = { id: made.id, secret: await sealWebhookSecret(settings, conn, projectId, made.secret) };
    } catch (err) {
      if (!(err instanceof ClickupApiError)) throw err;
      console.error(`[integrations] ClickUp would not add the webhook for list ${config.list.id}:`, err.message);
    }
  }
  return { config, obsolete: before && previous ? { conn: previous.connection, webhookId: before.id } : null };
}

/** Whether ClickUp still has the webhook and still sends to it. Saving
 *  again is how a missing or suspended one is made again. A lookup that
 *  fails counts as yes: the webhook is kept, as it would have been. */
async function stillDelivers(
  settings: ClickupSettings,
  token: string,
  workspaceId: string,
  webhookId: string,
): Promise<boolean> {
  try {
    const hook = (await clickupCatalogFor(settings, token).webhooks(workspaceId)).find((w) => w.id === webhookId);
    return hook?.active === true;
  } catch (err) {
    if (!(err instanceof ClickupApiError)) throw err;
    console.error(`[integrations] could not look up ClickUp webhook ${webhookId}:`, err.message);
    return true;
  }
}

/** Removes one webhook in ClickUp. Never throws: a webhook that can't be
 *  removed (a revoked token) is logged; its events find no destination. */
export async function removeWebhook(
  settings: ClickupSettings,
  conn: ConnectionRecord,
  webhookId: string,
): Promise<void> {
  try {
    const token = await openToken(settings.encryptionKey, conn);
    await clickupCatalogFor(settings, token).deleteWebhook(webhookId);
  } catch (err) {
    console.error(
      `[integrations] could not remove ClickUp webhook ${webhookId}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/**
 * A project's ClickUp webhook, read before its destination (or the project)
 * is deleted, as the row that names it goes too. With `connectionId`, only
 * the destination of that connection's: one of another connection's stays.
 * Returns what removes it afterwards, which never throws; a no-op when
 * there is none.
 */
export async function projectWebhookRemover(
  store: Store,
  settings: ClickupSettings | null | undefined,
  projectId: string,
  connectionId?: string,
): Promise<() => Promise<void>> {
  if (!settings || !store.integrations) return async () => {};
  const target = (await store.integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === "clickup" && (connectionId === undefined || t.connection.id === connectionId),
  );
  const webhook = target?.destination.provider === "clickup" ? target.destination.config.webhook : undefined;
  if (!target || !webhook) return async () => {};
  return () => removeWebhook(settings, target.connection, webhook.id);
}

/** Removes every webhook a connection made, in every Workspace its token
 *  reaches, before it is disconnected. Never throws. */
export async function removeConnectionWebhooks(
  settings: ClickupSettings,
  publicUrl: string,
  conn: ConnectionRecord,
): Promise<void> {
  try {
    const catalog = clickupCatalogFor(settings, await openToken(settings.encryptionKey, conn));
    const prefix = clickupWebhookPrefix(publicUrl, conn.id);
    for (const workspace of await catalog.workspaces()) {
      for (const hook of await catalog.webhooks(workspace.id)) {
        if (hook.endpoint.startsWith(prefix)) await catalog.deleteWebhook(hook.id);
      }
    }
  } catch (err) {
    console.error(
      `[integrations] could not remove ClickUp connection ${conn.id}'s webhooks:`,
      err instanceof Error ? err.message : err,
    );
  }
}
