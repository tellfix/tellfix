import {
  getNotionPageStatus,
  NotionApiError,
  notionId,
  parseNotionPageUrl,
  setNotionPageDone,
  type NotionPageRef,
} from "@tellfix/integrations";
import type { IssueStatus } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError, type SealedCredentials } from "../store/credentials.ts";
import type { ConnectionRecord } from "../store/types.ts";
import { apiUrlOf, notionAccess } from "./notion.ts";
import { isDone, pullStatus, type SentItem, type StatusSync, type SyncTarget } from "./status-sync.ts";
import { reportUnreadableToken } from "./tokens.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with Notion, on the rules in status-sync.ts. A page is
// done while the destination's status property holds the option picked as
// done (or, for a checkbox, while it is checked). Resolving or closing a
// report sets that; reopening it sets the open option (or clears a select
// that has none, or unchecks the box). A page set to done resolves its
// report; one moved off it reopens it. A destination with no status
// property mapped doesn't sync.

interface Opened {
  ref: NotionPageRef;
  /** The sealed credentials the token came from: what a 401 marks. */
  credentials: SealedCredentials | null;
}

/** The page, as the connection's token (refreshed if it must be), or null
 *  (logged) when it can't be: no status mapped, a token that won't open, or
 *  one Notion refused, which marks the connection. A token endpoint that
 *  can't be reached throws. */
async function opened(deps: Deps, target: SyncTarget, { externalId, externalUrl }: SentItem): Promise<Opened | null> {
  const settings = deps.integrations.notion;
  const { destination, connection } = target;
  const integrations = deps.store.integrations;
  if (!settings || !integrations || destination.provider !== "notion" || connection.status === "needs_reauth")
    return null;
  const status = destination.config.status;
  // By the page's id, whatever address NOTION_URL gave its link.
  const pageId = (externalId && notionId(externalId)) || (externalUrl ? parseNotionPageUrl(externalUrl) : null);
  if (!status || pageId === null) return null;
  try {
    const access = await notionAccess(settings, integrations, connection);
    return {
      ref: { pageId, token: access.token, status, apiUrl: apiUrlOf(settings) },
      credentials: access.credentials,
    };
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(connection, err);
      return null;
    }
    if (err instanceof NotionApiError && err.status === 401) {
      console.error(`[integrations] ${err.message}`);
      await rejected(deps, connection, connection.credentials);
      return null;
    }
    throw err;
  }
}

/** A 401: the token was revoked (the connection was removed in Notion).
 *  Marks the connection, unless it has been given a new token since
 *  `credentials`. */
async function rejected(deps: Deps, conn: ConnectionRecord, credentials: SealedCredentials | null): Promise<void> {
  try {
    await deps.store.integrations?.setConnectionStatus(conn.id, "needs_reauth", { credentials });
  } catch (err) {
    console.error(`[integrations] could not mark connection ${conn.id} as needing a new token:`, err);
  }
}

export const notionSync: StatusSync = {
  provider: "notion",
  available: (deps) => deps.integrations.configured("notion"),
  async setter(deps, target, item) {
    let o: Opened | null;
    try {
      o = await opened(deps, target, item);
    } catch (err) {
      console.error(
        `[integrations] could not get a Notion token to sync ${item.externalUrl}:`,
        err instanceof Error ? err.message : err,
      );
      return null;
    }
    if (!o) return null;
    const { ref: page, credentials } = o;
    return async (status: IssueStatus) => {
      const now = await getNotionPageStatus(page);
      if (!now.ok) {
        if (now.status === 401) await rejected(deps, target.connection, credentials);
        return { ok: false, error: now.error };
      }
      // Notion won't change a page in the trash; its report goes its own way.
      if (now.inTrash) return { ok: true };
      const done = isDone(status);
      if (now.done === done) return { ok: true };
      const set = await setNotionPageDone(page, done);
      if (!set.ok && set.status === 401) await rejected(deps, target.connection, credentials);
      return set.ok ? { ok: true } : { ok: false, error: set.error };
    };
  },
  async read(deps, target, item) {
    const o = await opened(deps, target, item);
    if (!o) return null;
    const ref = o.ref;
    const now = await getNotionPageStatus(ref);
    // A page in the trash leaves its report as it is.
    if (now.ok) return now.inTrash ? null : { done: now.done };
    // Sending the event again won't bring back a token, a page or a property.
    if (now.status === 401) {
      await rejected(deps, target.connection, o.credentials);
      return null;
    }
    if (now.status !== undefined && now.status >= 400 && now.status < 500 && now.status !== 429) {
      console.error(`[integrations] could not read Notion page ${ref.pageId}'s status: ${now.error}`);
      return null;
    }
    throw new Error(`could not read page ${ref.pageId}: ${now.error}`);
  },
};

/** A page Tellfix filed had its properties changed, as an event from the
 *  workspace `workspaceId` says: move its report to the side the page is on
 *  now (`pullStatus`). Returns the report it moved, or null. Throws when the
 *  store or Notion fails, so the route answers 500 and Notion retries. */
export function pullStatusFromNotion(
  deps: Deps,
  event: { workspaceId: string; pageId: string },
): Promise<IssueStatusMove | null> {
  // By the page's id, which deliver() keeps in Notion's dashed form: a link
  // made under another NOTION_URL still finds it.
  return pullStatus(deps, notionSync, {
    externalId: event.pageId,
    from: (conn) => conn.externalId === event.workspaceId,
  });
}
