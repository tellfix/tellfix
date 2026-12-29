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
import type { Deps } from "../deps.ts";
import type { SealedCredentials } from "../store/credentials.ts";
import type { DeliveryRecord } from "../store/types.ts";
import {
  createStatusSync,
  openSyncCredentials,
  pullStatus,
  type SentItem,
  type StatusSync,
  type SyncTarget,
} from "./status-sync.ts";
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
  return openSyncCredentials(
    deps,
    connection,
    async () => {
      const grant = await wrikeGrant(settings, integrations, deps.options.publicUrl, connection);
      const ref: WrikeTaskRef = { token: grant.token, apiBase: grant.apiBase };
      return {
        ref,
        spaceId: destination.config.space.id,
        task: () => (taskId ? getWrikeTask(ref, taskId) : getWrikeTaskByPermalink(ref, externalUrl ?? "")),
        where: taskId ?? externalUrl ?? "",
        credentials: grant.credentials ?? connection.credentials,
      };
    },
    (err) => err instanceof WrikeApiError && err.status === 401,
  );
}

export const wrikeSync: StatusSync = createStatusSync({
  provider: "wrike",
  open: opened,
  wrapSetterOpen: true,
  credentialsOf: (found) => found.credentials,
  fetch: (found) => found.task(),
  toSide: (_found, now) => ({ done: wrikeDone(now.task.status) }),
  write: async ({ ctx, item, done, check }) => check(await setWrikeTaskDone(ctx.ref, item.task, done, ctx.spaceId)),
  // Sending the event again won't bring back a token or a deleted task, and a
  // 500 on a permanent 4xx would only have Wrike retry and suspend the webhook.
  readFailure: {
    permanent: "4xx",
    toError: (found, now) => new Error(`could not read Wrike task ${found.where}: ${now.error}`),
  },
});

/** A task Tellfix filed changed status, as a webhook of `connectionId` on
 *  `destinationId` says: move its report to the side the task is on now,
 *  read back from Wrike (`pullStatus`). Returns the report it moved, or
 *  null. Throws when the store or Wrike fails, so the route answers 500. */
export function pullStatusFromWrike(
  deps: Deps,
  event: { connectionId: string; destinationId: string } & ({ taskId: string } | { delivery: DeliveryRecord }),
): Promise<IssueStatusMove | null> {
  // By the task's id, which deliver() keeps, not its permalink: a task filed
  // under another address still counts.
  return pullStatus(deps, wrikeSync, {
    ...("delivery" in event
      ? { delivery: event.delivery }
      : { externalId: event.taskId, destinationId: event.destinationId }),
    from: (conn, dest) => conn.id === event.connectionId && dest.id === event.destinationId,
  });
}
