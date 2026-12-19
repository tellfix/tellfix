import {
  getShortcutStory,
  parseShortcutStoryUrl,
  setShortcutStoryState,
  ShortcutApiError,
  type ShortcutStoryNow,
  type ShortcutStoryRef,
} from "@tellfix/integrations";
import type { IssueStatus, ShortcutDestinationConfig } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError } from "../store/credentials.ts";
import type { ConnectionRecord, IssueRecord } from "../store/types.ts";
import { apiUrlOf, openShortcut, shortcutCatalogFor, type ShortcutCredentials } from "./shortcut.ts";
import { isDone, pullStatus, pushStatus, type SentItem, type StatusSync, type SyncTarget } from "./status-sync.ts";
import type { IssueStatusMove } from "./webhook-events.ts";
import { reportUnreadableToken } from "./tokens.ts";

// Two-way status sync with Shortcut, on the rules in status-sync.ts. A story
// is done when it is in a workflow state of type done, whatever the state is
// called. Resolving or closing a report moves its story to the destination's
// done state; reopening it moves it back to the state new stories start in.
// A story already on the side the report asks for is left where it is, so
// one in "Deployed" isn't moved back to "Done". A story moved to another
// workflow goes to that workflow's first done state, or its default state.

/** The story, read as the connection's token, or null (logged) when it
 *  can't be: a stored token that won't open, or one Shortcut rejected. */
interface Opened {
  ref: ShortcutStoryRef;
  config: ShortcutDestinationConfig;
  creds: ShortcutCredentials;
}

async function opened(deps: Deps, target: SyncTarget, { externalUrl }: SentItem): Promise<Opened | null> {
  const settings = deps.integrations.shortcut;
  const { destination, connection } = target;
  if (!settings || destination.provider !== "shortcut" || connection.status === "needs_reauth") return null;
  const storyId = externalUrl === null ? null : parseShortcutStoryUrl(externalUrl);
  if (storyId === null) return null;
  let creds: ShortcutCredentials;
  try {
    creds = await openShortcut(settings, connection);
  } catch (err) {
    if (!(err instanceof UnreadableCredentialsError)) throw err;
    reportUnreadableToken(connection, err);
    return null;
  }
  return { ref: { storyId, token: creds.token, apiUrl: apiUrlOf(settings) }, config: destination.config, creds };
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

/** The state a story moves to so it is done (or not): the destination's own
 *  choice in its workflow, else the story's workflow's first done state, or
 *  its default state when that isn't a done one. */
async function stateFor(deps: Deps, o: Opened, story: ShortcutStoryNow, done: boolean): Promise<number | null> {
  if (story.workflowId === o.config.workflow.id) return done ? o.config.doneState.id : o.config.state.id;
  const settings = deps.integrations.shortcut;
  if (!settings) return null;
  const workflow = await shortcutCatalogFor(settings, o.creds.token).workflow(story.workflowId);
  if (done) return workflow.states.find((s) => s.type === "done")?.id ?? null;
  const fallback = workflow.states.find((s) => s.id === workflow.defaultStateId && s.type !== "done");
  return (fallback ?? workflow.states.find((s) => s.type === "unstarted"))?.id ?? null;
}

export const shortcutSync: StatusSync = {
  provider: "shortcut",
  available: (deps) => deps.integrations.configured("shortcut"),
  async setter(deps, target, item) {
    const o = await opened(deps, target, item);
    if (!o) return null;
    return async (status: IssueStatus) => {
      const now = await getShortcutStory(o.ref);
      if (!now.ok) {
        if (now.status === 401) await rejected(deps, target.connection);
        return { ok: false, error: now.error };
      }
      const done = isDone(status);
      if (now.story.completed === done) return { ok: true };
      let stateId: number | null;
      try {
        stateId = await stateFor(deps, o, now.story, done);
      } catch (err) {
        if (err instanceof ShortcutApiError && err.status === 401) await rejected(deps, target.connection);
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      if (stateId === null) return { ok: false, error: `story ${o.ref.storyId}'s workflow has no state to move it to` };
      const moved = await setShortcutStoryState(o.ref, stateId);
      if (!moved.ok && moved.status === 401) await rejected(deps, target.connection);
      return moved.ok ? { ok: true } : { ok: false, error: moved.error };
    };
  },
  async read(deps, target, item) {
    const o = await opened(deps, target, item);
    if (!o) return null;
    const now = await getShortcutStory(o.ref);
    if (now.ok) return { done: now.story.completed };
    // Sending the event again won't bring back a token or a deleted story.
    if (now.status === 401) {
      await rejected(deps, target.connection);
      return null;
    }
    if (now.status === 404) return null;
    throw new Error(`could not read story ${o.ref.storyId}: ${now.error}`);
  },
};

/** After a triage change: move each Shortcut story `issue` was sent as in or
 *  out of done (`pushStatus`). Never throws. */
export function pushStatusToShortcut(deps: Deps, before: IssueStatus, issue: IssueRecord): Promise<void> {
  return pushStatus(deps, shortcutSync, before, issue);
}

/** A story Tellfix filed moved, as the workspace of `connectionId` says:
 *  move its report to the side the story is on now (`pullStatus`).
 *  `storyUrls` are the story's links, newest first: one filed before the
 *  workspace's URL slug changed has the old one. Returns the report it
 *  moved, or null. Throws when the store or Shortcut fails, so the route
 *  answers 500. */
export function pullStatusFromShortcut(
  deps: Deps,
  event: { connectionId: string; storyUrls: readonly string[] },
): Promise<IssueStatusMove | null> {
  return pullStatus(deps, shortcutSync, {
    externalUrls: event.storyUrls,
    from: (conn) => conn.id === event.connectionId,
  });
}
