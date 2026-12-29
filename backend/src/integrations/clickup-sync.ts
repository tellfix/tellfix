import {
  ClickupApiError,
  getClickupTask,
  isClickupDoneStatus,
  parseClickupTaskUrl,
  setClickupTaskStatus,
  type ClickupTaskNow,
  type ClickupTaskRef,
} from "@tellfix/integrations";
import type { ClickupDestinationConfig } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { apiUrlOf, clickupCatalogFor } from "./clickup.ts";
import {
  createStatusSync,
  openSyncCredentials,
  pullStatus,
  type SentItem,
  type StatusSync,
  type SyncTarget,
} from "./status-sync.ts";
import { openToken } from "./tokens.ts";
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
  const token = await openSyncCredentials(deps, connection, () => openToken(settings.encryptionKey, connection));
  if (token === null) return null;
  return { ref: { taskId, token, apiUrl: apiUrlOf(settings) }, config: destination.config };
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

export const clickupSync: StatusSync = createStatusSync({
  provider: "clickup",
  open: opened,
  fetch: (o) => getClickupTask(o.ref),
  toSide: (_o, now) => ({ done: now.task.done }),
  isRejectedError: (err) => err instanceof ClickupApiError && err.status === 401,
  write: async ({ deps, ctx, item, done, check }) => {
    if (item.task.done === done) return { ok: true };
    const next = await statusFor(deps, ctx, item.task, done);
    if (next === null) return { ok: false, error: `task ${ctx.ref.taskId}'s list has no status to move it to` };
    return check(await setClickupTaskStatus(ctx.ref, next));
  },
  // Sending the event again won't bring back a token or a deleted task.
  readFailure: {
    permanent: "404",
    toError: (o, now) => new Error(`could not read task ${o.ref.taskId}: ${now.error}`),
  },
});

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
