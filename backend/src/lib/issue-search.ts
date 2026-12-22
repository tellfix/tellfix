import type { IssueStatus } from "@tellfix/shared";

import type { IssueFilter, IssueRecord } from "../store/types.ts";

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
 *  store that filters rows in code. */
export function issueFilter(
  filter: IssueFilter = {},
): (row: Searchable & Pick<IssueRecord, "status" | "kind" | "duplicateOf" | "featureId" | "assigneeId">) => boolean {
  const { status, kind, forAgent, q, duplicateOf, featureId, assigneeId } = filter;
  const words = q === undefined ? [] : searchWords(q);
  return (row) =>
    (!status?.length || status.includes(row.status)) &&
    (!kind || row.kind === kind) &&
    (!forAgent || row.metadata.forAgent === true) &&
    (duplicateOf === undefined || row.duplicateOf === duplicateOf) &&
    (featureId === undefined || row.featureId === featureId) &&
    (assigneeId === undefined || row.assigneeId === assigneeId) &&
    issueMatches(row, words);
}
