import {
  AsanaApiError,
  getAsanaTask,
  parseAsanaTaskUrl,
  setAsanaTaskCompleted,
  type AsanaTaskRef,
} from "@tellfix/integrations";
import type { IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError, type SealedCredentials } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import { apiUrlOf, asanaAccess } from "./asana.ts";
import { isDone, pullStatus, type SentItem, type StatusSync, type SyncTarget } from "./status-sync.ts";
import { reportUnreadableToken } from "./tokens.ts";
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
  try {
    const access = await asanaAccess(settings, integrations, deps.options.publicUrl, connection);
    return { ref: { taskId, token: access.token, apiUrl: apiUrlOf(settings) }, credentials: access.credentials };
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(connection, err);
      return null;
    }
    if (err instanceof AsanaApiError && err.status === 401) {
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

export const asanaSync: StatusSync = {
  provider: "asana",
  available: (deps) => deps.integrations.configured("asana"),
  async setter(deps, target, item) {
    let o: Opened | null;
    try {
      o = await opened(deps, target, item);
    } catch (err) {
      console.error(
        `[integrations] could not get an Asana token to sync ${item.externalUrl}:`,
        err instanceof Error ? err.message : err,
      );
      return null;
    }
    if (!o) return null;
    const { ref: task, credentials } = o;
    return async (status: IssueStatus) => {
      const now = await getAsanaTask(task);
      if (!now.ok) {
        if (now.status === 401) await rejected(deps, target.connection, credentials);
        return { ok: false, error: now.error };
      }
      const done = isDone(status);
      if (now.completed === done) return { ok: true };
      const set = await setAsanaTaskCompleted(task, done);
      if (!set.ok && set.status === 401) await rejected(deps, target.connection, credentials);
      return set.ok ? { ok: true } : { ok: false, error: set.error };
    };
  },
  async read(deps, target, item) {
    const o = await opened(deps, target, item);
    if (!o) return null;
    const ref = o.ref;
    const now = await getAsanaTask(ref);
    if (now.ok) return { done: now.completed };
    // Sending the event again won't bring back a token or a deleted task.
    if (now.status === 401) {
      await rejected(deps, target.connection, o.credentials);
      return null;
    }
    // A task gone private, deleted or otherwise out of reach stays so: a 500
    // would only have Asana retry, and then delete the project's webhook.
    if (now.status !== undefined && now.status >= 400 && now.status < 500 && now.status !== 429) return null;
    throw new Error(`could not read task ${ref.taskId}: ${now.error}`);
  },
};

/** A task Tellfix filed was marked complete or incomplete, as the webhook
 *  of `connectionId` says: move its report to the side the task is on now
 *  (`pullStatus`). Returns the report it moved, or null. Throws when the
 *  store or Asana fails, so the route answers 500. */
export function pullStatusFromAsana(
  deps: Deps,
  event: { connectionId: string; taskUrl: string },
): Promise<IssueStatusMove | null> {
  return pullStatus(deps, asanaSync, {
    externalUrls: [event.taskUrl],
    from: (conn) => conn.id === event.connectionId,
  });
}
