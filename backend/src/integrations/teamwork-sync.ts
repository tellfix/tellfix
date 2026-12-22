import {
  TeamworkApiError,
  getTeamworkTask,
  setTeamworkTaskDone,
  teamworkTaskIdOf,
  type TeamworkTaskRef,
} from "@tellfix/integrations";
import type { IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import { isDone, pullStatus, type SentItem, type StatusSync, type SyncTarget } from "./status-sync.ts";
import { isTeamworkId, markRejected, teamworkGrant } from "./teamwork.ts";
import { reportUnreadableToken } from "./tokens.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with Teamwork, on the rules in status-sync.ts. A
// Teamwork task is done when it is completed. Resolving or closing a report
// completes its task; reopening it reopens the task (`uncomplete`), neither
// firing webhooks. A task completed in Teamwork resolves its report; one
// reopened reopens it. The task is found again by its id, which deliver()
// keeps; only a delivery without one falls back to the task page it links,
// on the connection's site.

/** The task, as the connection's token, or null (logged) when it can't be
 *  had: no task id, a token that won't open, or one already refused. */
async function opened(
  deps: Deps,
  target: SyncTarget,
  { externalId, externalUrl }: SentItem,
): Promise<{ ref: TeamworkTaskRef; taskId: string; integrations: NonNullable<Deps["store"]["integrations"]> } | null> {
  const settings = deps.integrations.teamwork;
  const { destination, connection } = target;
  const integrations = deps.store.integrations;
  if (!settings || !integrations || destination.provider !== "teamwork" || connection.status === "needs_reauth")
    return null;
  try {
    const grant = await teamworkGrant(settings, connection);
    // By the task's id, whatever address its page was linked with.
    const taskId =
      externalId && isTeamworkId(externalId)
        ? externalId
        : externalUrl
          ? teamworkTaskIdOf(externalUrl, grant.apiBase)
          : undefined;
    if (!taskId) return null;
    return { ref: { token: grant.token, apiBase: grant.apiBase }, taskId, integrations };
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(connection, err);
      return null;
    }
    if (err instanceof TeamworkApiError && err.status === 401) {
      console.error(`[integrations] ${err.message}`);
      await markRejected(integrations, connection);
      return null;
    }
    throw err;
  }
}

export const teamworkSync: StatusSync = {
  provider: "teamwork",
  available: (deps) => deps.integrations.configured("teamwork"),
  async setter(deps, target, item) {
    let found;
    try {
      found = await opened(deps, target, item);
    } catch (err) {
      console.error(
        `[integrations] could not get a Teamwork token to sync ${item.externalUrl}:`,
        err instanceof Error ? err.message : err,
      );
      return null;
    }
    if (!found) return null;
    const { ref, taskId, integrations } = found;
    return async (status: IssueStatus) => {
      const now = await getTeamworkTask(ref, taskId);
      if (!now.ok) {
        if (now.status === 401) await markRejected(integrations, target.connection);
        return { ok: false, error: now.error };
      }
      const set = await setTeamworkTaskDone(ref, now.task, isDone(status));
      if (!set.ok && set.status === 401) await markRejected(integrations, target.connection);
      return set.ok ? { ok: true } : { ok: false, error: set.error };
    };
  },
  async read(deps, target, item) {
    const found = await opened(deps, target, item);
    if (!found) return null;
    const now = await getTeamworkTask(found.ref, found.taskId);
    if (now.ok) return now.task.done ? { done: true, at: now.task.completedAt } : { done: false };
    // Sending the event again won't bring back a token or a deleted task.
    if (now.status === 401) {
      await markRejected(found.integrations, target.connection);
      return null;
    }
    // A task deleted or out of reach stays so: a 500 would only have
    // Teamwork retry, and then turn the webhook off.
    if (now.status !== undefined && now.status >= 400 && now.status < 500 && now.status !== 429) return null;
    throw new Error(`could not read Teamwork task ${found.taskId}: ${now.error}`);
  },
};

/** A task Tellfix filed was completed or reopened, as a webhook of
 *  `connectionId` on `destinationId` says: move its report to the side the
 *  task is on now, read back from Teamwork (`pullStatus`). Returns the
 *  report it moved, or null. Throws when the store or Teamwork fails, so
 *  the route answers 500. */
export function pullStatusFromTeamwork(
  deps: Deps,
  event: { connectionId: string; destinationId: string; taskId: string },
): Promise<IssueStatusMove | null> {
  // By the task's id, which deliver() keeps, not its page's address: a task
  // filed under another site address still counts.
  return pullStatus(deps, teamworkSync, {
    externalId: event.taskId,
    destinationId: event.destinationId,
    from: (conn) => conn.id === event.connectionId,
  });
}
