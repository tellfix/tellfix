import {
  BasecampApiError,
  getBasecampTodo,
  parseBasecampTodoUrl,
  setBasecampTodoCompleted,
  type BasecampTodoRef,
} from "@tellfix/integrations";
import type { IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError, type SealedCredentials } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import { apiUrlOf, basecampAccess } from "./basecamp.ts";
import { isDone, pullStatus, type SentItem, type StatusSync, type SyncTarget } from "./status-sync.ts";
import { reportUnreadableToken } from "./tokens.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with Basecamp, on the rules in status-sync.ts. A
// Basecamp to-do is done when it is completed. Resolving or closing a report
// completes its to-do; reopening it uncompletes the to-do. A to-do completed
// in Basecamp resolves its report; one uncompleted reopens it.

interface Opened {
  ref: BasecampTodoRef;
  /** The sealed credentials the token came from: what a 401 marks. */
  credentials: SealedCredentials | null;
}

/** The to-do, as the connection's token (refreshed if it must be), or null
 *  (logged) when it can't be: a token that won't open, or one Launchpad
 *  refused, which marks the connection. A token endpoint that can't be
 *  reached throws. */
async function opened(deps: Deps, target: SyncTarget, { externalUrl }: SentItem): Promise<Opened | null> {
  const settings = deps.integrations.basecamp;
  const { destination, connection } = target;
  const integrations = deps.store.integrations;
  if (!settings || !integrations || destination.provider !== "basecamp" || connection.status === "needs_reauth") return null;
  const todo = externalUrl === null ? null : parseBasecampTodoUrl(externalUrl);
  if (todo === null) return null;
  try {
    const access = await basecampAccess(settings, integrations, deps.options.publicUrl, connection);
    return {
      ref: { accountId: todo.accountId, todoId: todo.todoId, token: access.token, apiUrl: apiUrlOf(settings) },
      credentials: access.credentials,
    };
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(connection, err);
      return null;
    }
    if (err instanceof BasecampApiError && err.status === 401) {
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

export const basecampSync: StatusSync = {
  provider: "basecamp",
  available: (deps) => deps.integrations.configured("basecamp"),
  async setter(deps, target, item) {
    let o: Opened | null;
    try {
      o = await opened(deps, target, item);
    } catch (err) {
      console.error(`[integrations] could not get a Basecamp token to sync ${item.externalUrl}:`, err instanceof Error ? err.message : err);
      return null;
    }
    if (!o) return null;
    const { ref: todo, credentials } = o;
    return async (status: IssueStatus) => {
      const now = await getBasecampTodo(todo);
      if (!now.ok) {
        if (now.status === 401) await rejected(deps, target.connection, credentials);
        return { ok: false, error: now.error };
      }
      const done = isDone(status);
      if (now.completed === done) return { ok: true };
      const set = await setBasecampTodoCompleted(todo, done);
      if (!set.ok && set.status === 401) await rejected(deps, target.connection, credentials);
      return set.ok ? { ok: true } : { ok: false, error: set.error };
    };
  },
  async read(deps, target, item) {
    const o = await opened(deps, target, item);
    if (!o) return null;
    const ref = o.ref;
    const now = await getBasecampTodo(ref);
    if (now.ok) return { done: now.completed };
    // Sending the event again won't bring back a token or a deleted to-do.
    if (now.status === 401) {
      await rejected(deps, target.connection, o.credentials);
      return null;
    }
    // A to-do trashed, deleted or out of reach stays so: a 500 would only
    // have Basecamp retry, and then turn the project's webhook off.
    if (now.status !== undefined && now.status >= 400 && now.status < 500 && now.status !== 429) return null;
    throw new Error(`could not read to-do ${ref.todoId}: ${now.error}`);
  },
};

/** A to-do Tellfix filed was completed or uncompleted, as the webhook of
 *  `connectionId` says: move its report to the side the to-do is on now
 *  (`pullStatus`). Returns the report it moved, or null. Throws when the
 *  store or Basecamp fails, so the route answers 500. */
export function pullStatusFromBasecamp(
  deps: Deps,
  event: { connectionId: string; todoUrl: string },
): Promise<IssueStatusMove | null> {
  return pullStatus(deps, basecampSync, {
    externalUrls: [event.todoUrl],
    from: (conn) => conn.id === event.connectionId,
  });
}
