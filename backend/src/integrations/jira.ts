import {
  deleteJiraWebhooks,
  jira,
  jiraApp,
  JiraApiError,
  JIRA_WEBHOOK_EVENTS,
  jiraLabels,
  jiraProjectsJql,
  refreshJiraWebhooks as refreshWebhooks,
  registerJiraWebhook,
  type JiraApp,
  type JiraCatalog,
  type JiraIssueShape,
  type JiraIssuesOptions,
  type TokenSource,
} from "@tellfix/integrations";
import type {
  DestinationInputs,
  IssueCloseReason,
  JiraDestinationConfig,
  JiraFieldValue,
  JiraIssueConfig,
  JiraIssueTypeInfo,
} from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord, IntegrationStore } from "../store/types.ts";
import {
  freshAccess,
  openStoredTokens,
  sealStoredTokens,
  updateStoredTokens,
  type FreshAccess,
  type OAuthTokenSet,
} from "./oauth-tokens.ts";
import { reportUnreadableToken, unreadableToken } from "./tokens.ts";

// The backend's side of Jira Cloud: our Atlassian OAuth 2.0 (3LO) app's
// settings, a connection's tokens (sealed at rest, refreshed as they expire,
// oauth-tokens.ts), a stored destination turned into what
// @tellfix/integrations sends, and the one webhook per site that tells
// Tellfix when an issue it filed changes status. A connection is one site
// per Team; its external id is the site's cloud id. One sign-in can reach
// several sites: each gets a connection, holding the same tokens.

/** A Jira (Atlassian OAuth 2.0) app of your own. */
export interface JiraSettings {
  clientId: string;
  /** Also what Jira signs webhook deliveries with. */
  clientSecret: string;
  /** Seals stored tokens: 32 bytes, base64 (`openssl rand -base64 32`).
   *  Changing it makes every stored token unreadable. */
  encryptionKey: string;
  /** Atlassian's sign-in host (https://auth.atlassian.com) unless set, e.g.
   *  to the local fake (`pnpm fake:jira`). */
  authUrl?: string;
  /** Atlassian's API host (https://api.atlassian.com) unless set. */
  apiUrl?: string;
}

/** What a Jira connection stores, sealed: the tokens, the site's address
 *  (for issue links), and the webhook registered for it. */
export interface StoredJira extends OAuthTokenSet {
  siteUrl: string;
  webhook?: {
    id: string;
    /** What it watches: the synced projects (`jiraProjectsJql()`). */
    jql: string;
    /** Events registered on this webhook; absent for webhooks registered before comment sync. */
    events?: string[];
    /** Epoch milliseconds, as Jira last said. */
    expiresAt?: number;
  };
}

/** A Jira project's id or key, or an issue type's id: letters, digits, `_`
 *  and `-` only. Each goes into an API path, so nothing that could step out
 *  of it (`/`, `..`, `?`) is let through. */
export function isJiraId(value: string): boolean {
  return /^[A-Za-z0-9_-]{1,100}$/.test(value);
}

/** How long Jira keeps a webhook that isn't refreshed. */
const WEBHOOK_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** Where Atlassian sends the browser back after someone approves the app: the
 *  app's callback URL has to be this. */
export function jiraRedirectUri(publicUrl: string): string {
  return `${publicUrl}/api/integrations/jira/callback`;
}

/** Where Jira sends webhook deliveries. An app has one. */
export function jiraWebhookUrl(publicUrl: string): string {
  return `${publicUrl}/webhooks/jira`;
}

export function jiraAppFor(settings: JiraSettings, publicUrl: string): JiraApp {
  return jiraApp({
    clientId: settings.clientId,
    clientSecret: settings.clientSecret,
    redirectUri: jiraRedirectUri(publicUrl),
    ...(settings.authUrl && { authUrl: settings.authUrl }),
    ...(settings.apiUrl && { apiUrl: settings.apiUrl }),
  });
}

type ConnectionIdentity = Pick<ConnectionRecord, "teamId" | "provider" | "externalId">;

export function sealJira(settings: JiraSettings, conn: ConnectionIdentity, stored: StoredJira) {
  return sealStoredTokens(settings.encryptionKey, conn, stored);
}

export function openJira(settings: JiraSettings, conn: ConnectionRecord): Promise<StoredJira> {
  return openStoredTokens<StoredJira>(settings.encryptionKey, conn);
}

type JiraStore = Pick<IntegrationStore, "getConnection" | "replaceCredentials" | "listConnections">;

/**
 * A working access token for the connection, refreshed when it is about to
 * expire. Atlassian retires a refresh token once used, so a refresh is also
 * given to the Team's other Jira connections that held the same one (sites
 * connected with one sign-in). Throws `UnreadableCredentialsError`, or a 401
 * `JiraApiError` when Atlassian won't refresh: the connection needs
 * connecting again.
 */
export function jiraAccess(
  settings: JiraSettings,
  store: JiraStore,
  conn: ConnectionRecord,
): Promise<FreshAccess<StoredJira>> {
  return freshAccess<StoredJira>({
    key: settings.encryptionKey,
    store,
    conn,
    refresh: (refreshToken) => jiraAppFor(settings, "").refresh(refreshToken),
    async onRefreshed(refreshed, before, after) {
      const siblings = (await store.listConnections(refreshed.teamId)).filter(
        (c) => c.provider === "jira" && c.id !== refreshed.id,
      );
      for (const sibling of siblings) {
        await updateStoredTokens<StoredJira>({
          key: settings.encryptionKey,
          store,
          connectionId: sibling.id,
          change: (s) =>
            s.refreshToken === before.refreshToken
              ? { ...s, accessToken: after.accessToken, refreshToken: after.refreshToken, expiresAt: after.expiresAt }
              : null,
        }).catch((err: unknown) => {
          if (!(err instanceof UnreadableCredentialsError)) throw err;
        });
      }
    },
  });
}

/** A token source for one connection: called at send time, so it is fresh. */
export function jiraToken(settings: JiraSettings, store: JiraStore, conn: ConnectionRecord): TokenSource {
  return async () => (await jiraAccess(settings, store, conn)).token;
}

export function jiraCatalogFor(settings: JiraSettings, conn: ConnectionRecord, token: TokenSource): JiraCatalog {
  return jira({ cloudId: conn.externalId, token, ...(settings.apiUrl && { apiUrl: settings.apiUrl }) });
}

/** A stored value for a required field, as Jira takes it. */
export function jiraFieldValue(field: JiraFieldValue): unknown {
  switch (field.kind) {
    case "text":
      return field.value;
    case "number":
      return Number(field.value);
    case "option":
      return { id: field.value };
    case "options":
      return [{ id: field.value }];
  }
}

function shapeOf(item: JiraIssueConfig): JiraIssueShape {
  return {
    issueTypeId: item.issueType.id,
    labels: item.labels,
    ...(item.priority && { priorityId: item.priority.id }),
    environment: item.environment,
    fields: Object.fromEntries(item.fields.map((f) => [f.id, jiraFieldValue(f)])),
  };
}

/** A stored destination as the options `jiraIssues()` takes. */
export function issuesOptions(
  settings: JiraSettings,
  config: JiraDestinationConfig,
  conn: ConnectionRecord,
  token: TokenSource,
): JiraIssuesOptions {
  return {
    cloudId: conn.externalId,
    siteUrl: config.siteUrl,
    projectId: config.project.id,
    token,
    ...shapeOf(config.bug),
    feature: shapeOf(config.feature),
    ...(settings.apiUrl && { apiUrl: settings.apiUrl }),
    onWarning: (message) => console.warn(`[integrations] jira: ${message}`),
  };
}

type PreparedJiraDestination =
  | { ok: true; config: JiraDestinationConfig }
  | { ok: false; rejected: false; unreadable: true; status: 409; error: string }
  | {
      ok: false;
      rejected: boolean;
      unreadable?: false;
      status: 422 | 502;
      error: string;
      /** The credentials Atlassian refused, to mark only while they are the
       *  connection's: a refresh on the way may have replaced the ones read. */
      credentials?: ConnectionRecord["credentials"];
    };

/**
 * What the dashboard picked, completed with what only Jira knows (whether
 * each type has an Environment field) and checked as far as it can be
 * without filing an issue: the project and both types exist, every required
 * field Tellfix doesn't fill has a value it can take, and the priority is one
 * the type offers. `rejected`: Atlassian no longer takes the grant.
 */
export async function prepareJiraDestination(
  settings: JiraSettings,
  store: JiraStore,
  conn: ConnectionRecord,
  input: DestinationInputs["jira"],
): Promise<PreparedJiraDestination> {
  let access: FreshAccess<StoredJira>;
  try {
    access = await jiraAccess(settings, store, conn);
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(conn, err);
      return { ok: false, rejected: false, unreadable: true, status: 409, error: unreadableToken(conn.provider) };
    }
    if (err instanceof JiraApiError)
      return { ok: false, rejected: err.status === 401, status: 502, error: err.message };
    throw err;
  }
  const catalog = jiraCatalogFor(settings, conn, access.token);
  const credentials = access.credentials;
  let infos: [JiraIssueTypeInfo, JiraIssueTypeInfo];
  try {
    infos = await Promise.all([
      catalog.issueType(input.project.id, input.bug.issueType.id),
      catalog.issueType(input.project.id, input.feature.issueType.id),
    ]);
  } catch (err) {
    if (!(err instanceof JiraApiError)) throw err;
    if (err.status === 404 || err.status === 400) {
      return {
        ok: false,
        rejected: false,
        status: 422,
        error: `Jira has no such project or issue type: ${err.message}`,
      };
    }
    return { ok: false, rejected: err.status === 401, status: 502, error: err.message, credentials };
  }
  const bug = completed(input.bug, infos[0]);
  if (typeof bug === "string") return { ok: false, rejected: false, status: 422, error: bug };
  const feature = completed(input.feature, infos[1]);
  if (typeof feature === "string") return { ok: false, rejected: false, status: 422, error: feature };
  return {
    ok: true,
    config: {
      siteUrl: access.stored.siteUrl,
      project: input.project,
      bug,
      feature,
      ...(input.syncStatus !== undefined && { syncStatus: input.syncStatus }),
      ...(input.syncComments !== undefined && { syncComments: input.syncComments }),
    },
  };
}

/** One kind's settings as saved, or what is wrong with them. */
function completed(item: DestinationInputs["jira"]["bug"], info: JiraIssueTypeInfo): JiraIssueConfig | string {
  const type = item.issueType.name;
  if (info.unsupported.length > 0) {
    const names = info.unsupported.map((f) => f.name).join(", ");
    return `${type}: Jira requires ${names}, which Tellfix can't fill. Give ${info.unsupported.length > 1 ? "them" : "it"} a default in Jira, or pick another issue type.`;
  }
  const given = new Map(item.fields.map((f) => [f.id, f]));
  const fields: JiraFieldValue[] = [];
  for (const field of info.required) {
    const value = given.get(field.id)?.value.trim() ?? "";
    if (!value) return `${type}: ${field.name} needs a value.`;
    if (field.kind === "number" && !Number.isFinite(Number(value))) return `${type}: ${field.name} takes a number.`;
    if ((field.kind === "option" || field.kind === "options") && !field.allowedValues.some((v) => v.id === value)) {
      return `${type}: pick one of ${field.name}'s options.`;
    }
    fields.push({ id: field.id, name: field.name, kind: field.kind, value });
  }
  let priority = item.priority;
  if (priority && !info.priorities?.some((p) => p.id === priority?.id)) {
    if (info.priorities) return `${type}: Jira doesn't offer the priority ${priority.name} here.`;
    // The type has no Priority field: there is nothing to set.
    priority = undefined;
  }
  return {
    issueType: item.issueType,
    labels: info.labels ? jiraLabels(item.labels) : [],
    ...(priority && { priority }),
    fields,
    environment: info.environment,
  };
}

/** A Jira resolution's name as a reason to close a report; undefined when it
 *  means fixed. Names are each site's own, so these are the usual ones. */
export function closeReasonForResolution(name: string | undefined): IssueCloseReason | undefined {
  const n = (name ?? "").toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, " ").trim();
  if (n === "duplicate") return "duplicate";
  if (["won't do", "won't fix", "wont do", "wont fix", "declined"].includes(n)) return "wont_fix";
  if (["cannot reproduce", "can't reproduce", "cant reproduce"].includes(n)) return "not_reproducible";
  return undefined;
}

/** The connection's own state for the webhook routines; null when it can't
 *  be used (gone, rejected, not Jira). */
async function usable(
  deps: Deps,
  connectionId: string,
): Promise<{ settings: JiraSettings; conn: ConnectionRecord } | null> {
  const settings = deps.integrations.jira;
  const store = deps.store.integrations;
  if (!settings || !store) return null;
  const conn = await store.getConnection(connectionId);
  if (!conn || conn.provider !== "jira" || conn.status === "needs_reauth") return null;
  return { settings, conn };
}

/** Marks the connection as needing a new sign-in, for the credentials that
 *  were refused only. */
async function markRejected(deps: Deps, conn: ConnectionRecord, credentials: ConnectionRecord["credentials"]) {
  try {
    await deps.store.integrations?.setConnectionStatus(conn.id, "needs_reauth", { credentials });
  } catch (err) {
    console.error(`[integrations] could not mark connection ${conn.id} as needing a new sign-in:`, err);
  }
}

type WebhookSync = "unchanged" | "registered" | "removed" | "skipped" | "failed";

/**
 * Makes the site's webhook watch exactly the projects whose destinations sync
 * through this connection: registered when the first one is saved,
 * re-registered (removed, then made again) when the set changes, removed with
 * the last. Its id and filter are kept with the connection's tokens. Never
 * throws: a failure is logged, and the daily job tries again.
 */
export async function syncJiraWebhook(deps: Deps, connectionId: string): Promise<WebhookSync> {
  try {
    const found = await usable(deps, connectionId);
    const store = deps.store.integrations;
    if (!found || !store) return "skipped";
    const { settings, conn } = found;
    const projectIds = (await store.listDestinationsByConnection(conn.id)).flatMap((d) =>
      d.provider === "jira" && (d.config.syncStatus !== false || d.config.syncComments === true)
        ? [d.config.project.id]
        : [],
    );
    const jql = projectIds.length > 0 ? jiraProjectsJql(projectIds) : null;
    let access: FreshAccess<StoredJira>;
    try {
      access = await jiraAccess(settings, store, conn);
    } catch (err) {
      if (err instanceof JiraApiError && err.status === 401) await markRejected(deps, conn, conn.credentials);
      throw err;
    }
    const current = access.stored.webhook;
    const wantedEvents = [...JIRA_WEBHOOK_EVENTS];
    const eventsMatch =
      !jql ||
      (current?.events !== undefined &&
        current.events.length === wantedEvents.length &&
        wantedEvents.every((e) => current.events?.includes(e)));
    if ((current?.jql ?? null) === jql && eventsMatch) return "unchanged";
    const call = { cloudId: conn.externalId, token: access.token, ...(settings.apiUrl && { apiUrl: settings.apiUrl }) };
    if (current) {
      try {
        await deleteJiraWebhooks({ ...call, ids: [current.id] });
      } catch (err) {
        // Left behind, it expires within 30 days; one more is in the limit of five.
        console.warn(`[integrations] could not remove Jira webhook ${current.id} of connection ${conn.id}:`, err);
      }
    }
    const webhook = jql
      ? {
          ...(await registerJiraWebhook({ ...call, url: jiraWebhookUrl(deps.options.publicUrl), jql })),
          jql,
          events: wantedEvents,
          expiresAt: Date.now() + WEBHOOK_LIFETIME_MS,
        }
      : undefined;
    await updateStoredTokens<StoredJira>({
      key: settings.encryptionKey,
      store,
      connectionId: conn.id,
      change: (s) => {
        const next: StoredJira = { ...s, ...(webhook && { webhook }) };
        if (!webhook) delete next.webhook;
        return next;
      },
    });
    return webhook ? "registered" : "removed";
  } catch (err) {
    console.error(`[integrations] could not set up the Jira webhook of connection ${connectionId}:`, err);
    return "failed";
  }
}

/** Before a connection is removed: its webhook goes with it. Never throws. */
export async function removeJiraWebhook(deps: Deps, conn: ConnectionRecord): Promise<void> {
  try {
    const found = await usable(deps, conn.id);
    const store = deps.store.integrations;
    if (!found || !store) return;
    const access = await jiraAccess(found.settings, store, found.conn);
    const current = access.stored.webhook;
    if (!current) return;
    await deleteJiraWebhooks({
      cloudId: conn.externalId,
      token: access.token,
      ids: [current.id],
      ...(found.settings.apiUrl && { apiUrl: found.settings.apiUrl }),
    });
  } catch (err) {
    console.warn(`[integrations] could not remove the Jira webhook of connection ${conn.id}:`, err);
  }
}

interface WebhookUpkeep {
  refreshed: number;
  registered: number;
  failed: number;
}

/**
 * The daily job: pushes every Jira site's webhook another 30 days out, and
 * registers again one Jira has dropped, or that was never registered. It
 * refreshes each connection's tokens on the way, which keeps a refresh token
 * from going 90 days unused. A grant Atlassian refuses marks its connection.
 */
export async function refreshJiraWebhooks(deps: Deps): Promise<WebhookUpkeep> {
  const out: WebhookUpkeep = { refreshed: 0, registered: 0, failed: 0 };
  const store = deps.store.integrations;
  const settings = deps.integrations.jira;
  if (!store || !settings) return out;
  for (const conn of await store.listConnectionsByProvider("jira")) {
    if (conn.status === "needs_reauth") continue;
    try {
      const result = await upkeep(deps, settings, store, conn);
      if (result === "refreshed") out.refreshed++;
      if (result === "registered") out.registered++;
      if (result === "failed") out.failed++;
    } catch (err) {
      out.failed++;
      if (err instanceof JiraApiError && err.status === 401) await markRejected(deps, conn, conn.credentials);
      console.error(`[integrations] could not refresh the Jira webhook of connection ${conn.id}:`, err);
    }
  }
  return out;
}

/** One connection's part of the daily job. */
async function upkeep(
  deps: Deps,
  settings: JiraSettings,
  store: NonNullable<Deps["store"]["integrations"]>,
  conn: ConnectionRecord,
): Promise<"refreshed" | WebhookSync> {
  const access = await jiraAccess(settings, store, conn);
  const current = access.stored.webhook;
  if (!current) return syncJiraWebhook(deps, conn.id);
  const forget = (change: (s: StoredJira) => StoredJira | null) =>
    updateStoredTokens<StoredJira>({ key: settings.encryptionKey, store, connectionId: conn.id, change });
  let expiresAt: number | undefined;
  try {
    ({ expiresAt } = await refreshWebhooks({
      cloudId: conn.externalId,
      token: access.token,
      ids: [current.id],
      ...(settings.apiUrl && { apiUrl: settings.apiUrl }),
    }));
  } catch (err) {
    if (!(err instanceof JiraApiError) || (err.status !== 404 && err.status !== 400)) throw err;
    // Jira no longer has it: forget it, and register it again.
    await forget((s) => {
      if (s.webhook?.id !== current.id) return null;
      const next = { ...s };
      delete next.webhook;
      return next;
    });
    return syncJiraWebhook(deps, conn.id);
  }
  await forget((s) =>
    s.webhook?.id === current.id
      ? { ...s, webhook: { ...s.webhook, expiresAt: expiresAt ?? Date.now() + WEBHOOK_LIFETIME_MS } }
      : null,
  );
  return "refreshed";
}
