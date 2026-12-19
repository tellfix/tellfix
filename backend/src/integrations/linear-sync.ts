import { firstStateOf, getLinearIssue, setLinearIssueState, type LinearIssueNow } from "@tellfix/integrations";
import type { IssueStatus, LinearStateType, LinearWorkflowState } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import type { IssueRecord } from "../store/types.ts";
import { linearAccessToken } from "./linear.ts";
import {
  isDone,
  pullStatus,
  pushStatus,
  type SentItem,
  type StatusSync,
  type SyncTarget,
  type TrackerSide,
} from "./status-sync.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with Linear, on the rules in status-sync.ts. Resolving
// a report moves its Linear issue to the team's first completed state,
// closing it to the first canceled one, and reopening it back to the team's
// first unstarted state. A Linear issue reaching a completed state resolves
// its report, a canceled one closes it (won't fix), and leaving them reopens
// it. Deliveries name a Linear issue by its id, not its link.

const DONE_TYPES: ReadonlySet<LinearStateType> = new Set(["completed", "canceled"]);

function isLinearDone(state: LinearWorkflowState): boolean {
  return DONE_TYPES.has(state.type);
}

/** Where a report's status asks its Linear issue to go; null when the issue
 *  is already on that side, or its team has no state for it. */
export function linearStateFor(status: IssueStatus, issue: LinearIssueNow): LinearWorkflowState | null {
  if (isDone(status) === isLinearDone(issue.state)) return null;
  const types: LinearStateType[] =
    status === "resolved"
      ? ["completed"]
      : status === "closed"
        ? ["canceled", "completed"]
        : ["unstarted", "backlog", "triage"];
  return firstStateOf(issue.teamStates, types) ?? null;
}

/** The Linear issue as a side: canceled closes the report as won't fix;
 *  completed resolves it. */
function linearSide(state: LinearWorkflowState): TrackerSide {
  if (!isLinearDone(state)) return { done: false };
  return state.type === "canceled"
    ? { done: true, patch: { status: "closed", closeReason: "wont_fix" } }
    : { done: true };
}

/** How to call Linear about the issue a delivery filed, or null to leave it
 *  alone: no id, or a connection that needs reconnecting. */
function callFor(deps: Deps, target: SyncTarget, { externalId }: SentItem) {
  const settings = deps.integrations.linear;
  const store = deps.store.integrations;
  if (!settings || !store || !externalId) return null;
  if (target.destination.provider !== "linear" || target.connection.status === "needs_reauth") return null;
  return {
    issueId: externalId,
    token: () => linearAccessToken(settings, store, target.connection),
    apiUrl: settings.apiUrl,
  };
}

export const linearSync: StatusSync = {
  provider: "linear",
  available: (deps) => deps.integrations.configured("linear"),
  async setter(deps, target, item) {
    const call = callFor(deps, target, item);
    if (!call) return null;
    return async (status) => {
      try {
        const next = linearStateFor(status, await getLinearIssue(call));
        if (next) await setLinearIssueState({ ...call, stateId: next.id });
        return { ok: true };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    };
  },
  async read(deps, target, item) {
    const call = callFor(deps, target, item);
    if (!call) return null;
    return linearSide((await getLinearIssue(call)).state);
  },
};

/** After a triage change: move each Linear issue `issue` was filed as
 *  (`pushStatus`). Never throws. */
export function pushStatusToLinear(deps: Deps, before: IssueStatus, issue: IssueRecord): Promise<void> {
  return pushStatus(deps, linearSync, before, issue);
}

/**
 * A Linear issue changed state: move the report it was filed for to the side
 * the issue is on now, when its destination still syncs and the event came
 * from the workspace it was filed in (`pullStatus`). Returns the report's
 * status before and the report after when it moved, for the other trackers
 * and its `issue.status_changed` webhooks; null when nothing changed. Throws
 * when the store or Linear fails, so the route answers 500 and Linear sends
 * it again.
 */
export function pullStatusFromLinear(
  deps: Deps,
  event: { organizationId: string; issueId: string },
): Promise<IssueStatusMove | null> {
  return pullStatus(deps, linearSync, {
    externalId: event.issueId,
    from: (conn) => conn.externalId === event.organizationId,
  });
}
