import type { CapturedMetadata, Importance, Issue } from "@tellfix/shared";
import { environmentRows, isAppReport } from "@tellfix/cli/src/environment.ts";
import { crashHeadline, crashKindLabel } from "@tellfix/cli/src/crash.ts";
import { componentText } from "@tellfix/cli/src/timeline.ts";

export { isAppReport };

import { cleanIdentity } from "./reporter";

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
export function indexIssue(issue: Pick<Issue, "text" | "metadata">): IndexedIssue {
  const title = issueTitle(issue);
  const path = placeLine(issue);
  const { name, email, phone } = cleanIdentity(issue.metadata.identity);
  const reporter = name || email || phone || "";
  return { title, path, reporter, searchHaystack: searchHaystack(issue, title) };
}

/** What a search looks in, lower-cased: the title, the page, who sent it,
 *  the host's fields, and an app report's version, build, id and device. */
function searchHaystack(issue: Pick<Issue, "text" | "metadata">, title = issueTitle(issue)): string {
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

/** One-line label for a report: the end-user's note if they wrote one, else
 *  the page's document title. The bare host+path is a last resort - inside a
 *  project the domain is constant context, not a title. */
export function issueTitle(issue: Pick<Issue, "text" | "metadata"> & Partial<Pick<Issue, "crash">>): string {
  const text = issue.text?.trim();
  if (text) return text;
  // Nothing said: a crash names itself, as its ticket does.
  if (issue.crash) return `${crashKindLabel(issue.crash.kind).split(" ")[0]}: ${crashHeadline(issue.crash)}`;
  return issue.metadata.title || pageLabel(issue.metadata.url) || issue.metadata.app?.name || "Untitled report";
}

/** The tool an imported report came from, named as people write it; one
 *  we don't know, as the import named it. */
export function importSourceName(source: string): string {
  const known: Record<string, string> = { bugherd: "BugHerd", markerio: "Marker.io" };
  return known[source] ?? source;
}

/** Reports is for what's broken; feature requests live under Features. */
export function isBugReport(issue: Pick<Issue, "kind">): boolean {
  return issue.kind !== "feature";
}

/** Whether any delivery on this report failed. */
export function hasFailedDelivery(issue: Pick<Issue, "deliveries">): boolean {
  return issue.deliveries?.some((d) => d.status === "failed") ?? false;
}

/** The Reports-page filter pills: what each report carries. */
export const REPORT_FILTERS = [
  { key: "all", label: "All", match: () => true },
  { key: "replay", label: "Replays", match: (i: Issue) => Boolean(i.session) },
  { key: "video", label: "Recordings", match: (i: Issue) => Boolean(i.video) },
  { key: "errors", label: "With errors", match: (i: Issue) => i.metadata.consoleErrors.length > 0 },
  { key: "crash", label: "Crashes", match: (i: Issue) => Boolean(i.crash) },
  { key: "failed_delivery", label: "Failed delivery", match: hasFailedDelivery },
] as const;

export type ReportFilterKey = (typeof REPORT_FILTERS)[number]["key"];

/** The pills worth showing for a list: All, and each filter that matches
 *  something. */
export function shownFilters(issues: Issue[]): typeof REPORT_FILTERS[number][] {
  return REPORT_FILTERS.filter((f) => f.key === "all" || issues.some(f.match));
}

/** The filter in force: the one picked, unless its pill isn't shown for this
 *  list (another project with no recordings, say) - then All, rather than an
 *  empty list filtered by a pill nobody can see to turn off. */
export function activeFilter(picked: ReportFilterKey, issues: Issue[] | null): ReportFilterKey {
  if (!issues) return picked;
  return shownFilters(issues).some((f) => f.key === picked) ? picked : "all";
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

/** The full list pipeline: project untick (all view) → type filter → search. */
export function visibleReports(
  issues: Issue[],
  opts: { filter: ReportFilterKey; query: string; hiddenProjects?: ReadonlySet<string> },
): Issue[] {
  const active = REPORT_FILTERS.find((f) => f.key === opts.filter) ?? REPORT_FILTERS[0];
  return issues
    .filter((i) => !opts.hiddenProjects?.has(i.projectId))
    .filter(active.match)
    .filter((i) => matchesIssue(i, opts.query));
}

/** Newest first by createdAt (ISO strings compare lexically). Needed when
 *  merging per-project lists in the all-projects view. */
export function newestFirst<T extends Pick<Issue, "createdAt">>(issues: T[]): T[] {
  return [...issues].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Case-insensitive search across the title/note, the page, the reporter
 *  (name, email, phone), the app's own field values, so a clinic name finds
 *  its reports, and a mobile report's app version, build and device. An empty
 *  query matches everything. */
export function matchesIssue(issue: Pick<Issue, "text" | "metadata">, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return searchHaystack(issue).includes(q);
}

/** "app.example.com/settings" from a full URL; returns the input if unparseable. */
export function pageLabel(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return url;
  }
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
export function placeLine(issue: Pick<Issue, "text" | "metadata">): string {
  const { metadata } = issue;
  // the title fell back to the page or screen itself
  if (!issue.text?.trim() && (isAppReport(metadata) || !metadata.title)) return "";
  return isAppReport(metadata) ? metadata.title.trim() : pagePath(metadata.url);
}

/** The address to open from the report's header: a web page's, never an
 *  app's deep link, which a browser can't open. */
export function openableUrl(metadata: Pick<CapturedMetadata, "url">): string | null {
  return /^https?:\/\//i.test(metadata.url) ? metadata.url : null;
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
