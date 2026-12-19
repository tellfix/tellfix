import {
  AzureDevopsApiError,
  azureDevops,
  azureDevopsHookLive,
  createAzureDevopsHook,
  deleteAzureDevopsHook,
  pickAzureDevopsSyncStates,
  validateWorkItem,
  type AzureDevopsAuth,
  type AzureDevopsCatalog,
  type AzureDevopsWorkItemShape,
  type AzureDevopsWorkItemsOptions,
} from "@tellfix/integrations";
import type {
  AzureDevopsDestinationConfig,
  AzureDevopsHookConfig,
  AzureDevopsWebhookSetup,
  AzureDevopsWorkItemConfig,
  AzureDevopsWorkItemState,
  AzureDevopsWorkItemTypeInfo,
  DestinationInputs,
} from "@tellfix/shared";

import {
  asSealedCredentials,
  openCredentials,
  sealCredentials,
  UnreadableCredentialsError,
} from "../store/credentials.ts";
import type { ConnectionRecord, DestinationRecord, IntegrationStore } from "../store/types.ts";
import { openToken, unreadableDestination, type PreparedDestination } from "./tokens.ts";

// The backend's side of Azure DevOps: a connection's token, sealed at rest,
// and a stored destination turned into what @tellfix/integrations
// sends. Connections are personal access tokens, one per organization per
// Team. Entra sign-in would add a second `auth` here, beside "pat".

/** What Azure DevOps needs from a deployment. */
export interface AzureDevopsSettings {
  /** Seals stored tokens: 32 bytes, base64 (`openssl rand -base64 32`).
   *  Changing it makes every stored token unreadable. */
  encryptionKey: string;
  /** Azure DevOps Services (https://dev.azure.com) unless set, e.g. to the
   *  local fake. */
  url?: string;
}

const AZURE_DEVOPS_URL = "https://dev.azure.com";

export function baseUrlOf(settings: AzureDevopsSettings): string {
  return settings.url ?? AZURE_DEVOPS_URL;
}

/** Where Azure DevOps Service Hooks post workitem.updated events for a project. */
export function adoWebhookUrl(publicUrl: string, projectId: string): string {
  return `${publicUrl}/webhooks/azure-devops/${encodeURIComponent(projectId)}`;
}

/** A new per-destination webhook secret: 32 random bytes as hex. */
export function newAdoWebhookSecret(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function adoWebhookContext(projectId: string, connectionId: string): string {
  return `azure-devops-hook:${projectId}:${connectionId}`;
}

export function sealAdoWebhookSecret(
  settings: AzureDevopsSettings,
  projectId: string,
  connectionId: string,
  secret: string,
): Promise<string> {
  return sealCredentials(secret, {
    key: settings.encryptionKey,
    context: adoWebhookContext(projectId, connectionId),
  });
}

export async function openAdoWebhookSecret(
  settings: AzureDevopsSettings,
  projectId: string,
  connectionId: string,
  sealed: string,
): Promise<string> {
  let valid;
  try {
    valid = asSealedCredentials(sealed);
  } catch (err) {
    throw new UnreadableCredentialsError("the stored Azure DevOps webhook secret is not sealed", { cause: err });
  }
  return openCredentials(valid, {
    key: settings.encryptionKey,
    context: adoWebhookContext(projectId, connectionId),
  });
}

/** The webhook setup an admin needs for a destination (URL, secret, and whether auto-registered). */
export async function adoWebhookSetup(
  publicUrl: string,
  settings: AzureDevopsSettings,
  dest: DestinationRecord & { provider: "azure-devops" },
): Promise<AzureDevopsWebhookSetup | null> {
  const sealed = dest.config.hook?.secret;
  if (!sealed) return null;
  const secret = await openAdoWebhookSecret(settings, dest.projectId, dest.connectionId, sealed);
  return {
    url: adoWebhookUrl(publicUrl, dest.projectId),
    secret,
    registered: Boolean(dest.config.hook?.id),
  };
}

/** A PAT connection's external id: one connection per organization per Team. */
export function patExternalId(organization: string): string {
  return `pat:${organization.toLowerCase()}`;
}

/** The organization a connection reaches: a PAT connection is labelled with it. */
export function organizationOf(conn: ConnectionRecord): string {
  return conn.label;
}

/** Rejects path separators, query/fragment delimiters, and dot traversal segments. */
export function isValidAdoSegment(value: string): boolean {
  if (!value || value === "." || value === "..") return false;
  return !/[/\\?#]/.test(value) && !value.includes("..");
}

/**
 * The organization in what someone pastes: `https://dev.azure.com/acme/...`,
 * `https://acme.visualstudio.com`, or just `acme`. Null when it is none of those.
 */
export function parseOrganization(input: string): string | null {
  const value = input.trim();
  const name = /^[A-Za-z0-9][A-Za-z0-9-]{0,49}$/;
  if (name.test(value)) return value;
  let org: string | undefined;
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    const host = url.hostname.toLowerCase();
    const segment = url.pathname.split("/").find(Boolean);
    // decodeURIComponent throws on a malformed escape like %ZZ: that's not an organization either.
    org =
      host === "dev.azure.com"
        ? segment && decodeURIComponent(segment)
        : host.endsWith(".visualstudio.com")
          ? host.slice(0, -".visualstudio.com".length)
          : undefined;
  } catch {
    return null;
  }
  return org && name.test(org) ? org : null;
}

/** How to call Azure DevOps as this connection. Throws
 *  `UnreadableCredentialsError` when it has no readable token. */
export async function authFor(settings: AzureDevopsSettings, conn: ConnectionRecord): Promise<AzureDevopsAuth> {
  return { pat: await openToken(settings.encryptionKey, conn) };
}

export function catalogFor(settings: AzureDevopsSettings, auth: AzureDevopsAuth): AzureDevopsCatalog {
  return azureDevops({ auth, baseUrl: settings.url ?? AZURE_DEVOPS_URL });
}

/** A stored destination as the options `azureDevopsWorkItems()` takes. */
export function workItemsOptions(
  settings: AzureDevopsSettings,
  config: AzureDevopsDestinationConfig,
  auth: AzureDevopsAuth,
): AzureDevopsWorkItemsOptions {
  return {
    organization: config.organization,
    project: config.project.id,
    auth,
    areaPath: config.areaPath,
    ...(config.assignedTo && { assignedTo: config.assignedTo }),
    ...shapeOf(config.bug, config.team.id),
    feature: shapeOf(config.feature, config.team.id),
    baseUrl: settings.url ?? AZURE_DEVOPS_URL,
  };
}

function shapeOf(item: AzureDevopsWorkItemConfig, team: string): AzureDevopsWorkItemShape {
  return {
    workItemType: item.type,
    bodyField: item.bodyField,
    ...(item.systemInfoField && { systemInfoField: item.systemInfoField }),
    iteration: item.iteration.kind === "current" ? { currentFor: team } : { path: item.iteration.path },
    tags: item.tags,
    ...(item.priority !== undefined && { priority: item.priority }),
    fields: Object.fromEntries(item.fields.map((f) => [f.referenceName, f.value])),
  };
}

/**
 * What the dashboard picked, completed with what only Azure DevOps knows
 * (where each type's report goes, whether it has a Priority, its workflow
 * states for status sync) and proved by a dry-run create of each kind.
 * When `context` is given and status sync is on, also provisions a Service
 * Hook for `workitem.updated` (falling back to a manual setup secret when
 * the PAT lacks Service Hooks write scope).
 * `rejected`: the token no longer works.
 * `unreadable`: the stored token can't be opened (`unreadableToken()`).
 */
export async function prepareDestination(
  settings: AzureDevopsSettings,
  conn: ConnectionRecord,
  input: DestinationInputs["azure-devops"],
  context?: { projectId: string; publicUrl: string; previous?: DestinationRecord },
): Promise<PreparedDestination<AzureDevopsDestinationConfig>> {
  let auth: AzureDevopsAuth;
  try {
    auth = await authFor(settings, conn);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    return unreadableDestination(conn, err);
  }
  const organization = organizationOf(conn);
  const catalog = catalogFor(settings, auth);
  let types: [AzureDevopsWorkItemTypeInfo, AzureDevopsWorkItemTypeInfo];
  try {
    types = await Promise.all([
      catalog.workItemType(organization, input.project.id, input.bug.type),
      catalog.workItemType(organization, input.project.id, input.feature.type),
    ]);
  } catch (err) {
    if (!(err instanceof AzureDevopsApiError)) throw err;
    return { ok: false, rejected: err.status === 401, status: err.status === 404 ? 422 : 502, error: err.message };
  }
  const [bug, feature] = types;
  // Each type's states, for status sync only: a server without that API, or
  // one that fails now, saves without them, and sync looks them up when it
  // moves an item (azure-devops-sync.ts).
  const syncing = input.syncStatus !== false;
  const statesOf = (type: string) =>
    syncing
      ? catalog.workItemTypeStates(organization, input.project.id, type).catch((err: unknown) => {
          if (!(err instanceof AzureDevopsApiError)) throw err;
          console.warn(`[azure-devops] could not read the states of ${type} in ${organization}: ${err.message}`);
          return [];
        })
      : Promise.resolve([]);
  const [bugStates, featureStates] = await Promise.all([statesOf(input.bug.type), statesOf(input.feature.type)]);
  const config: AzureDevopsDestinationConfig = {
    ...input,
    organization,
    bug: completed(input.bug, bug, bugStates),
    feature: completed(input.feature, feature, featureStates),
  };
  const check = await validateWorkItem(workItemsOptions(settings, config, auth));
  if (!check.ok) {
    return {
      ok: false,
      rejected: check.status === 401,
      status: check.status === 400 || check.status === 404 ? 422 : 502,
      error: check.error,
    };
  }
  if (context && syncing) {
    const hook = await provisionHook(settings, conn, organization, input.project.id, auth, context);
    return { ok: true, config: { ...config, hook } };
  }
  return { ok: true, config };
}

async function provisionHook(
  settings: AzureDevopsSettings,
  conn: ConnectionRecord,
  organization: string,
  adoProjectId: string,
  auth: AzureDevopsAuth,
  context: { projectId: string; publicUrl: string; previous?: DestinationRecord },
): Promise<AzureDevopsHookConfig> {
  const prev =
    context.previous?.provider === "azure-devops" && context.previous.connectionId === conn.id
      ? context.previous
      : undefined;
  let secret: string | undefined;
  let sealed: string | undefined;
  if (prev?.config.hook?.secret) {
    try {
      secret = await openAdoWebhookSecret(settings, context.projectId, conn.id, prev.config.hook.secret);
      sealed = prev.config.hook.secret;
    } catch {
      // Unreadable or rotated key: mint a fresh secret below.
    }
  }
  if (!secret || !sealed) {
    secret = newAdoWebhookSecret();
    sealed = await sealAdoWebhookSecret(settings, context.projectId, conn.id, secret);
  }
  const kept = prev?.config.hook?.id;
  if (prev && kept && prev.config.project.id === adoProjectId && sealed === prev.config.hook?.secret) {
    // Kept only while Azure DevOps still has it switched on: one deleted
    // there, or disabled after failing, is made again.
    const live = await azureDevopsHookLive({
      organization,
      subscriptionId: kept,
      auth,
      baseUrl: baseUrlOf(settings),
    }).catch((err: unknown) => {
      if (!(err instanceof AzureDevopsApiError)) throw err;
      return true;
    });
    if (live) return { id: kept, secret: sealed };
  }
  try {
    const id = await createAzureDevopsHook({
      organization,
      projectId: adoProjectId,
      url: adoWebhookUrl(context.publicUrl, context.projectId),
      secret,
      auth,
      baseUrl: baseUrlOf(settings),
    });
    return { id, secret: sealed };
  } catch (err) {
    if (!(err instanceof AzureDevopsApiError)) throw err;
    console.warn(
      `[azure-devops] could not create Service Hook for ${organization}/${adoProjectId} (${err.status}): ${err.message}`,
    );
    return { secret: sealed };
  }
}

/** What a Service Hook is removed through: a destination, or a config made for one. */
type HookOwner =
  | DestinationRecord
  | { provider: "azure-devops"; connectionId: string; config: AzureDevopsDestinationConfig };

/** Removes an Azure DevOps Service Hook if the destination registered one. Best-effort: never throws. */
export async function removeAzureDevopsHook(
  settings: AzureDevopsSettings | null,
  store: IntegrationStore,
  dest: HookOwner | undefined,
  keepHookId?: string,
): Promise<void> {
  if (!settings || !dest || dest.provider !== "azure-devops") return;
  const hookId = dest.config.hook?.id;
  if (!hookId || (keepHookId && hookId === keepHookId)) return;
  try {
    const conn = await store.getConnection(dest.connectionId);
    if (!conn) return;
    const auth = await authFor(settings, conn);
    await deleteAzureDevopsHook({
      organization: dest.config.organization,
      subscriptionId: hookId,
      auth,
      baseUrl: baseUrlOf(settings),
    });
  } catch (err) {
    console.warn(`[azure-devops] could not delete Service Hook ${hookId}:`, err);
  }
}

function completed(
  item: DestinationInputs["azure-devops"]["bug"],
  info: AzureDevopsWorkItemTypeInfo,
  states: AzureDevopsWorkItemState[],
): AzureDevopsWorkItemConfig {
  const { priority, ...rest } = item;
  const syncStates = pickAzureDevopsSyncStates(states);
  return {
    ...rest,
    ...(info.hasPriority && priority !== undefined && { priority }),
    bodyField: info.bodyField,
    ...(info.systemInfoField && { systemInfoField: info.systemInfoField }),
    ...(syncStates.doneState && { doneState: syncStates.doneState }),
    ...(syncStates.reopenState && { reopenState: syncStates.reopenState }),
    ...(states.length > 0 && { states }),
  };
}
