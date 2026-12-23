import {
  AsanaApiError,
  getAsanaTask,
  parseAsanaTaskUrl,
  setAsanaTaskCompleted,
  type AsanaTaskRef,
} from "@tellfix/integrations";
import type { IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import type { SealedCredentials } from "../store/credentials.ts";
import type { DeliveryRecord } from "../store/types.ts";
import { apiUrlOf, asanaAccess } from "./asana.ts";
import {
  handleReadFailure,
  isDone,
  openForSetter,
  openSyncCredentials,
  pullStatus,
  type SentItem,
  type StatusSync,
  type SyncTarget,
} from "./status-sync.ts";
import { markConnectionRejected } from "./tokens.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with Asana, on the rules in status-sync.ts. An Asana
// task is done when it is marked complete. Resolving or closing a report
// marks its task complete; reopening it marks the task incomplete. A task
// marked complete resolves its report; one marked incomplete reopens it.

interface Opened {
  ref: AsanaTaskRef;
  /** The sealed credentials the token came from: what a 401 marks. */
  credentials: SealedCredentials | null;
}

/** The task, as the connection's token (refreshed if it must be), or null
 *  (logged) when it can't be: a token that won't open, or one Asana refused,
 *  which marks the connection. A token endpoint that can't be reached
 *  throws. */
async function opened(deps: Deps, target: SyncTarget, { externalUrl }: SentItem): Promise<Opened | null> {
  const settings = deps.integrations.asana;
  const { destination, connection } = target;
  const integrations = deps.store.integrations;
  if (!settings || !integrations || destination.provider !== "asana" || connection.status === "needs_reauth")
    return null;
  const taskId = externalUrl === null ? null : parseAsanaTaskUrl(externalUrl);
  if (taskId === null) return null;
  return openSyncCredentials(
    deps,
    connection,
    async () => {
      const access = await asanaAccess(settings, integrations, deps.options.publicUrl, connection);
      return { ref: { taskId, token: access.token, apiUrl: apiUrlOf(settings) }, credentials: access.credentials };
    },
    (err) => err instanceof AsanaApiError && err.status === 401,
  );
}

export const asanaSync: StatusSync = {
  provider: "asana",
  available: (deps) => deps.integrations.configured("asana"),
  async setter(deps, target, item) {
    const o = await openForSetter("asana", item, () => opened(deps, target, item));
    if (!o) return null;
    const { ref: task, credentials } = o;
    return async (status: IssueStatus) => {
      const now = await getAsanaTask(task);
      if (!now.ok) {
        if (now.status === 401) await markConnectionRejected(deps.store.integrations, target.connection, credentials);
        return { ok: false, error: now.error };
      }
      const done = isDone(status);
      if (now.completed === done) return { ok: true };
      const set = await setAsanaTaskCompleted(task, done);
      if (!set.ok && set.status === 401)
        await markConnectionRejected(deps.store.integrations, target.connection, credentials);
      return set.ok ? { ok: true } : { ok: false, error: set.error };
    };
  },
  async read(deps, target, item) {
    const o = await opened(deps, target, item);
    if (!o) return null;
    const ref = o.ref;
    const now = await getAsanaTask(ref);
    if (now.ok) return { done: now.completed };
    // Sending the event again won't bring back a token or a deleted task, and a
    // 500 on a permanent 4xx would only have Asana retry and delete the webhook.
    return handleReadFailure(deps, target.connection, now, {
      credentials: o.credentials,
      permanent: "4xx",
      toError: () => new Error(`could not read task ${ref.taskId}: ${now.error}`),
    });
  },
};

/** A task Tellfix filed was marked complete or incomplete, as the webhook
 *  of `connectionId` says: move its report to the side the task is on now
 *  (`pullStatus`). Returns the report it moved, or null. Throws when the
 *  store or Asana fails, so the route answers 500. */
export function pullStatusFromAsana(
  deps: Deps,
  event: { connectionId: string; target?: SyncTarget } & ({ taskUrl: string } | { delivery: DeliveryRecord }),
): Promise<IssueStatusMove | null> {
  return pullStatus(deps, asanaSync, {
    ...("delivery" in event ? { delivery: event.delivery } : { externalUrls: [event.taskUrl] }),
    ...(event.target && { target: event.target }),
    from: (conn) => conn.id === event.connectionId,
  });
}
