import {
  getTrelloCard,
  moveTrelloCard,
  parseTrelloCardUrl,
  TrelloApiError,
  trelloCardUrl,
  type TrelloCardNow,
  type TrelloCardRef,
} from "@tellfix/integrations";
import type { IssueStatus, TrelloDestinationConfig } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError, type SealedCredentials } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import {
  isDone,
  pullStatus,
  type SentItem,
  type StatusSync,
  type SyncTarget,
  type TrackerSide,
} from "./status-sync.ts";
import { reportUnreadableToken } from "./tokens.ts";
import { apiUrlOf, appUrlOf, syncs, trelloAccess } from "./trello.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with Trello, on the rules in status-sync.ts. Trello
// has no status, only lists and the archive, so a destination picks a done
// list: a card there is done, and so is an archived one. Resolving or
// closing a report moves its card to the done list; reopening it moves the
// card back to the list new cards go to, and out of the archive. A card
// moved into the done list, or archived, resolves its report; one moved out
// of the done list, or brought back from the archive, reopens it. A
// destination without a done list doesn't sync.

interface Opened {
  ref: TrelloCardRef;
  config: TrelloDestinationConfig & { doneList: { id: string } };
  /** The sealed credentials the token came from: what a 401 marks. */
  credentials: SealedCredentials | null;
}

/** The card, as the connection's token (refreshed if it must be), or null
 *  (logged) when it can't be: a token that won't open, or one Atlassian
 *  refused, which marks the connection. A token endpoint that can't be
 *  reached throws. */
async function opened(deps: Deps, target: SyncTarget, { externalUrl }: SentItem): Promise<Opened | null> {
  const settings = deps.integrations.trello;
  const { destination, connection } = target;
  const integrations = deps.store.integrations;
  if (!settings || !integrations || destination.provider !== "trello" || connection.status === "needs_reauth")
    return null;
  if (!syncs(destination.config)) return null;
  const card = externalUrl === null ? null : parseTrelloCardUrl(externalUrl);
  if (card === null) return null;
  try {
    const access = await trelloAccess(settings, integrations, connection);
    return {
      ref: { card, token: access.token, apiUrl: apiUrlOf(settings) },
      config: destination.config,
      credentials: access.credentials,
    };
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(connection, err);
      return null;
    }
    if (err instanceof TrelloApiError && err.status === 401) {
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

/** Where a card is, as far as its report cares. */
export function sideOf(card: TrelloCardNow, config: TrelloDestinationConfig): TrackerSide {
  // Archived counts as finished too. It resolves the report rather than
  // closing it: a closed report needs a reason (won't fix, duplicate...),
  // which archiving doesn't give.
  return { done: card.closed || card.listId === config.doneList?.id };
}

/** What moves a card to the side a report is on; null when it is there. */
function moveFor(card: TrelloCardNow, o: Opened, done: boolean): { listId?: string; closed?: boolean } | null {
  const side = sideOf(card, o.config);
  if (side.done === done) return null;
  if (done) return { listId: o.config.doneList.id };
  return {
    ...(card.closed && { closed: false }),
    ...(card.listId === o.config.doneList.id && { listId: o.config.list.id }),
  };
}

export const trelloSync: StatusSync = {
  provider: "trello",
  available: (deps) => deps.integrations.configured("trello"),
  async setter(deps, target, item) {
    let o: Opened | null;
    try {
      o = await opened(deps, target, item);
    } catch (err) {
      console.error(
        `[integrations] could not get a Trello token to sync ${item.externalUrl}:`,
        err instanceof Error ? err.message : err,
      );
      return null;
    }
    if (!o) return null;
    const ref = o.ref;
    return async (status: IssueStatus) => {
      const now = await getTrelloCard(ref);
      if (!now.ok) {
        if (now.status === 401) await rejected(deps, target.connection, o.credentials);
        return { ok: false, error: now.error };
      }
      // Moved to a board this destination doesn't know: left where it is.
      if (now.card.boardId !== o.config.board.id) return { ok: true };
      const move = moveFor(now.card, o, isDone(status));
      if (!move) return { ok: true };
      const moved = await moveTrelloCard(ref, move);
      if (!moved.ok && moved.status === 401) await rejected(deps, target.connection, o.credentials);
      return moved.ok ? { ok: true } : { ok: false, error: moved.error };
    };
  },
  async read(deps, target, item) {
    const o = await opened(deps, target, item);
    if (!o) return null;
    const now = await getTrelloCard(o.ref);
    if (now.ok) return now.card.boardId === o.config.board.id ? sideOf(now.card, o.config) : null;
    // Sending the event again won't bring back a token or a deleted card.
    if (now.status === 401) {
      await rejected(deps, target.connection, o.credentials);
      return null;
    }
    if (now.status === 404) return null;
    throw new Error(`could not read card ${o.ref.card}: ${now.error}`);
  },
};

/** The links a card Tellfix filed may be stored under. */
function cardUrls(deps: Deps, shortLink: string): string[] {
  const settings = deps.integrations.trello;
  return settings ? [trelloCardUrl(shortLink, appUrlOf(settings))] : [];
}

/**
 * Whether a card's webhook still has a use: `syncs` while the card's
 * destination syncs through this connection; `paused` while that destination
 * is still there but sync is off (the webhook is kept for when it comes back
 * on); `stopped` once the destination changed connection or went; and
 * `unknown` for a card no sent delivery names: one whose delivery is still
 * being recorded, a test card, or one a resend replaced. A `stopped` card's
 * webhook is answered 410, so Trello deletes it; so is an `unknown` card's
 * once it is too old to be waiting on its delivery (`staleCard`).
 */
export async function cardSync(
  deps: Deps,
  event: { connectionId: string; shortLink: string },
): Promise<"syncs" | "paused" | "stopped" | "unknown"> {
  const store = deps.store.integrations;
  if (!store) return "stopped";
  let delivery = null;
  for (const url of cardUrls(deps, event.shortLink)) delivery ??= await store.findSentDelivery("trello", url);
  if (!delivery) return "unknown";
  const issue = await deps.store.issues.get(delivery.issueId);
  if (!issue || !delivery.destinationId) return "stopped";
  // Sync off still counts here, so look the destination up directly.
  const targets = await store.deliveryTargets(issue.projectId, { includePaused: true });
  const target = targets.find((t) => t.destination.id === delivery.destinationId);
  if (!target || target.connection.id !== event.connectionId || target.destination.provider !== "trello")
    return "stopped";
  return syncs(target.destination.config) ? "syncs" : "paused";
}

/** How long a card's delivery may take to be recorded. */
const RECORDING_MS = 10 * 60_000;

/**
 * Whether a card is too old for its delivery to be still being recorded.
 * A Trello id starts with the time it was made, in seconds, as 8 hex digits.
 */
export function staleCard(cardId: string | undefined, now = Date.now()): boolean {
  if (!cardId || !/^[0-9a-f]{24}$/i.test(cardId)) return false;
  return Number.parseInt(cardId.slice(0, 8), 16) * 1000 < now - RECORDING_MS;
}

/** A card Tellfix filed moved, as a webhook of `connectionId` says: move its
 *  report to the side the card is on now (`pullStatus`). Returns the report
 *  it moved, or null. Throws when the store or Trello fails, so the route
 *  answers 500. */
export function pullStatusFromTrello(
  deps: Deps,
  event: { connectionId: string; shortLink: string },
): Promise<IssueStatusMove | null> {
  return pullStatus(deps, trelloSync, {
    externalUrls: cardUrls(deps, event.shortLink),
    from: (conn) => conn.id === event.connectionId,
  });
}
