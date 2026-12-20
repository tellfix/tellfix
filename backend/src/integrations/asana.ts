import {
  ASANA_API_URL,
  ASANA_APP_URL,
  ASANA_WEBHOOK_FILTERS,
  AsanaApiError,
  OAuth2Error,
  asana,
  asanaApp,
  type AsanaCatalog,
  pkceChallenge,
  type AsanaTasksOptions,
  type OAuth2Client,
} from "@tellfix/integrations";
import type { AsanaDestinationConfig, AsanaWebhookRef, DestinationInputs } from "@tellfix/shared";

import { sign } from "../lib/signed.ts";
import {
  asSealedCredentials,
  connectionContext,
  openCredentials,
  sealCredentials,
  UnreadableCredentialsError,
} from "../store/credentials.ts";
import type { ConnectionRecord, DestinationRecord, IntegrationStore, Store } from "../store/types.ts";
import { freshAccess, sealStoredTokens, type FreshAccess, type OAuthTokenSet } from "./oauth-tokens.ts";
import { unreadableDestination, type PreparedDestination } from "./tokens.ts";

// The backend's side of Asana: our OAuth app's settings, a connection's
// tokens (sealed at rest, and refreshed when the hour-long access token runs
// out: oauth-tokens.ts), and a stored destination turned into what
// @tellfix/integrations sends. A connection is one Asana user per Team; its
// external id is the user's gid, and it reaches every workspace they are in.
//
// Status comes back through one Asana webhook per destination, on its
// project, for tasks being marked complete or incomplete. It is made when
// the destination is saved with sync on, and removed when the destination
// changes project, turns sync off, is removed, or its connection is. (One
// per task would run into Asana's limit of 10,000 webhooks per token.)
// Asana makes each webhook's secret in a handshake and hands it back with
// the webhook; it is kept sealed in the destination's config, beside the
// webhook's id, and never sent to the dashboard. Events go to
// /webhooks/asana/<connection id>/<project id>/<key>, so the route can find
// the secret before it reads anything else; the key is new with each
// webhook, so a replaced one's events are told apart and answered 410,
// which makes Asana delete it.

/** An Asana OAuth app of your own. */
export interface AsanaSettings {
  clientId: string;
  clientSecret: string;
  /** Seals stored tokens and webhook secrets: INTEGRATIONS_ENCRYPTION_KEY. */
  encryptionKey: string;
  /** Asana itself unless set, e.g. to the local fake, which serves the
   *  sign-in page, the token endpoint, the API (under /api/1.0) and the task
   *  pages from one address. */
  url?: string;
}

/** An Asana gid (a workspace's, project's or section's): digits only. Each
 *  goes into an API path, so nothing that could step out of it (`/`, `..`,
 *  `?`, `%`) is let through. */
export function isAsanaId(value: string): boolean {
  return /^\d{1,40}$/.test(value);
}

type ConnectionIdentity = Pick<ConnectionRecord, "teamId" | "provider" | "externalId">;
type CredentialStore = Pick<IntegrationStore, "getConnection" | "replaceCredentials">;
type TokenStore = Pick<IntegrationStore, "getConnection" | "replaceCredentials" | "setConnectionStatus">;

export function apiUrlOf(settings: AsanaSettings): string {
  return settings.url ? `${settings.url}/api/1.0` : ASANA_API_URL;
}

export function appUrlOf(settings: AsanaSettings): string {
  return settings.url ?? ASANA_APP_URL;
}

/** Where Asana sends the browser back after someone approves the app: the
 *  app's redirect URL has to be this. */
export function asanaRedirectUri(publicUrl: string): string {
  return `${publicUrl}/api/integrations/asana/callback`;
}

export function asanaAppFor(settings: AsanaSettings, publicUrl: string): OAuth2Client {
  return asanaApp({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: asanaRedirectUri(publicUrl),
    ...(settings.url && {
      authorizeUrl: `${settings.url}/-/oauth_authorize`,
      tokenUrl: `${settings.url}/-/oauth_token`,
    }),
  });
}

export function asanaCatalogFor(settings: AsanaSettings, token: string): AsanaCatalog {
  return asana({ token, apiUrl: apiUrlOf(settings) });
}

/**
 * The PKCE pair for one sign-in, worked out from its signed state with a
 * secret of ours (as Trello's is), so nothing has to be kept between the
 * redirect out and the one back, and the verifier never travels with the
 * code.
 */
export async function asanaPkce(secret: string, state: string): Promise<{ verifier: string; challenge: string }> {
  // The signature part of a signed token: base64url, 43 characters, which a verifier allows.
  const signed = sign(`asana-pkce:${state}`, secret);
  const verifier = signed.slice(signed.lastIndexOf(".") + 1);
  return { verifier, challenge: await pkceChallenge(verifier) };
}

/** Seals a connection's token pair: it won't open on any other connection. */
export function sealAsanaTokens(settings: AsanaSettings, conn: ConnectionIdentity, tokens: OAuthTokenSet) {
  return sealStoredTokens(settings.encryptionKey, conn, {
    accessToken: tokens.accessToken,
    ...(tokens.refreshToken && { refreshToken: tokens.refreshToken }),
    ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
  });
}

/**
 * A working access token for an Asana connection, refreshed (and saved over
 * the pair it replaced) when it is about to run out, and the sealed
 * credentials it came from, to mark exactly those rejected. Throws
 * `UnreadableCredentialsError`, a 401 `AsanaApiError` when Asana won't take
 * the refresh token any more (revoked or expired: the connection needs
 * connecting again), and `OAuth2Error` when Asana can't be reached or refuses
 * our app, which is ours to fix and marks nothing. Asana wants the redirect
 * URI with a refresh too, hence `publicUrl`.
 */
export function asanaAccess(
  settings: AsanaSettings,
  store: CredentialStore,
  publicUrl: string,
  conn: ConnectionRecord,
): Promise<FreshAccess<OAuthTokenSet>> {
  const app = asanaAppFor(settings, publicUrl);
  return freshAccess<OAuthTokenSet>({
    key: settings.encryptionKey,
    store,
    conn,
    async refresh(refreshToken) {
      try {
        return await app.refresh(refreshToken);
      } catch (err) {
        if (err instanceof OAuth2Error && err.rejected) throw new AsanaApiError(401, err.message);
        throw err;
      }
    },
  });
}

/** What every webhook a connection made starts with, to find them again. */
function webhookPrefix(publicUrl: string, connectionId: string): string {
  return `${publicUrl}/webhooks/asana/${encodeURIComponent(connectionId)}/`;
}

/** Where one destination's webhook sends task events. */
export function asanaWebhookUrl(publicUrl: string, connectionId: string, projectId: string, key: string): string {
  return `${webhookPrefix(publicUrl, connectionId)}${encodeURIComponent(projectId)}/${encodeURIComponent(key)}`;
}

/** A new webhook's key: when it was made (base 36 milliseconds), and a random part. */
export function newWebhookKey(now = Date.now()): string {
  return `${now.toString(36)}-${crypto.randomUUID().replaceAll("-", "")}`;
}

/** How long a webhook may wait for the destination that names it to be saved. */
const SAVING_MS = 10 * 60_000;

/** When a key's webhook was made, in epoch milliseconds; NaN for a key
 *  `newWebhookKey` didn't make. */
function madeAt(key: string): number {
  return /^[0-9a-z]+-/.test(key) ? Number.parseInt(key.slice(0, key.indexOf("-")), 36) : Number.NaN;
}

/**
 * Whether a webhook no destination names (`key`) is an old one, whose events
 * Asana should stop sending: made before the one the destination names now
 * (`current`), or too long ago to be one whose destination is still being
 * saved.
 */
export function staleWebhookKey(key: string, current?: string, now = Date.now()): boolean {
  const made = madeAt(key);
  if (!Number.isFinite(made)) return true;
  if (current !== undefined && made < madeAt(current)) return true;
  return made < now - SAVING_MS;
}

/** Ties a sealed webhook secret to its connection and project: it won't open
 *  for any other. */
function secretContext(conn: Pick<ConnectionRecord, "teamId" | "provider" | "externalId">, projectId: string): string {
  return `webhook:${connectionContext(conn)}:${projectId}`;
}

/** Seals a webhook's secret for one connection's destination in one project. */
export function sealWebhookSecret(
  settings: AsanaSettings,
  conn: Pick<ConnectionRecord, "teamId" | "provider" | "externalId">,
  projectId: string,
  secret: string,
): Promise<string> {
  return sealCredentials(secret, { key: settings.encryptionKey, context: secretContext(conn, projectId) });
}

/** A destination webhook's secret. Throws `UnreadableCredentialsError` when
 *  there is none, or none this key opens. */
export function openWebhookSecret(
  settings: AsanaSettings,
  conn: ConnectionRecord,
  projectId: string,
  webhook: AsanaWebhookRef,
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

/** A stored destination as the options `asanaTasks()` takes. */
export function tasksOptions(
  settings: AsanaSettings,
  config: AsanaDestinationConfig,
  token: string,
): AsanaTasksOptions {
  return {
    token,
    workspaceId: config.workspace.id,
    projectId: config.project.id,
    ...(config.section && { sectionId: config.section.id }),
    ...(config.featureSection && { featureSectionId: config.featureSection.id }),
    apiUrl: apiUrlOf(settings),
    appUrl: appUrlOf(settings),
  };
}

/** As other tools', with the token it used: adding the webhook needs it next. */
export type PreparedAsanaDestination =
  | { ok: true; config: AsanaDestinationConfig; token: string }
  | Extract<PreparedDestination<AsanaDestinationConfig>, { ok: false }>;

/**
 * What the dashboard picked, by id, as a destination to save: the workspace
 * and project looked up in Asana for their names, the project checked to be
 * the workspace's and not archived, and the sections the project's.
 * `rejected`: Asana no longer takes the connection (it is already marked).
 * `unreadable`: the stored token can't be opened. The config has no webhook
 * yet: `syncWebhook` adds it.
 */
export async function prepareAsanaDestination(
  settings: AsanaSettings,
  store: TokenStore,
  publicUrl: string,
  conn: ConnectionRecord,
  input: DestinationInputs["asana"],
): Promise<PreparedAsanaDestination> {
  let credentials = conn.credentials;
  let token: string;
  try {
    const access = await asanaAccess(settings, store, publicUrl, conn);
    credentials = access.credentials;
    token = access.token;
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) return unreadableDestination(conn, err);
    if (err instanceof OAuth2Error) return { ok: false, rejected: false, status: 502, error: err.message };
    if (!(err instanceof AsanaApiError)) throw err;
    if (err.status === 401) await store.setConnectionStatus(conn.id, "needs_reauth", { credentials });
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
  const catalog = asanaCatalogFor(settings, token);
  const invalid = (error: string) => ({ ok: false as const, rejected: false, status: 422 as const, error });
  try {
    const workspace = (await catalog.workspaces()).find((w) => w.id === input.workspaceId);
    if (!workspace) return invalid("Tellfix can't reach that workspace any more. Pick another.");
    let project;
    try {
      project = await catalog.project(input.projectId);
    } catch (err) {
      if (err instanceof AsanaApiError && (err.status === 404 || err.status === 403 || err.status === 400)) {
        return invalid("Tellfix can't reach that project any more. Pick another.");
      }
      throw err;
    }
    if (project.workspaceId !== workspace.id)
      return invalid(`${project.name} isn't in ${workspace.name}. Pick another project.`);
    if (project.archived) return invalid(`${project.name} is archived in Asana. Pick another project.`);
    const wanted = [input.sectionId, input.featureSectionId].filter((s) => s !== undefined);
    const sections = wanted.length > 0 ? await catalog.sections(project.id) : [];
    const section = input.sectionId ? sections.find((s) => s.id === input.sectionId) : undefined;
    const featureSection = input.featureSectionId ? sections.find((s) => s.id === input.featureSectionId) : undefined;
    if ((input.sectionId && !section) || (input.featureSectionId && !featureSection)) {
      return invalid(`A section you picked isn't in ${project.name} any more. Pick it again.`);
    }
    return {
      ok: true,
      token,
      config: {
        workspace,
        project: { id: project.id, name: project.name },
        ...(section && { section }),
        ...(featureSection && { featureSection }),
        ...(input.syncStatus !== undefined && { syncStatus: input.syncStatus }),
      },
    };
  } catch (err) {
    if (!(err instanceof AsanaApiError)) throw err;
    // Only the tokens this request used: a refresh on the way, or a reconnect since, sealed new ones.
    if (err.status === 401) await store.setConnectionStatus(conn.id, "needs_reauth", { credentials });
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
  }
}

type AsanaDestination = Extract<DestinationRecord, { provider: "asana" }>;

/**
 * The webhook a destination about to be saved needs, given what it replaces
 * (`previous`, the project's Asana destination and its connection, if any):
 * with sync on, the previous one when it is the same connection's webhook
 * on the same Asana project and Asana still delivers to it, else a new one;
 * with sync off, none. Making one waits on Asana's handshake with
 * /webhooks/asana, so this deployment has to be reachable from Asana.
 * Returns the config to save and the webhook to remove once it is saved
 * (the previous one, when it isn't kept). A webhook Asana won't make is
 * logged and left out, so the destination still saves; saving again tries
 * again.
 */
export async function syncWebhook(
  settings: AsanaSettings,
  publicUrl: string,
  target: { projectId: string; conn: ConnectionRecord; config: AsanaDestinationConfig; token: string },
  previous: { destination: AsanaDestination; connection: ConnectionRecord } | null,
): Promise<{ config: AsanaDestinationConfig; obsolete: { conn: ConnectionRecord; webhookId: string } | null }> {
  const { projectId, conn, token } = target;
  const config: AsanaDestinationConfig = { ...target.config };
  const before = previous?.destination.config.webhook;
  const syncing = config.syncStatus !== false;
  const keep =
    syncing &&
    before &&
    previous.connection.id === conn.id &&
    previous.destination.config.project.id === config.project.id &&
    previous.destination.config.workspace.id === config.workspace.id;
  if (keep && (await stillDelivers(settings, token, config.workspace.id, before.id))) {
    return { config: { ...config, webhook: before }, obsolete: null };
  }
  if (syncing) {
    const key = newWebhookKey();
    try {
      const made = await asanaCatalogFor(settings, token).addWebhook({
        resource: config.project.id,
        target: asanaWebhookUrl(publicUrl, conn.id, projectId, key),
        filters: ASANA_WEBHOOK_FILTERS,
      });
      config.webhook = { id: made.id, key, secret: await sealWebhookSecret(settings, conn, projectId, made.secret) };
    } catch (err) {
      // Refused, timed out (Asana waits on the handshake) or unreachable.
      console.error(`[integrations] Asana would not add the webhook for project ${config.project.id}:`, errorText(err));
    }
  }
  return { config, obsolete: before && previous ? { conn: previous.connection, webhookId: before.id } : null };
}

/** Whether Asana still has the webhook and still sends to it. Saving again
 *  is how a deleted one (24 hours of failed deliveries) is made again. A
 *  lookup that fails counts as yes: the webhook is kept, as it would have been. */
async function stillDelivers(
  settings: AsanaSettings,
  token: string,
  workspaceId: string,
  webhookId: string,
): Promise<boolean> {
  try {
    const hook = (await asanaCatalogFor(settings, token).webhooks(workspaceId)).find((w) => w.id === webhookId);
    return hook?.active === true;
  } catch (err) {
    console.error(`[integrations] could not look up Asana webhook ${webhookId}:`, errorText(err));
    return true;
  }
}

/** Removes one webhook in Asana. Never throws: a webhook that can't be
 *  removed (a revoked token) is logged; its next event is answered 410,
 *  which makes Asana delete it. */
export async function removeWebhook(
  settings: AsanaSettings,
  store: CredentialStore,
  publicUrl: string,
  conn: ConnectionRecord,
  webhookId: string,
): Promise<void> {
  try {
    const { token } = await asanaAccess(settings, store, publicUrl, conn);
    await asanaCatalogFor(settings, token).deleteWebhook(webhookId);
  } catch (err) {
    console.error(
      `[integrations] could not remove Asana webhook ${webhookId}:`,
      err instanceof Error ? err.message : err,
    );
  }
}

/**
 * A project's Asana webhook, read before its destination (or the project)
 * is deleted, as the row that names it goes too. With `connectionId`, only
 * the destination of that connection's: one of another connection's stays.
 * Returns what removes it afterwards, which never throws; a no-op when
 * there is none.
 */
export async function projectWebhookRemover(
  store: Store,
  settings: AsanaSettings | null | undefined,
  publicUrl: string,
  projectId: string,
  connectionId?: string,
): Promise<() => Promise<void>> {
  const integrations = store.integrations;
  if (!settings || !integrations) return async () => {};
  const target = (await integrations.deliveryTargets(projectId, { includePaused: true })).find(
    (t) => t.destination.provider === "asana" && (connectionId === undefined || t.connection.id === connectionId),
  );
  const webhook = target?.destination.provider === "asana" ? target.destination.config.webhook : undefined;
  if (!target || !webhook) return async () => {};
  return () => removeWebhook(settings, integrations, publicUrl, target.connection, webhook.id);
}

/**
 * After a connection is connected again: each of its destinations that syncs
 * gets its webhook checked, and made again when Asana no longer delivers to
 * it (Asana removes a webhook with the token that made it, so a revoked
 * grant can take them all). A webhook Asana still delivers to is kept, and
 * one it won't make leaves the destination as it was, for a save to try
 * again. Never throws.
 */
export async function resyncConnectionWebhooks(
  settings: AsanaSettings,
  store: CredentialStore & Pick<IntegrationStore, "listDestinationsByConnection" | "saveDestination">,
  publicUrl: string,
  conn: ConnectionRecord,
): Promise<void> {
  try {
    const syncing = (await store.listDestinationsByConnection(conn.id)).filter(
      (d): d is AsanaDestination => d.provider === "asana" && d.config.syncStatus !== false,
    );
    if (syncing.length === 0) return;
    const { token } = await asanaAccess(settings, store, publicUrl, conn);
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
        provider: "asana",
        config,
        enabled: destination.enabled,
      });
      if (obsolete) await removeWebhook(settings, store, publicUrl, obsolete.conn, obsolete.webhookId);
    }
  } catch (err) {
    console.error(`[integrations] could not check Asana connection ${conn.id}'s webhooks:`, errorText(err));
  }
}

/** Removes every webhook a connection made, in every workspace its token
 *  reaches, before it is disconnected. Never throws. */
export async function removeConnectionWebhooks(
  settings: AsanaSettings,
  store: CredentialStore,
  publicUrl: string,
  conn: ConnectionRecord,
): Promise<void> {
  try {
    const catalog = asanaCatalogFor(settings, (await asanaAccess(settings, store, publicUrl, conn)).token);
    const prefix = webhookPrefix(publicUrl, conn.id);
    // One that fails is logged and the rest still go: a leftover one's next
    // event is answered 410, which makes Asana delete it.
    for (const workspace of await catalog.workspaces()) {
      let hooks;
      try {
        hooks = await catalog.webhooks(workspace.id);
      } catch (err) {
        console.error(`[integrations] could not list Asana webhooks in workspace ${workspace.id}:`, errorText(err));
        continue;
      }
      for (const hook of hooks) {
        if (!hook.target.startsWith(prefix)) continue;
        try {
          await catalog.deleteWebhook(hook.id);
        } catch (err) {
          console.error(`[integrations] could not remove Asana webhook ${hook.id}:`, errorText(err));
        }
      }
    }
  } catch (err) {
    console.error(
      `[integrations] could not remove Asana connection ${conn.id}'s webhooks:`,
      err instanceof Error ? err.message : err,
    );
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
