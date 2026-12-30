import {
  AzureDevopsApiError,
  getAzureDevopsWorkItemState,
  isAzureDevopsDoneCategory,
  pickAzureDevopsSyncStates,
  setAzureDevopsWorkItemState,
  type AzureDevopsAuth,
} from "@tellfix/integrations";
import type { AzureDevopsDestinationConfig, AzureDevopsStateCategory } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import type { DestinationRecord } from "../store/types.ts";
import { authFor, baseUrlOf, catalogFor, type AzureDevopsSettings } from "./azure-devops.ts";
import {
  createStatusSync,
  openSyncCredentials,
  pullStatus,
  type SentItem,
  type StatusSync,
  type SyncTarget,
  type TrackerSide,
} from "./status-sync.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with Azure DevOps, on the rules in status-sync.ts.
// Azure DevOps processes (Basic, Agile, Scrum, CMMI, and custom inherited)
// name states differently, so sync maps states by Azure DevOps state category:
// Proposed / InProgress are open; Resolved / Completed / Removed are done.

/** Extracts the numeric work item id from a delivery's externalId or URL. */
function parseAzureDevopsWorkItemId(item: SentItem): number | null {
  if (item.externalId && /^\d+$/.test(item.externalId)) return Number(item.externalId);
  if (item.externalUrl) {
    const match = /\/_workitems\/edit\/(\d+)(?:[/?#]|$)/.exec(item.externalUrl);
    if (match?.[1]) return Number(match[1]);
  }
  return null;
}

/** Converts an Azure DevOps state category into a Tellfix sync side. */
function azureDevopsSide(category: AzureDevopsStateCategory): TrackerSide {
  if (!isAzureDevopsDoneCategory(category)) return { done: false };
  if (category === "Removed") return { done: true, patch: { status: "closed", closeReason: "wont_fix" } };
  return { done: true };
}

interface AdoSyncContext {
  settings: AzureDevopsSettings;
  config: AzureDevopsDestinationConfig;
  auth: AzureDevopsAuth;
  workItemId: number;
  call: { organization: string; project: string; id: number; auth: AzureDevopsAuth; baseUrl: string };
}

async function contextFor(deps: Deps, target: SyncTarget, item: SentItem): Promise<AdoSyncContext | null> {
  const settings = deps.integrations.azureDevops;
  const { destination, connection } = target;
  if (!settings || destination.provider !== "azure-devops" || connection.status === "needs_reauth") return null;
  const workItemId = parseAzureDevopsWorkItemId(item);
  if (workItemId === null) return null;
  return openSyncCredentials(deps, connection, async () => {
    const auth = await authFor(settings, connection);
    return {
      settings,
      config: destination.config,
      auth,
      workItemId,
      call: {
        organization: destination.config.organization,
        project: destination.config.project.id,
        id: workItemId,
        auth,
        baseUrl: baseUrlOf(settings),
      },
    };
  });
}

/** Looks up the state category and target done/reopen states for a work item type,
 *  using the saved config first and falling back to Azure DevOps if needed (e.g.
 *  destinations saved before two-way sync, newly added custom states, or an
 *  item someone changed to a type the destination doesn't file, whose states
 *  are its own: a Bug's are never used for a Task). */
async function resolveTypeStates(
  ctx: AdoSyncContext,
  workItemType: string | undefined,
  currentState: string,
): Promise<{ category?: AzureDevopsStateCategory; doneState?: string; reopenState?: string }> {
  const type = workItemType ?? ctx.config.bug.type;
  const match =
    type === ctx.config.bug.type ? ctx.config.bug : type === ctx.config.feature.type ? ctx.config.feature : undefined;
  const savedCategory = match?.states?.find((s) => s.name === currentState)?.category;
  const savedDone = match?.doneState;
  const savedReopen = match?.reopenState;
  if (savedCategory && savedDone && savedReopen) {
    return { category: savedCategory, doneState: savedDone, reopenState: savedReopen };
  }
  try {
    const states = await catalogFor(ctx.settings, ctx.auth).workItemTypeStates(
      ctx.config.organization,
      ctx.config.project.id,
      type,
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

export const azureDevopsSync: StatusSync = createStatusSync({
  provider: "azure-devops",
  open: contextFor,
  fetch: (ctx) => getAzureDevopsWorkItemState(ctx.call),
  toSide: async (ctx, now) => {
    const resolved = await resolveTypeStates(ctx, now.item.type, now.item.state);
    if (!resolved.category) return null;
    return azureDevopsSide(resolved.category);
  },
  write: async ({ ctx, item, done, check }) => {
    const resolved = await resolveTypeStates(ctx, item.item.type, item.item.state);
    if (resolved.category && isAzureDevopsDoneCategory(resolved.category) === done) return { ok: true };
    const nextState = done ? resolved.doneState : resolved.reopenState;
    if (!nextState) {
      console.warn(
        `[integrations] no Azure DevOps ${done ? "done" : "reopen"} state for work item #${ctx.workItemId}; left as ${JSON.stringify(item.item.state)}`,
      );
      return { ok: true };
    }
    if (nextState === item.item.state) return { ok: true };
    return check(await setAzureDevopsWorkItemState({ ...ctx.call, state: nextState }));
  },
  readFailure: {
    permanent: "403-404",
    toError: (_ctx, now) => new AzureDevopsApiError(now.status ?? 502, { message: now.error }),
  },
});

/**
 * An Azure DevOps work item Tellfix filed changed `System.State`: fetch the
 * live state and move the Tellfix report across open and done when needed
 * (`pullStatus`). Scoped to `event.destination` so work item ids never collide
 * across organizations.
 */
export async function pullStatusFromAzureDevops(
  deps: Deps,
  event: { destination: DestinationRecord & { provider: "azure-devops" }; workItemId: number },
): Promise<IssueStatusMove | null> {
  const { destination, workItemId } = event;
  // A work item's number is only unique within its organization, so the
  // delivery is looked for among this destination's alone: the same number
  // filed through another organization's destination is never it.
  return pullStatus(deps, azureDevopsSync, {
    externalId: String(workItemId),
    destinationId: destination.id,
    from: (_conn, dest) => dest.id === destination.id,
  });
}
