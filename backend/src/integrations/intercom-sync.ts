import {
  getIntercomConversation,
  intercomConversationUrl,
  parseIntercomConversationUrl,
  setIntercomConversationOpen,
  type IntercomConversationRef,
} from "@tellfix/integrations";
import type { IntercomDestinationConfig, IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import { apiUrlOf, appUrlOf } from "./intercom.ts";
import { isDone, pullStatus, type SentItem, type StatusSync, type SyncTarget } from "./status-sync.ts";
import { openToken, reportUnreadableToken } from "./tokens.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with Intercom, on the rules in status-sync.ts. A
// conversation is done when it is closed; open and snoozed are still to do.
// Resolving or closing a report closes its conversation, as the teammate who
// connected Intercom; reopening the report opens it again. A teammate
// closing the conversation resolves the report, and a teammate reopening it
// (or the customer replying, which reopens it) opens the report again.

interface Opened {
  ref: IntercomConversationRef;
  config: IntercomDestinationConfig;
}

/** The conversation, as the connection's token, or null (logged) when it
 *  can't be: a stored token that won't open. */
async function opened(deps: Deps, target: SyncTarget, { externalUrl }: SentItem): Promise<Opened | null> {
  const settings = deps.integrations.intercom;
  const { destination, connection } = target;
  if (!settings || destination.provider !== "intercom" || connection.status === "needs_reauth") return null;
  const parsed = externalUrl === null ? null : parseIntercomConversationUrl(externalUrl);
  if (!parsed || parsed.workspaceId !== connection.externalId) return null;
  let token: string;
  try {
    token = await openToken(settings.encryptionKey, connection);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    reportUnreadableToken(connection, err);
    return null;
  }
  return {
    ref: { conversationId: parsed.conversationId, token, apiUrl: apiUrlOf(settings) },
    config: destination.config,
  };
}

/** A 401: the app was uninstalled. Marks the connection, unless it has been
 *  given a new token since. */
async function rejected(deps: Deps, conn: ConnectionRecord): Promise<void> {
  try {
    await deps.store.integrations?.setConnectionStatus(conn.id, "needs_reauth", { credentials: conn.credentials });
  } catch (err) {
    console.error(`[integrations] could not mark connection ${conn.id} as needing a new token:`, err);
  }
}

export const intercomSync: StatusSync = {
  provider: "intercom",
  available: (deps) => deps.integrations.configured("intercom"),
  async setter(deps, target, item) {
    const o = await opened(deps, target, item);
    if (!o) return null;
    return async (status: IssueStatus) => {
      const now = await getIntercomConversation(o.ref);
      if (!now.ok) {
        if (now.status === 401) await rejected(deps, target.connection);
        return { ok: false, error: now.error };
      }
      const done = isDone(status);
      if ((now.conversation.state === "closed") === done) return { ok: true };
      const moved = await setIntercomConversationOpen(o.ref, { open: !done, adminId: o.config.admin.id });
      if (!moved.ok && moved.status === 401) await rejected(deps, target.connection);
      return moved.ok ? { ok: true } : { ok: false, error: moved.error };
    };
  },
  async read(deps, target, item) {
    const o = await opened(deps, target, item);
    if (!o) return null;
    const now = await getIntercomConversation(o.ref);
    if (now.ok) return { done: now.conversation.state === "closed" };
    // Sending the event again won't bring back a token or a deleted conversation.
    if (now.status === 401) {
      await rejected(deps, target.connection);
      return null;
    }
    if (now.status === 404) return null;
    throw new Error(`could not read conversation ${o.ref.conversationId}: ${now.error}`);
  },
};

/** A conversation Tellfix filed was closed or reopened in `workspaceId`, as
 *  the app's webhook says: move its report to the side the conversation is
 *  on now (`pullStatus`), for every Team connected to that workspace that
 *  filed it. Returns the report it moved, or null. Throws when the store or
 *  Intercom fails, so the route answers 500. */
export function pullStatusFromIntercom(
  deps: Deps,
  event: { workspaceId: string; conversationId: string },
): Promise<IssueStatusMove | null> {
  const settings = deps.integrations.intercom;
  if (!settings) return Promise.resolve(null);
  return pullStatus(deps, intercomSync, {
    externalUrls: [intercomConversationUrl(event.workspaceId, event.conversationId, appUrlOf(settings))],
    from: (conn) => conn.provider === "intercom" && conn.externalId === event.workspaceId,
  });
}
