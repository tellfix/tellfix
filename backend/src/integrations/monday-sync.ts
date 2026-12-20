import {
  getMondayItemStatus,
  MondayApiError,
  parseMondayItemUrl,
  setMondayItemStatus,
  type MondayItemRef,
} from "@tellfix/integrations";
import type { IssueStatus, MondayStatusMapping } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError, type SealedCredentials } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import { apiUrlOf, isMondayId, mondayAccess } from "./monday.ts";
import { isDone, pullStatus, type SentItem, type StatusSync, type SyncTarget } from "./status-sync.ts";
import { reportUnreadableToken } from "./tokens.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with monday.com, on the rules in status-sync.ts. An
// item is done while the destination's status column holds the label picked
// as done. Resolving or closing a report sets that label; reopening it sets
// the open label (or clears the column, without one). An item set to the
// done label resolves its report; one moved to any other label, or cleared,
// reopens it. A destination with no status column doesn't sync.

interface Opened {
  ref: MondayItemRef;
  status: MondayStatusMapping;
  /** The sealed credentials the token came from: what a 401 marks. */
  credentials: SealedCredentials | null;
}

/** The item and its status column, as the connection's token (refreshed if
 *  it must be), or null (logged) when it can't be: no status column, a token
 *  that won't open, or one monday refused, which marks the connection. A
 *  token endpoint that can't be reached throws. */
async function opened(deps: Deps, target: SyncTarget, { externalId, externalUrl }: SentItem): Promise<Opened | null> {
  const settings = deps.integrations.monday;
  const { destination, connection } = target;
  const integrations = deps.store.integrations;
  if (!settings || !integrations || destination.provider !== "monday" || connection.status === "needs_reauth")
    return null;
  const status = destination.config.status;
  // By the item's id, whatever subdomain the account had when its link was
  // made; the board from the link, or the destination's.
  const linked = externalUrl === null ? null : parseMondayItemUrl(externalUrl);
  const itemId = externalId && isMondayId(externalId) ? externalId : linked?.itemId;
  if (!status || !itemId) return null;
  const item = { itemId, boardId: linked?.boardId ?? destination.config.board.id };
  try {
    const access = await mondayAccess(settings, integrations, deps.options.publicUrl, connection);
    return {
      ref: { ...item, token: access.token, apiUrl: apiUrlOf(settings) },
      status,
      credentials: access.credentials,
    };
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(connection, err);
      return null;
    }
    if (err instanceof MondayApiError && err.status === 401) {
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

export const mondaySync: StatusSync = {
  provider: "monday",
  available: (deps) => deps.integrations.configured("monday"),
  async setter(deps, target, item) {
    let found: Opened | null;
    try {
      found = await opened(deps, target, item);
    } catch (err) {
      console.error(
        `[integrations] could not get a monday.com token to sync ${item.externalUrl}:`,
        err instanceof Error ? err.message : err,
      );
      return null;
    }
    if (!found) return null;
    const { ref, status, credentials } = found;
    return async (to: IssueStatus) => {
      const now = await getMondayItemStatus(ref, status.column.id);
      if (!now.ok) {
        if (now.status === 401) await rejected(deps, target.connection, credentials);
        return { ok: false, error: now.error };
      }
      const done = isDone(to);
      // Already on that side: nothing to send, which is also what keeps a
      // change monday told us about from going back to it.
      if ((now.labelId === status.done.id) === done) return { ok: true };
      const set = await setMondayItemStatus(ref, status.column.id, done ? status.done.id : (status.open?.id ?? null));
      if (!set.ok && set.status === 401) await rejected(deps, target.connection, credentials);
      return set.ok ? { ok: true } : { ok: false, error: set.error };
    };
  },
  async read(deps, target, item) {
    const found = await opened(deps, target, item);
    if (!found) return null;
    const now = await getMondayItemStatus(found.ref, found.status.column.id);
    if (now.ok) return { done: now.labelId === found.status.done.id };
    // Sending the event again won't bring back a token or a deleted item.
    if (now.status === 401) {
      await rejected(deps, target.connection, found.credentials);
      return null;
    }
    // An item deleted or out of reach stays so: a 500 would only have monday retry for half an hour.
    if (now.status !== undefined && now.status >= 400 && now.status < 500 && now.status !== 429) return null;
    throw new Error(`could not read item ${found.ref.itemId}: ${now.error}`);
  },
};

/** An item Tellfix filed had its status changed, as the webhook of
 *  `connectionId` on `destinationId` says: move its report to the side the
 *  item is on now (`pullStatus`). Returns the report it moved, or null.
 *  Throws when the store or monday fails, so the route answers 500. */
export function pullStatusFromMonday(
  deps: Deps,
  event: { connectionId: string; destinationId: string; itemId: string },
): Promise<IssueStatusMove | null> {
  // By the item's id, which deliver() keeps: a link made before the
  // account's subdomain changed still finds it.
  return pullStatus(deps, mondaySync, {
    externalId: event.itemId,
    destinationId: event.destinationId,
    from: (conn) => conn.id === event.connectionId,
  });
}
