import {
  ClickupApiError,
  getClickupTask,
  isClickupDoneStatus,
  parseClickupTaskUrl,
  setClickupTaskStatus,
  type ClickupTaskNow,
  type ClickupTaskRef,
} from "@tellfix/integrations";
import type { ClickupDestinationConfig, IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import { apiUrlOf, clickupCatalogFor } from "./clickup.ts";
import { isDone, pullStatus, type SentItem, type StatusSync, type SyncTarget } from "./status-sync.ts";
import { openToken, reportUnreadableToken } from "./tokens.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with ClickUp, on the rules in status-sync.ts. A task
// is done when its status is of type closed or done, whatever it is called.
// Resolving or closing a report moves its task to the destination's done
// status; reopening it moves it back to the status new tasks start in (or
// the list's first). A task already on the side the report asks for is left
// where it is. A task moved to another list goes to that list's first closed
// status, or its first open one.

interface Opened {
  ref: ClickupTaskRef;
  config: ClickupDestinationConfig;
}

/** The task, as the connection's token, or null (logged) when it can't be:
 *  a stored token that won't open. */
async function opened(deps: Deps, target: SyncTarget, { externalUrl }: SentItem): Promise<Opened | null> {
  const settings = deps.integrations.clickup;
  const { destination, connection } = target;
  if (!settings || destination.provider !== "clickup" || connection.status === "needs_reauth") return null;
  const taskId = externalUrl === null ? null : parseClickupTaskUrl(externalUrl);
  if (taskId === null) return null;
  let token: string;
  try {
    token = await openToken(settings.encryptionKey, connection);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    reportUnreadableToken(connection, err);
    return null;
  }
  return { ref: { taskId, token, apiUrl: apiUrlOf(settings) }, config: destination.config };
}

/** A 401: the token was revoked. Marks the connection, unless it has been
 *  given a new token since. */
async function rejected(deps: Deps, conn: ConnectionRecord): Promise<void> {
  try {
    await deps.store.integrations?.setConnectionStatus(conn.id, "needs_reauth", { credentials: conn.credentials });
  } catch (err) {
    console.error(`[integrations] could not mark connection ${conn.id} as needing a new token:`, err);
  }
}

/** The status a task moves to so it is done (or not). */
async function statusFor(deps: Deps, o: Opened, task: ClickupTaskNow, done: boolean): Promise<string | null> {
  const sameList = task.listId === o.config.list.id;
  if (sameList && done) return o.config.doneStatus;
  if (sameList && !done && o.config.status) return o.config.status;
  const settings = deps.integrations.clickup;
  if (!settings) return null;
  const { statuses } = await clickupCatalogFor(settings, o.ref.token).list(task.listId);
  if (done)
    return (
      (statuses.find((s) => s.type === "closed") ?? statuses.find((s) => isClickupDoneStatus(s.type)))?.name ?? null
    );
  return (statuses.find((s) => s.type === "open") ?? statuses.find((s) => !isClickupDoneStatus(s.type)))?.name ?? null;
}

export const clickupSync: StatusSync = {
  provider: "clickup",
  available: (deps) => deps.integrations.configured("clickup"),
  async setter(deps, target, item) {
    const o = await opened(deps, target, item);
    if (!o) return null;
    return async (status: IssueStatus) => {
      const now = await getClickupTask(o.ref);
      if (!now.ok) {
        if (now.status === 401) await rejected(deps, target.connection);
        return { ok: false, error: now.error };
      }
      const done = isDone(status);
      if (now.task.done === done) return { ok: true };
      let next: string | null;
      try {
        next = await statusFor(deps, o, now.task, done);
      } catch (err) {
        if (err instanceof ClickupApiError && err.status === 401) await rejected(deps, target.connection);
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      if (next === null) return { ok: false, error: `task ${o.ref.taskId}'s list has no status to move it to` };
      const moved = await setClickupTaskStatus(o.ref, next);
      if (!moved.ok && moved.status === 401) await rejected(deps, target.connection);
      return moved.ok ? { ok: true } : { ok: false, error: moved.error };
    };
  },
  async read(deps, target, item) {
    const o = await opened(deps, target, item);
    if (!o) return null;
    const now = await getClickupTask(o.ref);
    if (now.ok) return { done: now.task.done };
    // Sending the event again won't bring back a token or a deleted task.
    if (now.status === 401) {
      await rejected(deps, target.connection);
      return null;
    }
    if (now.status === 404) return null;
    throw new Error(`could not read task ${o.ref.taskId}: ${now.error}`);
  },
};

/** A task Tellfix filed changed status, as the webhook of `connectionId`
 *  says: move its report to the side the task is on now (`pullStatus`).
 *  Returns the report it moved, or null. Throws when the store or ClickUp
 *  fails, so the route answers 500. */
export function pullStatusFromClickup(
  deps: Deps,
  event: { connectionId: string; taskUrl: string },
): Promise<IssueStatusMove | null> {
  return pullStatus(deps, clickupSync, {
    externalUrls: [event.taskUrl],
    from: (conn) => conn.id === event.connectionId,
  });
}
