import {
  getShortcutStory,
  parseShortcutStoryUrl,
  setShortcutStoryState,
  ShortcutApiError,
  type ShortcutStoryNow,
  type ShortcutStoryRef,
} from "@tellfix/integrations";
import type { ShortcutDestinationConfig } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import type { DeliveryRecord } from "../store/types.ts";
import { apiUrlOf, openShortcut, shortcutCatalogFor, type ShortcutCredentials } from "./shortcut.ts";
import {
  createStatusSync,
  openSyncCredentials,
  pullStatus,
  type SentItem,
  type StatusSync,
  type SyncTarget,
} from "./status-sync.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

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
  const creds = await openSyncCredentials(deps, connection, () => openShortcut(settings, connection));
  if (!creds) return null;
  return { ref: { storyId, token: creds.token, apiUrl: apiUrlOf(settings) }, config: destination.config, creds };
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

export const shortcutSync: StatusSync = createStatusSync({
  provider: "shortcut",
  open: opened,
  fetch: (o) => getShortcutStory(o.ref),
  toSide: (_o, now) => ({ done: now.story.completed }),
  isRejectedError: (err) => err instanceof ShortcutApiError && err.status === 401,
  write: async ({ deps, ctx, item, done, check }) => {
    if (item.story.completed === done) return { ok: true };
    const stateId = await stateFor(deps, ctx, item.story, done);
    if (stateId === null) return { ok: false, error: `story ${ctx.ref.storyId}'s workflow has no state to move it to` };
    return check(await setShortcutStoryState(ctx.ref, stateId));
  },
  // Sending the event again won't bring back a token or a deleted story.
  readFailure: {
    permanent: "404",
    toError: (o, now) => new Error(`could not read story ${o.ref.storyId}: ${now.error}`),
  },
});

/** A story Tellfix filed moved, as the workspace of `connectionId` says:
 *  move its report to the side the story is on now (`pullStatus`).
 *  `storyUrls` are the story's links, newest first: one filed before the
 *  workspace's URL slug changed has the old one. Returns the report it
 *  moved, or null. Throws when the store or Shortcut fails, so the route
 *  answers 500. */
export function pullStatusFromShortcut(
  deps: Deps,
  event: { connectionId: string } & ({ storyUrls: readonly string[] } | { delivery: DeliveryRecord }),
): Promise<IssueStatusMove | null> {
  return pullStatus(deps, shortcutSync, {
    ...("delivery" in event ? { delivery: event.delivery } : { externalUrls: event.storyUrls }),
    from: (conn) => conn.id === event.connectionId,
  });
}
