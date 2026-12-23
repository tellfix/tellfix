import type { IssuePriority } from "@tellfix/shared";

import { REPORT_FILTERS, type ReportFilterKey } from "./issue";
import { PRIORITIES, priorityLabel, TRIAGE_TABS, type TriageTabKey } from "./triage";

export type ReportSortKey = "newest" | "priority";

export interface ReportsQueryState {
  tab: TriageTabKey | null;
  filter: ReportFilterKey;
  priorities: ReadonlySet<IssuePriority>;
  sort: ReportSortKey;
  q: string;
  hide: ReadonlySet<string>;
  assignee: string;
  tag: string;
  unresolved: boolean;
}

const VALID_TABS = new Set<string>(TRIAGE_TABS.map((t) => t.key));
const VALID_FILTERS = new Set<string>(REPORT_FILTERS.map((f) => f.key));
const VALID_PRIORITIES = new Set<string>(PRIORITIES.map((p) => p.value));
const PRIORITY_ORDER = PRIORITIES.map((p) => p.value);

/** Parses Reports URL search params, ignoring unknown values and falling back to defaults. */
export function parseReportsParams(params: URLSearchParams): ReportsQueryState {
  const rawTab = params.get("tab");
  const tab = rawTab && VALID_TABS.has(rawTab) ? (rawTab as TriageTabKey) : null;

  const rawFilter = params.get("filter");
  const filter = rawFilter && VALID_FILTERS.has(rawFilter) ? (rawFilter as ReportFilterKey) : "all";

  const priorities = parsePriorities(params.get("priority"));

  const sort: ReportSortKey = params.get("sort") === "priority" ? "priority" : "newest";
  const q = params.get("q") ?? "";

  const hide = parseHide(params.get("hide"));

  const rawAssignee = params.get("assignee")?.trim();
  const assignee = rawAssignee && rawAssignee !== "all" ? rawAssignee : "all";

  const rawTag = params.get("tag")?.trim();
  const tag = rawTag && rawTag !== "all" ? rawTag : "all";

  const rawUnresolved = params.get("unresolved");
  const unresolved = rawUnresolved === "1" || rawUnresolved === "true";

  return { tab, filter, priorities, sort, q, hide, assignee, tag, unresolved };
}

/** `?priority=urgent,high` as a set; unknown values are dropped. */
export function parsePriorities(raw: string | null): ReadonlySet<IssuePriority> {
  const priorities = new Set<IssuePriority>();
  for (const token of raw?.split(",") ?? []) {
    const value = token.trim();
    if (VALID_PRIORITIES.has(value)) priorities.add(value as IssuePriority);
  }
  return priorities;
}

/** `?hide=p1,p2`: the projects unticked in the all-projects view. */
export function parseHide(raw: string | null, validIds?: ReadonlySet<string>): ReadonlySet<string> {
  const hide = new Set<string>();
  for (const token of raw?.split(",") ?? []) {
    const id = token.trim();
    if (id && (!validIds || validIds.has(id))) hide.add(id);
  }
  return hide;
}

/**
 * Updates a single Reports filter parameter in `prev`, omitting default values
 * so clean URLs stay readable.
 */
export function updateReportsParams(
  prev: URLSearchParams,
  patch: Partial<{
    tab: TriageTabKey | null;
    filter: ReportFilterKey;
    priorities: ReadonlySet<IssuePriority>;
    sort: ReportSortKey;
    q: string;
    hide: ReadonlySet<string>;
    assignee: string;
    tag: string;
    unresolved: boolean;
  }>,
): URLSearchParams {
  const next = new URLSearchParams(prev);

  if ("tab" in patch) {
    if (patch.tab) next.set("tab", patch.tab);
    else next.delete("tab");
  }
  if ("filter" in patch) {
    if (patch.filter && patch.filter !== "all") next.set("filter", patch.filter);
    else next.delete("filter");
  }
  if ("priorities" in patch) {
    const ordered = PRIORITY_ORDER.filter((p) => patch.priorities?.has(p));
    if (ordered.length > 0) next.set("priority", ordered.join(","));
    else next.delete("priority");
  }
  if ("sort" in patch) {
    if (patch.sort === "priority") next.set("sort", "priority");
    else next.delete("sort");
  }
  if ("q" in patch) {
    if (patch.q) next.set("q", patch.q);
    else next.delete("q");
  }
  if ("hide" in patch) {
    const ids = [...(patch.hide ?? [])].filter(Boolean);
    if (ids.length > 0) next.set("hide", ids.join(","));
    else next.delete("hide");
  }
  if ("assignee" in patch) {
    const value = patch.assignee?.trim();
    if (value && value !== "all") next.set("assignee", value);
    else next.delete("assignee");
  }
  if ("tag" in patch) {
    const value = patch.tag?.trim();
    if (value && value !== "all") next.set("tag", value);
    else next.delete("tag");
  }
  if ("unresolved" in patch) {
    if (patch.unresolved) next.set("unresolved", "1");
    else next.delete("unresolved");
  }

  return next;
}

/** Trigger label for the Priority multi-select dropdown. */
export function priorityFilterLabel(priorities: ReadonlySet<IssuePriority>): string {
  if (priorities.size === 0) return "Priority";
  const ordered = PRIORITY_ORDER.filter((p) => priorities.has(p));
  if (ordered.length <= 2) {
    return `Priority: ${ordered.map(priorityLabel).join(", ")}`;
  }
  return `Priority: ${ordered.length} selected`;
}
