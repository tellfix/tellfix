import {
  BasecampApiError,
  getBasecampTodo,
  parseBasecampTodoUrl,
  setBasecampTodoCompleted,
  type BasecampTodoRef,
} from "@tellfix/integrations";
import type { IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import type { SealedCredentials } from "../store/credentials.ts";
import { apiUrlOf, basecampAccess, isBasecampId } from "./basecamp.ts";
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
async function opened(deps: Deps, target: SyncTarget, { externalId, externalUrl }: SentItem): Promise<Opened | null> {
  const settings = deps.integrations.basecamp;
  const { destination, connection } = target;
  const integrations = deps.store.integrations;
  if (!settings || !integrations || destination.provider !== "basecamp" || connection.status === "needs_reauth")
    return null;
  // By the to-do's id, whatever address its link was made with; the account
  // from the link (the one it was filed in), else the destination's.
  const linked = externalUrl === null ? null : parseBasecampTodoUrl(externalUrl);
  const todoId = externalId && isBasecampId(externalId) ? externalId : linked?.todoId;
  if (!todoId) return null;
  const accountId = linked?.accountId ?? destination.config.account.id;
  return openSyncCredentials(
    deps,
    connection,
    async () => {
      const access = await basecampAccess(settings, integrations, deps.options.publicUrl, connection);
      return {
        ref: { accountId, todoId, token: access.token, apiUrl: apiUrlOf(settings) },
        credentials: access.credentials,
      };
    },
    (err) => err instanceof BasecampApiError && err.status === 401,
  );
}

export const basecampSync: StatusSync = {
  provider: "basecamp",
  available: (deps) => deps.integrations.configured("basecamp"),
  async setter(deps, target, item) {
    const o = await openForSetter("basecamp", item, () => opened(deps, target, item));
    if (!o) return null;
    const { ref: todo, credentials } = o;
    return async (status: IssueStatus) => {
      const now = await getBasecampTodo(todo);
      if (!now.ok) {
        if (now.status === 401) await markConnectionRejected(deps.store.integrations, target.connection, credentials);
        return { ok: false, error: now.error };
      }
      const done = isDone(status);
      // Already on that side: nothing to send, which is also what keeps a
      // change Basecamp told us about from going back to it.
      if (now.completed === done) return { ok: true };
      const set = await setBasecampTodoCompleted(todo, done);
      if (!set.ok && set.status === 401)
        await markConnectionRejected(deps.store.integrations, target.connection, credentials);
      return set.ok ? { ok: true } : { ok: false, error: set.error };
    };
  },
  async read(deps, target, item) {
    const o = await opened(deps, target, item);
    if (!o) return null;
    const ref = o.ref;
    const now = await getBasecampTodo(ref);
    if (now.ok) return { done: now.completed };
    // Sending the event again won't bring back a token or a deleted to-do, and
    // a 500 on a permanent 4xx would only have Basecamp retry and turn off the webhook.
    return handleReadFailure(deps, target.connection, now, {
      credentials: o.credentials,
      permanent: "4xx",
      toError: () => new Error(`could not read to-do ${ref.todoId}: ${now.error}`),
    });
  },
};

/** A to-do Tellfix filed was completed or uncompleted, as the webhook of
 *  `connectionId` on `destinationId` says: move its report to the side the
 *  to-do is on now, read back from Basecamp (`pullStatus`). Returns the
 *  report it moved, or null. Throws when the store or Basecamp fails, so the
 *  route answers 500. */
export function pullStatusFromBasecamp(
  deps: Deps,
  event: { connectionId: string; destinationId: string; todoId: string },
): Promise<IssueStatusMove | null> {
  // By the to-do's id, which deliver() keeps, not a link rebuilt from the
  // deployment's settings: a to-do filed under another address still counts.
  return pullStatus(deps, basecampSync, {
    externalId: event.todoId,
    destinationId: event.destinationId,
    from: (conn) => conn.id === event.connectionId,
  });
}
