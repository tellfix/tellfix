import type { Issue } from "@tellfix/shared";

import { api } from "./api";
import { forgetBootIssue, forgetIssueLists } from "./boot-cache";

/**
 * Reports fetched ahead of time: the ones either side of the report on
 * screen, so stepping to them paints at once instead of through a skeleton.
 * Only the first paint: the screen fetches the report again as it opens, so
 * a change made anywhere else still shows. Kept briefly, and dropped when a
 * report is changed here.
 */
const FRESH_MS = 15_000;

interface Entry {
  at: number;
  value?: Issue;
}

const entries = new Map<string, Entry>();

function fresh(id: string, now: number): Entry | undefined {
  const entry = entries.get(id);
  if (entry && now - entry.at < FRESH_MS) return entry;
  entries.delete(id);
  return undefined;
}

/** Starts fetching a report, unless a fresh fetch is already out or in. */
export function prefetchIssue(id: string, now = Date.now()): void {
  // the reports left behind on a long pass go, not just the one asked for
  for (const [key, entry] of entries) if (now - entry.at >= FRESH_MS) entries.delete(key);
  if (fresh(id, now)) return;
  const entry: Entry = { at: now };
  api.getIssue(id).then(
    (issue) => {
      entry.value = issue;
    },
    () => {
      // a failed prefetch isn't kept: the screen asks again, and shows that error
      if (entries.get(id) === entry) entries.delete(id);
    },
  );
  entries.set(id, entry);
}

/** The report, if a prefetch has already brought it and it is still fresh. */
export function cachedIssue(id: string, now = Date.now()): Issue | undefined {
  return fresh(id, now)?.value;
}

/** Drops a report that was changed here, so nothing serves it as it was. */
export function forgetIssue(id: string): void {
  entries.delete(id);
  forgetBootIssue(id);
}

/** Drops what is cached of two reports a merge (or its undo) changed, and of
 *  the lists they are on, so the next screen to show them reads them again. */
export function forgetMerge(id: string, targetId: string): void {
  forgetIssue(id);
  forgetIssue(targetId);
  forgetIssueLists();
}
