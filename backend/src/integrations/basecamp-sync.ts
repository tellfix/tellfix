import {
  BasecampApiError,
  getBasecampTodo,
  parseBasecampTodoUrl,
  setBasecampTodoCompleted,
  type BasecampTodoRef,
} from "@tellfix/integrations";
import type { Deps } from "../deps.ts";
import type { SealedCredentials } from "../store/credentials.ts";
import { apiUrlOf, basecampAccess, isBasecampId } from "./basecamp.ts";
import {
  createStatusSync,
  openSyncCredentials,
  pullStatus,
  type SentItem,
  type StatusSync,
  type SyncTarget,
} from "./status-sync.ts";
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

export const basecampSync: StatusSync = createStatusSync({
  provider: "basecamp",
  open: opened,
  wrapSetterOpen: true,
  credentialsOf: (o) => o.credentials,
  fetch: (o) => getBasecampTodo(o.ref),
  toSide: (_o, now) => ({ done: now.completed }),
  write: async ({ ctx, item, done, check }) => {
    // Already on that side: nothing to send, which is also what keeps a
    // change Basecamp told us about from going back to it.
    if (item.completed === done) return { ok: true };
    return check(await setBasecampTodoCompleted(ctx.ref, done));
  },
  // Sending the event again won't bring back a token or a deleted to-do, and
  // a 500 on a permanent 4xx would only have Basecamp retry and turn off the webhook.
  readFailure: {
    permanent: "4xx",
    toError: (o, now) => new Error(`could not read to-do ${o.ref.todoId}: ${now.error}`),
  },
});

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
