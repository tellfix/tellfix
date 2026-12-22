import type { IssuePriority, IssueStatus } from "@tellfix/shared";

import type { IssueCursor, IssueFilter, IssueRecord } from "../store/types.ts";

/** Priority rank for `sort=priority`: urgent first (0), none last (4). */
export const PRIORITY_RANK: Record<IssuePriority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
  none: 4,
};

export function priorityRank(priority: IssuePriority): number {
  return PRIORITY_RANK[priority];
}

export function cursorPriorityRank(cursor: IssueCursor): number {
  if (cursor.priorityRank !== undefined) return cursor.priorityRank;
  if (cursor.priority !== undefined) return PRIORITY_RANK[cursor.priority];
  return PRIORITY_RANK.none;
}

/** What a search reads of an issue. */
type Searchable = Pick<IssueRecord, "text" | "audioTranscript" | "videoTranscript" | "metadata"> &
  Partial<Pick<IssueRecord, "crash">>;

/** The words of a search, as typed. Empty when there are none. A store that
 *  folds case itself (Postgres `lower()`) folds these, so the words and what
 *  they are found in are folded the same way. */
export function searchTerms(query: string): string[] {
  return query.split(/\s+/).filter(Boolean);
}

/** The words of a search, lowercased. Empty when there are none. */
export function searchWords(query: string): string[] {
  return searchTerms(query).map((word) => word.toLowerCase());
}

/** Whether every word appears in what the user said or spoke, the page they
 *  were on, its console errors, who they are, the host's fields, a crash's
 *  headline, or the app and device a report from an app came from: at least
 *  what the dashboard's list searches (and titles a report by). Read from the stored row,
 *  so a search serializes only the reports it finds. */
export function issueMatches(row: Searchable, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const haystack = issueSearchText(row);
  return words.every((word) => haystack.includes(word));
}

/** Keep the Convex substring index and the final match on exactly the same text. */
export function issueSearchText(row: Searchable): string {
  const { metadata } = row;
  return [
    row.text,
    row.audioTranscript,
    row.videoTranscript,
    metadata.url,
    metadata.title,
    ...metadata.consoleErrors,
    metadata.identity?.email,
    metadata.identity?.name,
    metadata.identity?.phone,
    ...(metadata.fields ?? []).map((field) => field.value),
    // a crash names a report with no note: "IllegalStateException" finds it
    row.crash?.exception,
    row.crash?.reason,
    row.crash?.signal,
    // a report from an app: "2.3.0", "45" or "Pixel" finds it
    metadata.app?.name,
    metadata.app?.id,
    metadata.app?.version,
    metadata.app?.build,
    metadata.device?.manufacturer,
    metadata.device?.model,
    metadata.device?.osVersion,
  ]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
}

/** Every status at 0: what `countByStatus` counts into, so a status with
 *  no issues is still listed. */
export function noStatusCounts(): Record<IssueStatus, number> {
  return { new: 0, open: 0, in_progress: 0, resolved: 0, closed: 0 };
}

/** A test for whether an issue matches the filter (Store.issues), for a
 *  store that filters rows in code. Note: `failed_delivery`, `tagId`, and
 *  `unresolved` reference related tables and are checked by each store. */
export function issueFilter(
  filter: IssueFilter = {},
): (
  row: Searchable &
    Pick<
      IssueRecord,
      | "status"
      | "priority"
      | "kind"
      | "duplicateOf"
      | "featureId"
      | "assigneeId"
      | "sessionKey"
      | "videoKey"
      | "crashKey"
    >,
) => boolean {
  const { status, priority, filter: contentFilter, kind, forAgent, q, duplicateOf, featureId, assigneeId } = filter;
  const priorities = priority ? (Array.isArray(priority) ? priority : [priority]) : null;
  const words = q === undefined ? [] : searchWords(q);
  return (row) => {
    if (status?.length && !status.includes(row.status)) return false;
    if (priorities?.length && !priorities.includes(row.priority)) return false;
    if (contentFilter === "replay" && row.sessionKey === null) return false;
    if (contentFilter === "video" && row.videoKey === null) return false;
    if (contentFilter === "errors" && row.metadata.consoleErrors.length === 0) return false;
    if (contentFilter === "crash" && (!row.crash || !row.crashKey)) return false;
    if (kind && row.kind !== kind) return false;
    if (forAgent && row.metadata.forAgent !== true) return false;
    if (duplicateOf !== undefined && row.duplicateOf !== duplicateOf) return false;
    if (featureId !== undefined && row.featureId !== featureId) return false;
    if (assigneeId !== undefined && row.assigneeId !== assigneeId) return false;
    return issueMatches(row, words);
  };
}
