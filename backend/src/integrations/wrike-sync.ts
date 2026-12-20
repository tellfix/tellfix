import {
  getWrikeTask,
  getWrikeTaskByPermalink,
  setWrikeTaskDone,
  WrikeApiError,
  wrikeDone,
  type WrikeResult,
  type WrikeTaskRef,
  type WrikeTaskState,
} from "@tellfix/integrations";
import type { IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError, type SealedCredentials } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import { isDone, pullStatus, type SentItem, type StatusSync, type SyncTarget } from "./status-sync.ts";
import { reportUnreadableToken } from "./tokens.ts";
import type { IssueStatusMove } from "./webhook-events.ts";
import { isWrikeId, wrikeGrant } from "./wrike.ts";

// Two-way status sync with Wrike, on the rules in status-sync.ts. A Wrike
// task is done when its status is in the Completed or Cancelled group,
// whatever the workflow calls it. Resolving or closing a report moves its
// task to its workflow's Completed status; reopening it moves the task to
// its workflow's Active one. A task moving into or out of done in Wrike
// does the same to its report. The task is found again by its id, which
// deliver() keeps (`GET /tasks/<id>`); only a delivery without one falls
// back to the permalink it links (`GET /tasks?permalink=`).

interface Opened {
  ref: WrikeTaskRef;
  spaceId: string;
  /** Reads the task where it is now. */
  task: () => Promise<WrikeResult<{ task: WrikeTaskState }>>;
  /** What the logs name it by. */
  where: string;
  /** The sealed credentials the token came from: what a 401 marks. */
  credentials: SealedCredentials | null;
}

/** The connection's token (refreshed if it must be), or null (logged) when
 *  it can't be had: a token that won't open, or one Wrike refused, which
 *  marks the connection. A token endpoint that can't be reached throws. */
async function opened(deps: Deps, target: SyncTarget, { externalId, externalUrl }: SentItem): Promise<Opened | null> {
  const settings = deps.integrations.wrike;
  const { destination, connection } = target;
  const integrations = deps.store.integrations;
  if (!settings || !integrations || destination.provider !== "wrike" || connection.status === "needs_reauth")
    return null;
  // By the task's id, whatever address its permalink was made with.
  const taskId = externalId && isWrikeId(externalId) ? externalId : null;
  if (!taskId && externalUrl === null) return null;
  try {
    const grant = await wrikeGrant(settings, integrations, deps.options.publicUrl, connection);
    const ref: WrikeTaskRef = { token: grant.token, apiBase: grant.apiBase };
    return {
      ref,
      spaceId: destination.config.space.id,
      task: () => (taskId ? getWrikeTask(ref, taskId) : getWrikeTaskByPermalink(ref, externalUrl ?? "")),
      where: taskId ?? externalUrl ?? "",
      credentials: grant.credentials ?? connection.credentials,
    };
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(connection, err);
      return null;
    }
    if (err instanceof WrikeApiError && err.status === 401) {
      console.error(`[integrations] ${err.message}`);
      await rejected(deps, connection, connection.credentials);
      return null;
    }
    throw err;
  }
}

/** A 401: the token was revoked. Marks the connection, unless it has been
 *  given a new token since `credentials`. */
async function rejected(deps: Deps, conn: ConnectionRecord, credentials: SealedCredentials | null): Promise<void> {
  try {
    await deps.store.integrations?.setConnectionStatus(conn.id, "needs_reauth", { credentials });
  } catch (err) {
    console.error(`[integrations] could not mark connection ${conn.id} as needing a new token:`, err);
  }
}

export const wrikeSync: StatusSync = {
  provider: "wrike",
  available: (deps) => deps.integrations.configured("wrike"),
  async setter(deps, target, item) {
    let found: Opened | null;
    try {
      found = await opened(deps, target, item);
    } catch (err) {
      console.error(
        `[integrations] could not get a Wrike token to sync ${item.externalUrl}:`,
        err instanceof Error ? err.message : err,
      );
      return null;
    }
    if (!found) return null;
    const { ref, spaceId, task, credentials } = found;
    return async (status: IssueStatus) => {
      const now = await task();
      if (!now.ok) {
        if (now.status === 401) await rejected(deps, target.connection, credentials);
        return { ok: false, error: now.error };
      }
      const set = await setWrikeTaskDone(ref, now.task, isDone(status), spaceId);
      if (!set.ok && set.status === 401) await rejected(deps, target.connection, credentials);
      return set.ok ? { ok: true } : { ok: false, error: set.error };
    };
  },
  async read(deps, target, item) {
    const found = await opened(deps, target, item);
    if (!found) return null;
    const now = await found.task();
    if (now.ok) return { done: wrikeDone(now.task.status) };
    // Sending the event again won't bring back a token or a deleted task.
    if (now.status === 401) {
      await rejected(deps, target.connection, found.credentials);
      return null;
    }
    // A task deleted or out of reach stays so: a 500 would only have Wrike
    // retry, and then suspend the webhook.
    if (now.status !== undefined && now.status >= 400 && now.status < 500 && now.status !== 429) return null;
    throw new Error(`could not read Wrike task ${found.where}: ${now.error}`);
  },
};

/** A task Tellfix filed changed status, as a webhook of `connectionId` on
 *  `destinationId` says: move its report to the side the task is on now,
 *  read back from Wrike (`pullStatus`). Returns the report it moved, or
 *  null. Throws when the store or Wrike fails, so the route answers 500. */
export function pullStatusFromWrike(
  deps: Deps,
  event: { connectionId: string; destinationId: string; taskId: string },
): Promise<IssueStatusMove | null> {
  // By the task's id, which deliver() keeps, not its permalink: a task filed
  // under another address still counts.
  return pullStatus(deps, wrikeSync, {
    externalId: event.taskId,
    destinationId: event.destinationId,
    from: (conn) => conn.id === event.connectionId,
  });
}
