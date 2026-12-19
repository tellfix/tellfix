import {
  AzureDevopsApiError,
  getAzureDevopsWorkItemState,
  isAzureDevopsDoneCategory,
  pickAzureDevopsSyncStates,
  setAzureDevopsWorkItemState,
  type AzureDevopsAuth,
} from "@tellfix/integrations";
import type { AzureDevopsDestinationConfig, AzureDevopsStateCategory, IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord, DestinationRecord, IssueRecord } from "../store/types.ts";
import { authFor, baseUrlOf, catalogFor, type AzureDevopsSettings } from "./azure-devops.ts";
import { isDone, pullStatus, pushStatus, type SentItem, type StatusSync, type SyncTarget, type TrackerSide } from "./status-sync.ts";
import { reportUnreadableToken } from "./tokens.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with Azure DevOps, on the rules in status-sync.ts.
// Azure DevOps processes (Basic, Agile, Scrum, CMMI, and custom inherited)
// name states differently, so sync maps states by Azure DevOps state category:
// Proposed / InProgress are open; Resolved / Completed / Removed are done.

/** Extracts the numeric work item id from a delivery's externalId or URL. */
export function parseAzureDevopsWorkItemId(item: SentItem): number | null {
  if (item.externalId && /^\d+$/.test(item.externalId)) return Number(item.externalId);
  if (item.externalUrl) {
    const match = /\/_workitems\/edit\/(\d+)(?:[/?#]|$)/.exec(item.externalUrl);
    if (match?.[1]) return Number(match[1]);
  }
  return null;
}

/** Converts an Azure DevOps state category into a Tellfix sync side. */
export function azureDevopsSide(category: AzureDevopsStateCategory): TrackerSide {
  if (!isAzureDevopsDoneCategory(category)) return { done: false };
  if (category === "Removed") return { done: true, patch: { status: "closed", closeReason: "wont_fix" } };
  return { done: true };
}

/** Marks the connection as needing a new token only while it still holds `credentials`. */
async function rejected(deps: Deps, conn: ConnectionRecord): Promise<void> {
  try {
    await deps.store.integrations?.setConnectionStatus(conn.id, "needs_reauth", { credentials: conn.credentials });
  } catch (err) {
    console.error(`[integrations] could not mark connection ${conn.id} as needing a new token:`, err);
  }
}

interface AdoSyncContext {
  settings: AzureDevopsSettings;
  config: AzureDevopsDestinationConfig;
  auth: AzureDevopsAuth;
  workItemId: number;
}

async function contextFor(deps: Deps, target: SyncTarget, item: SentItem): Promise<AdoSyncContext | null> {
  const settings = deps.integrations.azureDevops;
  const { destination, connection } = target;
  if (!settings || destination.provider !== "azure-devops" || connection.status === "needs_reauth") return null;
  const workItemId = parseAzureDevopsWorkItemId(item);
  if (workItemId === null) return null;
  try {
    const auth = await authFor(settings, connection);
    return { settings, config: destination.config, auth, workItemId };
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(connection, err);
      return null;
    }
    throw err;
  }
}

/** Looks up the state category and target done/reopen states for a work item type,
 *  using the saved config first and falling back to Azure DevOps if needed (e.g.
 *  destinations saved before two-way sync or newly added custom states). */
async function resolveTypeStates(
  ctx: AdoSyncContext,
  workItemType: string | undefined,
  currentState: string,
): Promise<{ category?: AzureDevopsStateCategory; doneState?: string; reopenState?: string }> {
  const match =
    workItemType === ctx.config.bug.type
      ? ctx.config.bug
      : workItemType === ctx.config.feature.type
        ? ctx.config.feature
        : undefined;
  const findCategory = (list: { name: string; category: AzureDevopsStateCategory }[] | undefined) =>
    list?.find((s) => s.name === currentState)?.category;
  const savedCategory =
    findCategory(match?.states) ?? findCategory(ctx.config.bug.states) ?? findCategory(ctx.config.feature.states);
  const savedDone = match?.doneState ?? ctx.config.bug.doneState;
  const savedReopen = match?.reopenState ?? ctx.config.bug.reopenState;
  if (savedCategory && savedDone && savedReopen) {
    return { category: savedCategory, doneState: savedDone, reopenState: savedReopen };
  }
  const typeToQuery = workItemType ?? ctx.config.bug.type;
  try {
    const states = await catalogFor(ctx.settings, ctx.auth).workItemTypeStates(
      ctx.config.organization,
      ctx.config.project.id,
      typeToQuery,
    );
    const picked = pickAzureDevopsSyncStates(states);
    return {
      category: savedCategory ?? picked.stateCategories[currentState],
      doneState: savedDone ?? picked.doneState,
      reopenState: savedReopen ?? picked.reopenState,
    };
  } catch (err) {
    if (err instanceof AzureDevopsApiError && (err.status === 401 || err.status === 404)) {
      return { category: savedCategory, doneState: savedDone, reopenState: savedReopen };
    }
    throw err;
  }
}

export const azureDevopsSync: StatusSync = {
  provider: "azure-devops",
  available: (deps) => deps.integrations.configured("azure-devops"),
  async setter(deps, target, item) {
    const ctx = await contextFor(deps, target, item);
    if (!ctx) return null;
    const call = {
      organization: ctx.config.organization,
      project: ctx.config.project.id,
      id: ctx.workItemId,
      auth: ctx.auth,
      baseUrl: baseUrlOf(ctx.settings),
    };
    return async (status: IssueStatus) => {
      const now = await getAzureDevopsWorkItemState(call);
      if (!now.ok) {
        if (now.status === 401) await rejected(deps, target.connection);
        return { ok: false, error: now.error };
      }
      const resolved = await resolveTypeStates(ctx, now.item.type, now.item.state);
      const wantDone = isDone(status);
      if (resolved.category && isAzureDevopsDoneCategory(resolved.category) === wantDone) {
        return { ok: true };
      }
      const nextState = wantDone ? resolved.doneState : resolved.reopenState;
      if (!nextState) {
        console.warn(
          `[integrations] no Azure DevOps ${wantDone ? "done" : "reopen"} state for work item #${ctx.workItemId}; left as ${JSON.stringify(now.item.state)}`,
        );
        return { ok: true };
      }
      if (nextState === now.item.state) return { ok: true };
      const updated = await setAzureDevopsWorkItemState({ ...call, state: nextState });
      if (!updated.ok) {
        if (updated.status === 401) await rejected(deps, target.connection);
        return { ok: false, error: updated.error };
      }
      return { ok: true };
    };
  },
  async read(deps, target, item) {
    const ctx = await contextFor(deps, target, item);
    if (!ctx) return null;
    const now = await getAzureDevopsWorkItemState({
      organization: ctx.config.organization,
      project: ctx.config.project.id,
      id: ctx.workItemId,
      auth: ctx.auth,
      baseUrl: baseUrlOf(ctx.settings),
    });
    if (!now.ok) {
      if (now.status === 401) {
        await rejected(deps, target.connection);
        return null;
      }
      if (now.status === 404 || now.status === 403) return null;
      throw new AzureDevopsApiError(now.status ?? 502, { message: now.error });
    }
    const resolved = await resolveTypeStates(ctx, now.item.type, now.item.state);
    if (!resolved.category) return null;
    return azureDevopsSide(resolved.category);
  },
};

/** After a triage change: move each Azure DevOps work item `issue` was filed as (`pushStatus`). Never throws. */
export function pushStatusToAzureDevops(deps: Deps, before: IssueStatus, issue: IssueRecord): Promise<void> {
  return pushStatus(deps, azureDevopsSync, before, issue);
}

/**
 * An Azure DevOps work item Tellfix filed changed `System.State`: fetch the
 * live state and move the Tellfix report across open and done when needed
 * (`pullStatus`). Scoped to `event.destination` so work item ids never collide
 * across organizations.
 */
export async function pullStatusFromAzureDevops(
  deps: Deps,
  event: { destination: DestinationRecord & { provider: "azure-devops" }; workItemId: number; htmlUrl?: string },
): Promise<IssueStatusMove | null> {
  const settings = deps.integrations.azureDevops;
  const integrations = deps.store.integrations;
  if (!settings || !integrations) return null;
  const { destination, workItemId } = event;
  const base = baseUrlOf(settings);
  const org = encodeURIComponent(destination.config.organization);
  const urls = [
    ...(event.htmlUrl ? [event.htmlUrl] : []),
    `${base}/${org}/${encodeURIComponent(destination.config.project.name)}/_workitems/edit/${workItemId}`,
    `${base}/${org}/${encodeURIComponent(destination.config.project.id)}/_workitems/edit/${workItemId}`,
  ];
  const from = (_conn: ConnectionRecord, dest: DestinationRecord) => dest.id === destination.id;
  // Prefer matching by URL (scoped to org + project); fall back to externalId for deliveries without a matching URL.
  let matchedByUrl = false;
  for (const url of new Set(urls)) {
    const delivery = await integrations.findSentDelivery("azure-devops", url);
    if (delivery?.destinationId === destination.id) {
      matchedByUrl = true;
      break;
    }
  }
  return pullStatus(
    deps,
    azureDevopsSync,
    matchedByUrl ? { externalUrls: urls, from } : { externalId: String(workItemId), from },
  );
}
