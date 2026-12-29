import {
  getIntercomConversation,
  intercomConversationUrl,
  parseIntercomConversationUrl,
  setIntercomConversationOpen,
  type IntercomConversationRef,
} from "@tellfix/integrations";
import type { IntercomDestinationConfig } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { apiUrlOf, appUrlOf } from "./intercom.ts";
import {
  createStatusSync,
  openSyncCredentials,
  pullStatus,
  type SentItem,
  type StatusSync,
  type SyncTarget,
} from "./status-sync.ts";
import { openToken } from "./tokens.ts";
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
  const token = await openSyncCredentials(deps, connection, () => openToken(settings.encryptionKey, connection));
  if (token === null) return null;
  return {
    ref: { conversationId: parsed.conversationId, token, apiUrl: apiUrlOf(settings) },
    config: destination.config,
  };
}

export const intercomSync: StatusSync = createStatusSync({
  provider: "intercom",
  open: opened,
  fetch: (o) => getIntercomConversation(o.ref),
  toSide: (_o, now) => ({ done: now.conversation.state === "closed" }),
  write: async ({ ctx, item, done, check }) => {
    if ((item.conversation.state === "closed") === done) return { ok: true };
    return check(await setIntercomConversationOpen(ctx.ref, { open: !done, adminId: ctx.config.admin.id }));
  },
  // Sending the event again won't bring back a token or a deleted conversation.
  readFailure: {
    permanent: "404",
    toError: (o, now) => new Error(`could not read conversation ${o.ref.conversationId}: ${now.error}`),
  },
});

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
