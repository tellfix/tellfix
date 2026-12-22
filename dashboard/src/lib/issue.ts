import type {
  CapturedMetadata,
  CrashSummary,
  Importance,
  Issue,
  IssueListItem,
  IssueSummaryMetadata,
} from "@tellfix/shared";
import { environmentRows, isAppReport } from "@tellfix/cli/src/environment.ts";
import { issueTitle as sharedIssueTitle, pageLabel as sharedPageLabel } from "@tellfix/cli/src/title.ts";
import { componentText } from "@tellfix/cli/src/timeline.ts";

export { isAppReport };

import { cleanIdentity, fieldHref } from "./reporter";

/** Precomputed display and search fields for a report row, built once per
 *  Issue so keystrokes and row renders avoid repeated URL parsing and string
 *  normalization. */
export interface IndexedIssue {
  title: string;
  path: string;
  reporter: string;
  searchHaystack: string;
}

/** Precompute `title`, `path`, `reporter`, and lowercased `searchHaystack`
 *  once per report, matching `issueTitle`, `pageLabel`, `placeLine`,
 *  `cleanIdentity`, and `matchesIssue`. */
export function indexIssue(issue: {
  text?: string;
  metadata: IssueSummaryMetadata;
  crash?: CrashSummary;
}): IndexedIssue {
  const title = issueTitle(issue);
  const path = placeLine(issue);
  const { name, email, phone } = cleanIdentity(issue.metadata.identity);
  const reporter = name || email || phone || "";
  return { title, path, reporter, searchHaystack: searchHaystack(issue, title) };
}

/** What a search looks in, lower-cased: the title, the page, who sent it,
 *  the host's fields, and an app report's version, build, id and device. */
function searchHaystack(
  issue: { text?: string; metadata: IssueSummaryMetadata; crash?: CrashSummary },
  title = issueTitle(issue),
): string {
  const { identity, fields, app, device } = issue.metadata;
  return [
    title,
    pageLabel(issue.metadata.url),
    identity?.name ?? "",
    identity?.email ?? "",
    identity?.phone ?? "",
    ...(fields ?? []).map((field) => field.value),
    app?.version ?? "",
    app?.build ?? "",
    app?.id ?? "",
    device?.manufacturer ?? "",
    device?.model ?? "",
  ]
    .join("\n")
    .toLowerCase();
}

/** One-line label for a report: see `issueTitle` in the CLI's title.ts,
 *  shared with the API so a merge names its target as the lists do. */
export function issueTitle(issue: { text?: string; metadata: IssueSummaryMetadata; crash?: CrashSummary }): string {
  return sharedIssueTitle(issue);
}

/** Number of captured console errors on either a lean `IssueSummary` or a full `Issue`. */
export function issueErrorCount(issue: IssueListItem): number {
  if ("consoleErrorCount" in issue && typeof issue.consoleErrorCount === "number") {
    return issue.consoleErrorCount;
  }
  return "consoleErrors" in issue.metadata ? issue.metadata.consoleErrors.length : 0;
}

/** The tool an imported report came from, named as people write it; one
 *  we don't know, as the import named it. */
export function importSourceName(source: string): string {
  const known: Record<string, string> = { bugherd: "BugHerd", markerio: "Marker.io" };
  return known[source] ?? source;
}

/** This report's failed deliveries that can be sent again: a delivery outlives
 *  its destination (its `destinationId` then cleared), and one whose
 *  destination is gone has nowhere left to go, so it isn't flagged for good. */
export function failedDeliveries(issue: Pick<Issue, "deliveries">): NonNullable<Issue["deliveries"]> {
  return issue.deliveries?.filter((d) => d.status === "failed" && d.destinationId !== undefined) ?? [];
}

/** Whether a delivery of this report failed and can be retried. */
export function hasFailedDelivery(issue: Pick<Issue, "deliveries">): boolean {
  return failedDeliveries(issue).length > 0;
}

/** The Reports-page filter pills: what each report carries. */
export const REPORT_FILTERS = [
  { key: "all", label: "All", match: () => true },
  { key: "replay", label: "Replays", match: (i: IssueListItem) => Boolean(i.session) },
  { key: "video", label: "Recordings", match: (i: IssueListItem) => Boolean(i.video) },
  { key: "errors", label: "With errors", match: (i: IssueListItem) => issueErrorCount(i) > 0 },
  { key: "crash", label: "Crashes", match: (i: IssueListItem) => Boolean(i.crash) },
  { key: "failed_delivery", label: "Failed delivery", match: hasFailedDelivery },
] as const;

export type ReportFilterKey = (typeof REPORT_FILTERS)[number]["key"];

/** The pills worth showing for a list: All, and each filter that matches
 *  something. */
export function shownFilters(issues: readonly IssueListItem[]): (typeof REPORT_FILTERS)[number][] {
  return REPORT_FILTERS.filter((f) => f.key === "all" || issues.some(f.match));
}

const IMPORTANCE_LABEL: Record<Importance, string> = {
  nice: "Nice to have",
  important: "Important",
  critical: "Blocking them",
};

/** "Important", or "Blocking them" for a request the end-user can't work
 *  without. The same words as the ticket. */
export function importanceLabel(importance: Importance): string {
  return IMPORTANCE_LABEL[importance];
}

/** Newest first by createdAt (ISO strings compare lexically). Needed when
 *  merging per-project lists in the all-projects view. */
export function newestFirst<T extends Pick<Issue, "createdAt">>(issues: T[]): T[] {
  return [...issues].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** The words of a search, lowercased: as the API splits `q`. */
export function searchWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

/** Whether every word of the query is in a lowercased haystack, in any
 *  order, as the API matches `q` (backend lib/issue-search.ts). */
export function matchesSearch(haystack: string, query: string): boolean {
  return searchWords(query).every((word) => haystack.includes(word));
}

/** Whether a search for `next` can only find fewer reports than one for
 *  `prev`: each word of `prev` is inside a word of `next`. Then the reports
 *  `prev` found, searched again, are what `next` finds among them. */
export function narrowsSearch(prev: string, next: string): boolean {
  const words = searchWords(next);
  return searchWords(prev).every((word) => words.some((w) => w.includes(word)));
}

/** Case-insensitive search across the title/note, the page, the reporter
 *  (name, email, phone), the app's own field values, so a clinic name finds
 *  its reports, and a mobile report's app version, build and device. Every
 *  word must be there, in any order, as the API searches. An empty query
 *  matches everything. */
export function matchesIssue(
  issue: { text?: string; metadata: IssueSummaryMetadata; crash?: CrashSummary },
  query: string,
): boolean {
  if (searchWords(query).length === 0) return true;
  return matchesSearch(searchHaystack(issue), query);
}

/** "app.example.com/settings" from a full URL; returns the input if unparseable. */
export function pageLabel(url: string): string {
  return sharedPageLabel(url);
}

/** Just the path ("/settings") - the part that varies inside one project,
 *  where the domain is constant context. Empty for the root page or an
 *  unparseable URL. */
export function pagePath(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname === "/" ? "" : u.pathname;
  } catch {
    return "";
  }
}

/** Where a report came from, for the line under it in a list: the page's
 *  path (the project pins the domain), or an app report's screen. Empty when
 *  the title already says it, or there is nothing to say. */
export function placeLine(issue: { text?: string; metadata: IssueSummaryMetadata }): string {
  const { metadata } = issue;
  // the title fell back to the page or screen itself
  if (!issue.text?.trim() && (isAppReport(metadata) || !metadata.title)) return "";
  return isAppReport(metadata) ? metadata.title.trim() : pagePath(metadata.url);
}

/** The address to open from the report's header: only a valid http(s) URL,
 *  never a deep link, custom scheme, relative path, or unparseable value. */
export function openableUrl(metadata: Pick<CapturedMetadata, "url">): string | null {
  return fieldHref({ type: "url", value: metadata.url });
}

/** The report's Environment rows in the side panel: where it was sent from
 *  and on what, in the dashboard's words. */
export function environmentMeta(metadata: CapturedMetadata): Array<{ label: string; value: string }> {
  const rows: Array<{ label: string; value: string | undefined }> = isAppReport(metadata)
    ? [
        // Screen, App, Device and Network; a deep link on a row of its own
        ...environmentRows(metadata).flatMap(({ label, text, href }) => {
          if (label === "Locale") return [];
          const row = { label, value: text };
          return href && href !== text ? [row, { label: "Link", value: href }] : [row];
        }),
        { label: "Language", value: metadata.language },
        { label: "Timezone", value: metadata.timezone },
        { label: "Element", value: metadata.selector },
        { label: "Component", value: componentText(metadata.component) },
        { label: "SDK", value: metadata.sdk && `${metadata.sdk.name} ${metadata.sdk.version}` },
      ]
    : [
        { label: "URL", value: metadata.url },
        { label: "Title", value: metadata.title },
        {
          label: "Viewport",
          value:
            metadata.viewport.width > 0
              ? `${metadata.viewport.width}×${metadata.viewport.height} @${metadata.devicePixelRatio}x`
              : undefined,
        },
        { label: "Language", value: metadata.language },
        { label: "Timezone", value: metadata.timezone },
        { label: "Selector", value: metadata.selector },
        { label: "Component", value: componentText(metadata.component) },
        { label: "User agent", value: metadata.userAgent },
      ];
  // An imported report knows only what the tool it came from kept: no empty rows.
  return rows.filter((row): row is { label: string; value: string } => !!row.value);
}

/** Decides whether the report note is shown in a dedicated `Note` figure and
 *  whether the heading reads the full single-line note without clamping. */
export function getReportNoteDisplay(text: string | undefined): { showNoteFigure: boolean; noteIsTitle: boolean } {
  const trimmedNote = text?.trim() ?? "";
  const showNoteFigure = trimmedNote.length > 140 || /[\r\n]/.test(trimmedNote);
  // a short one-line note is read in full as the title, so it isn't clamped;
  // anything else in the title (a long note, a page title, a URL, a crash) is
  const noteIsTitle = trimmedNote !== "" && !showNoteFigure;
  return { showNoteFigure, noteIsTitle };
}
