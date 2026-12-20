import {
  getZendeskTicket,
  isZendeskDone,
  parseZendeskTicketUrl,
  setZendeskTicketStatus,
  ZendeskApiError,
  zendeskTicketUrl,
  type ZendeskTicketRef,
} from "@tellfix/integrations";
import type { IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import { isDone, pullStatus, type SentItem, type StatusSync, type SyncTarget } from "./status-sync.ts";
import { openToken, reportUnreadableToken } from "./tokens.ts";
import type { IssueStatusMove } from "./webhook-events.ts";
import { baseUrlOf, zendeskCatalogFor } from "./zendesk.ts";

// Two-way status sync with Zendesk, on the rules in status-sync.ts. A ticket
// is done when it is solved or closed. Resolving or closing a report solves
// its ticket (assigning it to the person who connected Zendesk when nobody
// is, since Zendesk won't solve an unassigned ticket); reopening the report
// opens the ticket again. A closed ticket can't be changed in Zendesk, so a
// report reopened after its ticket closed leaves the ticket as it is, and
// says so in the log.

/** The ticket, as the connection's token, or null (logged) when it can't be:
 *  a stored token that won't open. */
async function opened(deps: Deps, target: SyncTarget, { externalUrl }: SentItem): Promise<ZendeskTicketRef | null> {
  const settings = deps.integrations.zendesk;
  const { destination, connection } = target;
  if (!settings || destination.provider !== "zendesk" || connection.status === "needs_reauth") return null;
  const ticketId = externalUrl === null ? null : parseZendeskTicketUrl(externalUrl);
  if (ticketId === null) return null;
  let token: string;
  try {
    token = await openToken(settings.encryptionKey, connection);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    reportUnreadableToken(connection, err);
    return null;
  }
  return { ticketId, token, baseUrl: baseUrlOf(settings, connection.externalId) };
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

export const zendeskSync: StatusSync = {
  provider: "zendesk",
  available: (deps) => deps.integrations.configured("zendesk"),
  async setter(deps, target, item) {
    const ref = await opened(deps, target, item);
    if (!ref) return null;
    return async (status: IssueStatus) => {
      const now = await getZendeskTicket(ref);
      if (!now.ok) {
        if (now.status === 401) await rejected(deps, target.connection);
        return { ok: false, error: now.error };
      }
      const done = isDone(status);
      if (isZendeskDone(now.ticket.status) === done) return { ok: true };
      if (now.ticket.status === "closed")
        return { ok: false, error: `ticket ${ref.ticketId} is closed, and Zendesk can't reopen a closed ticket` };
      let assigneeId: string | undefined;
      if (done && !now.ticket.assigneeId) {
        const settings = deps.integrations.zendesk;
        try {
          if (settings)
            assigneeId = (await zendeskCatalogFor(settings, target.connection.externalId, ref.token).me()).id;
        } catch (err) {
          if (err instanceof ZendeskApiError && err.status === 401) await rejected(deps, target.connection);
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      }
      const moved = await setZendeskTicketStatus(ref, {
        status: done ? "solved" : "open",
        ...(assigneeId && { assigneeId }),
      });
      if (!moved.ok && moved.status === 401) await rejected(deps, target.connection);
      return moved.ok ? { ok: true } : { ok: false, error: moved.error };
    };
  },
  async read(deps, target, item) {
    const ref = await opened(deps, target, item);
    if (!ref) return null;
    const now = await getZendeskTicket(ref);
    if (now.ok) return { done: isZendeskDone(now.ticket.status) };
    // Sending the event again won't bring back a token or a deleted ticket.
    if (now.status === 401) {
      await rejected(deps, target.connection);
      return null;
    }
    if (now.status === 404) return null;
    throw new Error(`could not read ticket ${ref.ticketId}: ${now.error}`);
  },
};

/** A ticket Tellfix filed changed status, as the webhook of `connectionId`
 *  for `projectId` says: move its report to the side the ticket is on now
 *  (`pullStatus`). Another project's ticket in the same account is left to
 *  that project's webhook. Returns the report it moved, or null. Throws when
 *  the store or Zendesk fails, so the route answers 500. */
export function pullStatusFromZendesk(
  deps: Deps,
  event: { connection: ConnectionRecord; projectId: string; ticketId: string },
): Promise<IssueStatusMove | null> {
  const settings = deps.integrations.zendesk;
  if (!settings) return Promise.resolve(null);
  return pullStatus(deps, zendeskSync, {
    externalUrls: [zendeskTicketUrl(baseUrlOf(settings, event.connection.externalId), event.ticketId)],
    from: (conn, destination) => conn.id === event.connection.id && destination.projectId === event.projectId,
  });
}
