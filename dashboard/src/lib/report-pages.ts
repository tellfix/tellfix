import type { IssueListItem, IssuePriority } from "@tellfix/shared";

import type { IssueSort } from "./api";

/** Where a page ends: the API pages newest first by `createdAt`, then `id`,
 *  or priority-first by `priority`, then `createdAt`, then `id`. */
export type PagePlace = Pick<IssueListItem, "createdAt" | "id"> & { priority?: IssuePriority };

const PRIORITY_RANK: Record<IssuePriority, number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
  none: 4,
};

/** The pages of one project's reports read so far, for one list. */
export interface ProjectPage<T extends IssueListItem = IssueListItem> {
  issues: T[];
  /** The cursor of the next page; null when none follows. */
  next: string | null;
  /** How many match in all (the first page says), or null when unknown. */
  total: number | null;
  /** The last report the API sent: where `next` reads on from. Kept when
   *  that report leaves the list (triaged to another tab). */
  last: PagePlace | null;
}

/** The API's order: newest first, and on the same instant the higher id. */
export function newerFirst(a: PagePlace, b: PagePlace): number {
  return b.createdAt.localeCompare(a.createdAt) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

/** The API's priority order: urgent..none, then newest first, then higher id. */
export function priorityFirst(a: PagePlace, b: PagePlace): number {
  const rankA = PRIORITY_RANK[a.priority ?? "none"];
  const rankB = PRIORITY_RANK[b.priority ?? "none"];
  return rankA - rankB || newerFirst(a, b);
}

function pageOrder(sort: IssueSort = "newest"): (a: PagePlace, b: PagePlace) => number {
  return sort === "priority" ? priorityFirst : newerFirst;
}

/** A project's first page, as the API answered it. */
export function firstPage<T extends IssueListItem>(page: {
  issues: T[];
  next: string | null;
  total: number | null;
}): ProjectPage<T> {
  return { issues: page.issues, next: page.next, total: page.total, last: page.issues.at(-1) ?? null };
}

/** The next page after the ones read: a report already listed (put back by
 *  an undo) is not listed twice. */
export function appendPage<T extends IssueListItem>(
  page: ProjectPage<T> | undefined,
  more: { issues: T[]; next: string | null; total: number | null },
): ProjectPage<T> {
  if (!page) return firstPage(more);
  const listed = new Set(page.issues.map((i) => i.id));
  return {
    issues: [...page.issues, ...more.issues.filter((i) => !listed.has(i.id))],
    next: more.next,
    total: page.total ?? more.total,
    last: more.issues.at(-1) ?? page.last,
  };
}

/** The earliest place any of these projects' unread pages could start: a
 *  report after it may yet have earlier ones, unread, from another project.
 *  Null when every project has been read to its end. */
export function readBoundary(
  projectIds: readonly string[],
  pages: Readonly<Record<string, ProjectPage>>,
  sort: IssueSort = "newest",
): PagePlace | null {
  const compare = pageOrder(sort);
  let boundary: PagePlace | null = null;
  for (const id of projectIds) {
    const page = pages[id];
    if (!page?.next || !page.last) continue;
    if (!boundary || compare(page.last, boundary) < 0) boundary = page.last;
  }
  return boundary;
}

/** Whether a report sits at or above the boundary: shown, it can't later have
 *  an unread report from another project land above it. */
export function withinBoundary(issue: PagePlace, boundary: PagePlace | null, sort: IssueSort = "newest"): boolean {
  return !boundary || pageOrder(sort)(issue, boundary) <= 0;
}

/** Every project's reports read so far, in the API's order. */
export function mergePages(
  projectIds: readonly string[],
  pages: Readonly<Record<string, ProjectPage>>,
  sort: IssueSort = "newest",
): IssueListItem[] {
  const [only] = projectIds;
  // one project's pages are already in order
  if (projectIds.length === 1 && only !== undefined) return pages[only]?.issues ?? [];
  return projectIds.flatMap((id) => pages[id]?.issues ?? []).sort(pageOrder(sort));
}

/** The pages with reports changed here (a triage): each stays where it still
 *  `belongs` (to the tab, the search) and leaves, uncounted, where it doesn't.
 *  The same pages when none of them was listed. */
export function applyChanges<T extends IssueListItem>(
  pages: Readonly<Record<string, ProjectPage>>,
  changed: ReadonlyMap<string, T>,
  belongs: (issue: T) => boolean,
): Readonly<Record<string, ProjectPage>> {
  let touched = false;
  const next: Record<string, ProjectPage> = {};
  for (const [id, page] of Object.entries(pages)) {
    let removed = 0;
    let hit = false;
    const issues: IssueListItem[] = [];
    for (const issue of page.issues) {
      const update = changed.get(issue.id);
      if (!update) {
        issues.push(issue);
        continue;
      }
      hit = true;
      if (belongs(update)) issues.push(update);
      else removed += 1;
    }
    touched ||= hit;
    next[id] = hit ? { ...page, issues, total: page.total === null ? null : Math.max(0, page.total - removed) } : page;
  }
  return touched ? next : pages;
}

/** The pages with reports put back (an undo): listed ones change as with
 *  `applyChanges`, and one that `returns` (it belongs, and the search finds
 *  it) but isn't listed comes back in its place, unless that place is past
 *  the pages read: its own page brings it. */
export function restoreRows<T extends IssueListItem>(
  pages: Readonly<Record<string, ProjectPage>>,
  restored: ReadonlyMap<string, T>,
  belongs: (issue: T) => boolean,
  returns: (issue: T) => boolean = belongs,
  sort: IssueSort = "newest",
): Readonly<Record<string, ProjectPage>> {
  const compare = pageOrder(sort);
  const changed = applyChanges(pages, restored, belongs);
  const listed = new Set(Object.values(changed).flatMap((page) => page.issues.map((i) => i.id)));
  let touched = changed !== pages;
  const next: Record<string, ProjectPage> = { ...changed };
  for (const issue of restored.values()) {
    const page = next[issue.projectId];
    if (!page || listed.has(issue.id) || !belongs(issue) || !returns(issue)) continue;
    if (page.next && page.last && compare(issue, page.last) > 0) continue;
    next[issue.projectId] = {
      ...page,
      issues: [...page.issues, issue].sort(compare),
      total: page.total === null ? null : page.total + 1,
    };
    touched = true;
  }
  return touched ? next : pages;
}
