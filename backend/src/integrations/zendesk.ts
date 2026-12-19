import {
  ZendeskApiError,
  pkceChallenge,
  zendesk,
  zendeskApp,
  zendeskBaseUrl,
  type ZendeskApp,
  type ZendeskCatalog,
  type ZendeskTicketsOptions,
} from "@tellfix/integrations";
import type { DestinationInputs, ZendeskDestinationConfig, ZendeskWebhookRef } from "@tellfix/shared";

import { sign } from "../lib/signed.ts";
import {
  asSealedCredentials,
  connectionContext,
  openCredentials,
  sealCredentials,
  UnreadableCredentialsError,
} from "../store/credentials.ts";
import type { ConnectionRecord, DestinationRecord, Store } from "../store/types.ts";
import { openToken, reportUnreadableToken, unreadableToken } from "./tokens.ts";

// The backend's side of Zendesk: our global OAuth client's settings, a
// connection's token (sealed at rest, like ClickUp's: Zendesk's don't
// expire), and a stored destination turned into what @tellfix/integrations
// sends. A connection is one Zendesk account per Team, signed in to by one
// of its agents or admins; its external id is the account's subdomain, which
// is also where its API lives.
//
// Status comes back through one Zendesk webhook per destination and the
// trigger that calls it, both made in the account when the destination is
// saved with sync on (which takes a Zendesk admin), and removed when sync is
// turned off, the destination is removed or moves, its project is deleted,
// or Zendesk is disconnected. The trigger fires on any status change of a
// ticket tagged `tellfix` and sends only the ticket's id. Zendesk makes the
// webhook's signing secret; it is kept sealed in the destination's config
// beside the webhook's and trigger's ids, and never sent to the dashboard.
// Events go to /webhooks/zendesk/<connection id>/<project id>, so the route
// can find the secret before it reads anything else.

/** A Zendesk global OAuth client of your own. */
export interface ZendeskSettings {
  clientId: string;
  clientSecret: string;
  /** Seals stored tokens and webhook secrets: INTEGRATIONS_ENCRYPTION_KEY. */
  encryptionKey: string;
  /** Every account's own address unless set, e.g. to the local fake, which
   *  answers for every subdomain from one address. */
  url?: string;
}

/** An account's address: its sign-in, its API and its ticket pages. */
export function baseUrlOf(settings: ZendeskSettings, subdomain: string): string {
  return zendeskBaseUrl(subdomain, settings.url);
}

/** Where Zendesk sends the browser back after someone approves the client:
 *  one of the OAuth client's redirect URLs has to be this. */
export function zendeskRedirectUri(publicUrl: string): string {
  return `${publicUrl}/api/integrations/zendesk/callback`;
}

export function zendeskAppFor(settings: ZendeskSettings, publicUrl: string): ZendeskApp {
  return zendeskApp({ clientId: settings.clientId, clientSecret: settings.clientSecret, redirectUri: zendeskRedirectUri(publicUrl) });
}

export function zendeskCatalogFor(settings: ZendeskSettings, subdomain: string, token: string): ZendeskCatalog {
  return zendesk({ token, baseUrl: baseUrlOf(settings, subdomain) });
}

/** The PKCE pair for one sign-in, worked out from its signed state with a
 *  secret of ours (as Trello's is), so nothing is kept between the redirect
 *  out and the one back. */
export async function zendeskPkce(secret: string, state: string): Promise<{ verifier: string; challenge: string }> {
  const signed = sign(`zendesk-pkce:${state}`, secret);
  const verifier = signed.slice(signed.lastIndexOf(".") + 1);
  return { verifier, challenge: await pkceChallenge(verifier) };
}

/** Where one destination's webhook sends ticket events. */
export function zendeskWebhookUrl(publicUrl: string, connectionId: string, projectId: string): string {
  return `${publicUrl}/webhooks/zendesk/${encodeURIComponent(connectionId)}/${encodeURIComponent(projectId)}`;
}

/** Ties a sealed webhook secret to its connection and project: it won't open
 *  for any other. */
function secretContext(conn: Pick<ConnectionRecord, "teamId" | "provider" | "externalId">, projectId: string): string {
  return `webhook:${connectionContext(conn)}:${projectId}`;
}

export function sealWebhookSecret(
  settings: ZendeskSettings,
  conn: Pick<ConnectionRecord, "teamId" | "provider" | "externalId">,
  projectId: string,
  secret: string,
): Promise<string> {
  return sealCredentials(secret, { key: settings.encryptionKey, context: secretContext(conn, projectId) });
}

/** A destination webhook's signing secret. Throws `UnreadableCredentialsError`
 *  when there is none, or none this key opens. */
export function openWebhookSecret(
  settings: ZendeskSettings,
  conn: ConnectionRecord,
  projectId: string,
  webhook: ZendeskWebhookRef,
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

/** A stored destination as the options `zendeskTickets()` takes. */
export function ticketsOptions(settings: ZendeskSettings, config: ZendeskDestinationConfig, token: string): ZendeskTicketsOptions {
  return {
    token,
    baseUrl: baseUrlOf(settings, config.subdomain),
    ...(config.group && { groupId: config.group.id }),
    tags: config.tags,
  };
}

export type PreparedZendeskDestination =
  | { ok: true; config: ZendeskDestinationConfig; token: string }
  | { ok: false; rejected: false; unreadable: true; status: 409; error: string }
  | { ok: false; rejected: boolean; unreadable?: false; status: 422 | 502; error: string };

/**
 * What the dashboard picked, by id, as a destination to save: the group
 * looked up in Zendesk for its name, and the tags tidied. `rejected`: Zendesk
 * no longer accepts the token. `unreadable`: the stored token can't be
 * opened. The config has no webhook yet: `syncZendeskWebhook` adds it.
 */
export async function prepareZendeskDestination(
  settings: ZendeskSettings,
  conn: ConnectionRecord,
  input: DestinationInputs["zendesk"],
): Promise<PreparedZendeskDestination> {
  let token: string;
  try {
    token = await openToken(settings.encryptionKey, conn);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    reportUnreadableToken(conn, err);
    return { ok: false, rejected: false, unreadable: true, status: 409, error: unreadableToken(conn.provider) };
  }
  const catalog = zendeskCatalogFor(settings, conn.externalId, token);
  try {
    const group = input.groupId ? (await catalog.groups()).find((g) => g.id === input.groupId) : undefined;
    if (input.groupId && !group) {
      return { ok: false, rejected: false, status: 422, error: "That group isn't one tickets can be assigned to any more. Pick another." };
    }
    const tags = [...new Set(input.tags.map((t) => t.trim().toLowerCase()).filter(Boolean))];
    return {
      ok: true,
      token,
      config: {
        subdomain: conn.externalId,
        ...(group && { group }),
        tags,
        ...(input.syncStatus !== undefined && { syncStatus: input.syncStatus }),
      },
    };
  } catch (err) {
    if (!(err instanceof ZendeskApiError)) throw err;
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
}

type ZendeskDestination = Extract<DestinationRecord, { provider: "zendesk" }>;

/**
 * The webhook a destination about to be saved needs, given what it replaces
 * (`previous`, the project's Zendesk destination and its connection, if
 * any): with sync on, the previous one when it is the same connection's and
 * Zendesk still has it active, else a new one with its trigger; with sync
 * off, none. Returns the config to save and the webhook to remove once it is
 * saved (the previous one, when it isn't kept). One Zendesk won't make (the
 * person who connected isn't an admin, say) is logged and left out, so the
 * destination still saves; saving again tries again.
 */
export async function syncZendeskWebhook(
  settings: ZendeskSettings,
  publicUrl: string,
  target: { projectId: string; conn: ConnectionRecord; config: ZendeskDestinationConfig; token: string },
  previous: { destination: ZendeskDestination; connection: ConnectionRecord } | null,
): Promise<{ config: ZendeskDestinationConfig; obsolete: { conn: ConnectionRecord; webhook: ZendeskWebhookRef } | null }> {
  const { projectId, conn, token } = target;
  const config: ZendeskDestinationConfig = { ...target.config };
  const before = previous?.destination.config.webhook;
  const syncing = config.syncStatus !== false;
  const catalog = zendeskCatalogFor(settings, conn.externalId, token);
  const kept = syncing && previous?.connection.id === conn.id ? before : undefined;
  if (kept?.triggerId && (await stillDelivers(catalog, kept.id, kept.triggerId))) return { config: { ...config, webhook: kept }, obsolete: null };
  if (syncing) {
    let made: { id: string; secret: string } | null = null;
    try {
      made = await catalog.addWebhook({ name: "Tellfix status sync", endpoint: zendeskWebhookUrl(publicUrl, conn.id, projectId) });
      const trigger = await catalog.addStatusTrigger({ title: "Tellfix: tell Tellfix when a report's ticket changes status", webhookId: made.id });
      config.webhook = { id: made.id, triggerId: trigger.id, secret: await sealWebhookSecret(settings, conn, projectId, made.secret) };
    } catch (err) {
      // Refused or unreachable alike: the destination saves without sync.
      console.error(`[integrations] Zendesk would not add the status webhook for ${conn.externalId}:`, err instanceof Error ? err.message : err);
      // A webhook no trigger calls is no use.
      if (made) await catalog.deleteWebhook(made.id).catch(() => false);
    }
  }
  return { config, obsolete: before && previous ? { conn: previous.connection, webhook: before } : null };
}

/** Whether Zendesk still has the webhook and its trigger, both active.
 *  Saving again is how a missing or deactivated one is made again. A lookup
 *  that fails counts as yes: they are kept, as they would have been. */
async function stillDelivers(catalog: ZendeskCatalog, webhookId: string, triggerId: string): Promise<boolean> {
  try {
    return (await catalog.webhookActive(webhookId)) && (await catalog.triggerActive(triggerId));
  } catch (err) {
    console.error(`[integrations] could not look up Zendesk webhook ${webhookId}:`, err instanceof Error ? err.message : err);
    return true;
  }
}

/** Removes a destination's trigger, then its webhook, in Zendesk. Never
 *  throws: one that can't be removed (a revoked token) is logged; its events
 *  find no destination. */
export async function removeZendeskWebhook(settings: ZendeskSettings, conn: ConnectionRecord, webhook: ZendeskWebhookRef): Promise<void> {
  try {
    const catalog = zendeskCatalogFor(settings, conn.externalId, await openToken(settings.encryptionKey, conn));
    if (webhook.triggerId) await catalog.deleteTrigger(webhook.triggerId);
    await catalog.deleteWebhook(webhook.id);
  } catch (err) {
    console.error(`[integrations] could not remove Zendesk webhook ${webhook.id}:`, err instanceof Error ? err.message : err);
  }
}

/**
 * A project's Zendesk webhook, read before its destination (or the project)
 * is deleted, as the row that names it goes too. With `connectionId`, only
 * the destination of that connection's. Returns what removes it afterwards,
 * which never throws; a no-op when there is none.
 */
export async function zendeskWebhookRemover(
  store: Store,
  settings: ZendeskSettings | null | undefined,
  projectId: string,
  connectionId?: string,
): Promise<() => Promise<void>> {
  if (!settings || !store.integrations) return async () => {};
  const target = (await store.integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === "zendesk" && (connectionId === undefined || t.connection.id === connectionId),
  );
  const webhook = target?.destination.provider === "zendesk" ? target.destination.config.webhook : undefined;
  if (!target || !webhook) return async () => {};
  return () => removeZendeskWebhook(settings, target.connection, webhook);
}

/** Removes the webhook of every destination a connection has, before it is
 *  disconnected. Never throws. */
export async function removeConnectionZendeskWebhooks(store: Store, settings: ZendeskSettings, conn: ConnectionRecord): Promise<void> {
  try {
    if (!store.integrations) return;
    for (const project of await store.projects.listForTeams([conn.teamId])) {
      const remove = await zendeskWebhookRemover(store, settings, project.id, conn.id);
      await remove();
    }
  } catch (err) {
    console.error(`[integrations] could not remove Zendesk connection ${conn.id}'s webhooks:`, err instanceof Error ? err.message : err);
  }
}
