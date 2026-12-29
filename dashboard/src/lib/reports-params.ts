import type { IssuePriority, SavedViewFilters } from "@tellfix/shared";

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

/** Serializes the active Reports filter state into a clean SavedViewFilters payload. */
export function savedViewFiltersFromState(
  state: Pick<
    ReportsQueryState,
    "tab" | "filter" | "priorities" | "sort" | "q" | "hide" | "assignee" | "tag" | "unresolved"
  >,
): SavedViewFilters {
  const out: SavedViewFilters = {};
  if (state.tab !== null) out.tab = state.tab;
  if (state.filter !== "all") out.filter = state.filter;
  const orderedPriorities = PRIORITY_ORDER.filter((p) => state.priorities.has(p));
  if (orderedPriorities.length > 0) out.priorities = orderedPriorities;
  if (state.sort === "priority") out.sort = "priority";
  const trimmedQ = state.q.trim();
  if (trimmedQ !== "") out.q = trimmedQ;
  const sortedHide = [...state.hide].filter(Boolean).sort();
  if (sortedHide.length > 0) out.hide = sortedHide;
  if (state.assignee && state.assignee !== "all") out.assignee = state.assignee;
  if (state.tag && state.tag !== "all") out.tag = state.tag;
  if (state.unresolved) out.unresolved = true;
  return out;
}

/** Converts a SavedViewFilters payload into URLSearchParams, routing through
 *  parseReportsParams so invalid or legacy values fall back to safe defaults. */
export function savedViewFiltersToSearchParams(filters: SavedViewFilters, viewId?: string): URLSearchParams {
  const raw = new URLSearchParams();
  if (filters.tab) raw.set("tab", filters.tab);
  if (filters.filter) raw.set("filter", filters.filter);
  if (filters.priorities && filters.priorities.length > 0) raw.set("priority", filters.priorities.join(","));
  if (filters.sort) raw.set("sort", filters.sort);
  if (filters.q) raw.set("q", filters.q);
  if (filters.hide && filters.hide.length > 0) raw.set("hide", filters.hide.join(","));
  if (filters.assignee) raw.set("assignee", filters.assignee);
  if (filters.tag) raw.set("tag", filters.tag);
  if (filters.unresolved) raw.set("unresolved", "1");

  const parsed = parseReportsParams(raw);
  const next = updateReportsParams(new URLSearchParams(), parsed);
  if (viewId) next.set("view", viewId);
  return next;
}

/** Parses a SavedViewFilters payload into a validated ReportsQueryState via parseReportsParams. */
export function parseSavedViewFilters(filters: SavedViewFilters): ReportsQueryState {
  return parseReportsParams(savedViewFiltersToSearchParams(filters));
}

function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

/**
 * Returns true when the current effective Reports state matches a saved view's
 * stored filters. Deleted tags, removed assignees, hidden/deleted projects, or
 * disabled modules are normalized the same way on both sides so opening a view
 * with stale references never shows a spurious "Modified" badge.
 */
export function reportsStateMatchesFilters(
  current: ReportsQueryState,
  filters: SavedViewFilters,
  opts: {
    isAllProjects?: boolean;
    validProjectIds?: ReadonlySet<string>;
    validMemberIds?: ReadonlySet<string> | null;
    validTagIds?: ReadonlySet<string> | null;
    triageOn?: boolean;
    collaborationOn?: boolean;
  } = {},
): boolean {
  const {
    isAllProjects = false,
    validProjectIds,
    validMemberIds,
    validTagIds,
    triageOn = true,
    collaborationOn = true,
  } = opts;
  const saved = parseSavedViewFilters(filters);

  if (triageOn) {
    const savedTab = saved.tab ?? "inbox";
    const currentTab = current.tab ?? "inbox";
    if (currentTab !== savedTab) return false;
    if (!sameStringSet(current.priorities, saved.priorities)) return false;
    if (current.sort !== saved.sort) return false;
  }

  if (current.filter !== saved.filter) return false;
  if (current.q.trim() !== saved.q.trim()) return false;

  if (isAllProjects) {
    const savedHide = validProjectIds ? new Set([...saved.hide].filter((id) => validProjectIds.has(id))) : saved.hide;
    const currentHide = validProjectIds
      ? new Set([...current.hide].filter((id) => validProjectIds.has(id)))
      : current.hide;
    if (!sameStringSet(currentHide, savedHide)) return false;
  }

  if (triageOn && collaborationOn) {
    if (!isAllProjects) {
      const normalizeAssignee = (val: string) => {
        if (val === "all" || val === "unassigned") return val;
        if (validMemberIds && !validMemberIds.has(val)) return "all";
        return val;
      };
      const normalizeTag = (val: string) => {
        if (val === "all") return "all";
        if (validTagIds && !validTagIds.has(val)) return "all";
        return val;
      };
      if (normalizeAssignee(current.assignee) !== normalizeAssignee(saved.assignee)) return false;
      if (normalizeTag(current.tag) !== normalizeTag(saved.tag)) return false;
    }
    if (current.unresolved !== saved.unresolved) return false;
  }

  return true;
}
