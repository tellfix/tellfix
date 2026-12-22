import type { BackendModule, Issue, IssueListItem, IssueStatus, Me, Project, ReceivedInvite } from "@tellfix/shared";

import { ApiError, api, handleAuthStatus, type IssuePage, type ListIssuesPageOptions } from "./api";
import { modulesFrom } from "./modules";
import type { ReportsQueryState } from "./reports-params";
import { PRIORITIES, TRIAGE_TABS, type TriageTabKey } from "./triage";

/**
 * Short-lived in-memory boot prefetch and project cache, modeled on
 * `issue-cache.ts`. Lets React Router loaders kick off independent boot
 * requests in parallel with `/api/auth/session` without triggering hard
 * `window.location.href` redirects before auth or invite checks complete.
 */
export const FRESH_MS = 15_000;

interface CacheEntry<T> {
  at: number;
  promise: Promise<T>;
  value?: T;
  /** Set once the request has answered, either way. */
  settled?: boolean;
}

interface IssueListEntry extends CacheEntry<IssueListItem[]> {
  sofar?: IssueListItem[];
  listeners: Set<(sofar: IssueListItem[]) => void>;
  /** One per screen that took this read over: whether it has gone away. */
  consumers: Set<() => boolean>;
}

let meEntry: CacheEntry<Partial<Me>> | undefined;
let invitesEntry: CacheEntry<ReceivedInvite[]> | undefined;
let projectsEntry: CacheEntry<Project[]> | undefined;
let knownModules: ReadonlySet<BackendModule> | null = null;
/** Bumped by `clearBootCache`, so a request from before a sign-out that
 *  answers after it can't put the old Account's modules back. */
let generation = 0;

const issueListEntries = new Map<string, IssueListEntry>();
const issuePageEntries = new Map<string, CacheEntry<IssuePage>>();
const issueDetailEntries = new Map<string, CacheEntry<Issue>>();

function isFresh(at: number, now: number): boolean {
  return now - at < FRESH_MS;
}

function rethrowWithRedirects(err: unknown): never {
  if (err instanceof ApiError) {
    handleAuthStatus(err.status);
  }
  throw err;
}

/** Avoids unhandled promise rejections on speculative fire-and-forget prefetches. */
function swallowUnhandled(promise: Promise<unknown>): void {
  void promise.catch(() => undefined);
}

function sweepMap<T extends { at: number }>(map: Map<string, T>, now: number): void {
  for (const [key, entry] of map) {
    if (!isFresh(entry.at, now)) map.delete(key);
  }
}

/** Issue kind expected by `Reports` on the next route load: defaults to `"bug"`
 *  before `/api/me` resolves (matching Tellfix's default `features` module). */
export function defaultIssueKind(): Issue["kind"] | undefined {
  return knownModules === null || knownModules.has("features") ? "bug" : undefined;
}

/** Status filter expected by `Reports` on the next route load: defaults to
 *  `"inbox"` (`["new"]`) before `/api/me` resolves (matching Tellfix's default
 *  `triage` module), or `undefined` when `triage` is known to be disabled. */
export function defaultIssueStatuses(tab?: TriageTabKey | null): readonly IssueStatus[] | undefined {
  if (knownModules !== null && !knownModules.has("triage")) return undefined;
  const activeTab: TriageTabKey = tab ?? "inbox";
  return (TRIAGE_TABS.find((t) => t.key === activeTab) ?? TRIAGE_TABS[0]).statuses;
}

/** The page `Reports` reads first for these URL params: its query exactly, or
 *  the prefetch is wasted. Priority and sort are triage's. */
export function firstIssuesPage(
  params: Pick<ReportsQueryState, "tab" | "filter" | "priorities" | "sort" | "q">,
): Omit<ListIssuesPageOptions, "redirects" | "signal"> {
  const triage = knownModules === null || knownModules.has("triage");
  const priority = PRIORITIES.map((p) => p.value).filter((p) => params.priorities.has(p));
  return {
    kind: defaultIssueKind(),
    status: defaultIssueStatuses(params.tab),
    priority: triage && priority.length > 0 ? priority : undefined,
    filter: params.filter === "all" ? undefined : params.filter,
    sort: triage && params.sort === "priority" ? "priority" : undefined,
    q: params.q.trim() || undefined,
  };
}

/** Starts a non-redirecting `/api/me` prefetch unless one is already fresh. */
export function prefetchMe(now = Date.now()): void {
  if (meEntry && isFresh(meEntry.at, now)) return;
  const entry: CacheEntry<Partial<Me>> = {
    at: now,
    promise: api.getMe({ redirects: false }),
  };
  meEntry = entry;
  const gen = generation;
  entry.promise.then(
    (me) => {
      if (meEntry === entry) entry.value = me;
      if (gen === generation) knownModules = modulesFrom(me);
    },
    () => {
      if (meEntry === entry) meEntry = undefined;
    },
  );
  swallowUnhandled(entry.promise);
}

/** Consumes a fresh prefetched `/api/me` promise, or fetches `/api/me` directly. */
export function consumeMe(now = Date.now()): Promise<Partial<Me>> {
  const entry = meEntry;
  if (entry && isFresh(entry.at, now)) {
    queueMicrotask(() => {
      if (meEntry === entry) meEntry = undefined;
    });
    return entry.promise.catch(rethrowWithRedirects);
  }
  meEntry = undefined;
  const gen = generation;
  return api.getMe().then((me) => {
    if (gen === generation) knownModules = modulesFrom(me);
    return me;
  });
}

/** Starts a non-redirecting `/api/invites` prefetch unless one is already fresh
 *  or the backend is already known not to have the `teams` module. */
export function prefetchInvites(now = Date.now()): void {
  if (knownModules && !knownModules.has("teams")) return;
  if (invitesEntry && isFresh(invitesEntry.at, now)) return;
  const entry: CacheEntry<ReceivedInvite[]> = {
    at: now,
    promise: api.myInvites({ redirects: false }),
  };
  invitesEntry = entry;
  entry.promise.then(
    (invites) => {
      if (invitesEntry === entry) entry.value = invites;
    },
    () => {
      if (invitesEntry === entry) invitesEntry = undefined;
    },
  );
  swallowUnhandled(entry.promise);
}

/** Consumes a fresh prefetched `/api/invites` promise, or fetches directly. */
export function consumeInvites(now = Date.now()): Promise<ReceivedInvite[]> {
  const entry = invitesEntry;
  if (entry && isFresh(entry.at, now)) {
    queueMicrotask(() => {
      if (invitesEntry === entry) invitesEntry = undefined;
    });
    return entry.promise.catch(rethrowWithRedirects);
  }
  invitesEntry = undefined;
  return api.myInvites();
}

/** Starts a non-redirecting `/api/projects` prefetch unless one is already fresh. */
export function prefetchProjects(now = Date.now()): void {
  if (projectsEntry && isFresh(projectsEntry.at, now)) return;
  const entry: CacheEntry<Project[]> = {
    at: now,
    promise: api.listProjects({ redirects: false }),
  };
  projectsEntry = entry;
  entry.promise.then(
    (projects) => {
      if (projectsEntry === entry) entry.value = projects;
    },
    () => {
      if (projectsEntry === entry) projectsEntry = undefined;
    },
  );
  swallowUnhandled(entry.promise);
}

/** Returns the cached project list synchronously if it has already resolved and
 *  is still within the freshness window. */
export function cachedProjects(now = Date.now()): Project[] | null {
  if (projectsEntry && isFresh(projectsEntry.at, now)) {
    return projectsEntry.value ?? null;
  }
  projectsEntry = undefined;
  return null;
}

/** Stores a loaded or mutated project list in the shared cache so `ProjectLayout`
 *  can reuse it without issuing a duplicate `GET /api/projects`. */
export function setCachedProjects(projects: Project[], now = Date.now()): void {
  projectsEntry = {
    at: now,
    promise: Promise.resolve(projects),
    value: projects,
  };
}

/** Returns the shared fresh project promise (joining any in-flight prefetch) or
 *  fetches `api.listProjects()` and caches the result. */
export function loadProjects(now = Date.now()): Promise<Project[]> {
  if (projectsEntry && isFresh(projectsEntry.at, now)) {
    return projectsEntry.promise.catch(rethrowWithRedirects);
  }
  const entry: CacheEntry<Project[]> = {
    at: now,
    promise: api.listProjects(),
  };
  projectsEntry = entry;
  entry.promise.then(
    (projects) => {
      if (projectsEntry === entry) entry.value = projects;
    },
    () => {
      if (projectsEntry === entry) projectsEntry = undefined;
    },
  );
  return entry.promise;
}

function issueListKey(projectId: string, kind?: Issue["kind"]): string {
  return `${projectId}:${kind ?? "all"}`;
}

/** Starts a non-redirecting `api.listIssues` prefetch unless one for the same
 *  list is still on its way. One that already answered is replaced, not
 *  reused: nobody took it, so it may be from before a change. */
export function prefetchIssues(projectId: string, kind?: Issue["kind"], now = Date.now()): void {
  sweepMap(issueListEntries, now);
  const key = issueListKey(projectId, kind);
  const existing = issueListEntries.get(key);
  if (existing && !existing.settled && isFresh(existing.at, now)) return;

  const listeners = new Set<(sofar: IssueListItem[]) => void>();
  const consumers = new Set<() => boolean>();
  // Stops paging between pages, as the screen's own read did: once every
  // screen that took this read over has gone, or, before any has, once the
  // read can't be taken any more or is for a kind the screen won't ask for.
  // A read cut short is dropped, so nobody is handed half a list.
  const stopped = () => {
    const done =
      consumers.size > 0
        ? [...consumers].every((gone) => gone())
        : !isFresh(entry.at, Date.now()) || (knownModules !== null && kind !== defaultIssueKind());
    if (done && issueListEntries.get(key) === entry) issueListEntries.delete(key);
    return done;
  };
  const entry: IssueListEntry = {
    at: now,
    listeners,
    consumers,
    promise: api.listIssues(projectId, {
      kind,
      redirects: false,
      stopped,
      onPage: (sofar) => {
        entry.sofar = sofar;
        for (const fn of listeners) fn(sofar);
      },
    }),
  };
  issueListEntries.set(key, entry);
  entry.promise.then(
    (issues) => {
      entry.settled = true;
      if (issueListEntries.get(key) === entry) entry.value = issues;
      listeners.clear();
    },
    () => {
      entry.settled = true;
      if (issueListEntries.get(key) === entry) issueListEntries.delete(key);
      listeners.clear();
    },
  );
  swallowUnhandled(entry.promise);
}

/** Consumes a matching prefetched `listIssues` promise once (evicting via
 *  microtask so StrictMode double-effects share it while later navigations
 *  fetch fresh), or calls `api.listIssues` directly. */
export function consumeIssues(
  projectId: string,
  opts: { kind?: Issue["kind"]; onPage?: (sofar: IssueListItem[]) => void; stopped?: () => boolean } = {},
  now = Date.now(),
): Promise<IssueListItem[]> {
  const key = issueListKey(projectId, opts.kind);
  const entry = issueListEntries.get(key);
  if (entry && isFresh(entry.at, now)) {
    queueMicrotask(() => {
      if (issueListEntries.get(key) === entry) issueListEntries.delete(key);
    });
    entry.consumers.add(opts.stopped ?? (() => false));
    if (opts.onPage) {
      const notify = opts.onPage;
      const stopped = opts.stopped;
      if (entry.sofar && !stopped?.()) notify(entry.sofar);
      const listener = (sofar: IssueListItem[]) => {
        if (!stopped?.()) notify(sofar);
      };
      entry.listeners.add(listener);
      void entry.promise.finally(() => {
        entry.listeners.delete(listener);
      });
    }
    return entry.promise.catch(rethrowWithRedirects);
  }
  issueListEntries.delete(key);
  return api.listIssues(projectId, opts);
}

function issuePageKey(
  projectId: string,
  opts: Pick<
    ListIssuesPageOptions,
    | "kind"
    | "status"
    | "priority"
    | "filter"
    | "sort"
    | "q"
    | "cursor"
    | "limit"
    | "assigneeId"
    | "tagId"
    | "unresolved"
  >,
): string {
  return JSON.stringify([
    projectId,
    opts.kind ?? null,
    opts.status ? [...opts.status] : null,
    opts.priority?.length ? [...opts.priority] : null,
    opts.filter ?? null,
    opts.sort === "priority" ? "priority" : null,
    opts.q?.trim() || null,
    opts.cursor ?? null,
    opts.limit ?? null,
    opts.assigneeId ?? null,
    opts.tagId ?? null,
    opts.unresolved ?? null,
  ]);
}

/** Starts a non-redirecting single-page `api.listIssuesPage` prefetch unless
 *  one for the same query is still on its way. One that already answered is
 *  replaced, not reused: nobody took it, so it may be from before a change. */
export function prefetchIssuesPage(
  projectId: string,
  opts: Omit<ListIssuesPageOptions, "redirects" | "signal"> = {},
  now = Date.now(),
): void {
  sweepMap(issuePageEntries, now);
  const key = issuePageKey(projectId, opts);
  const existing = issuePageEntries.get(key);
  if (existing && !existing.settled && isFresh(existing.at, now)) return;

  const entry: CacheEntry<IssuePage> = {
    at: now,
    promise: api.listIssuesPage(projectId, { ...opts, redirects: false }),
  };
  issuePageEntries.set(key, entry);
  entry.promise.then(
    (page) => {
      entry.settled = true;
      if (issuePageEntries.get(key) === entry) entry.value = page;
    },
    () => {
      entry.settled = true;
      if (issuePageEntries.get(key) === entry) issuePageEntries.delete(key);
    },
  );
  swallowUnhandled(entry.promise);
}

/** Consumes a matching prefetched `listIssuesPage` promise once (evicting via
 *  microtask so StrictMode double-effects share it while later navigations
 *  fetch fresh), or calls `api.listIssuesPage` directly. */
export function consumeIssuesPage(
  projectId: string,
  opts: Omit<ListIssuesPageOptions, "redirects"> = {},
  now = Date.now(),
): Promise<IssuePage> {
  const key = issuePageKey(projectId, opts);
  const entry = issuePageEntries.get(key);
  if (entry && isFresh(entry.at, now)) {
    queueMicrotask(() => {
      if (issuePageEntries.get(key) === entry) issuePageEntries.delete(key);
    });
    return entry.promise.catch(rethrowWithRedirects);
  }
  issuePageEntries.delete(key);
  return api.listIssuesPage(projectId, opts);
}

/** Starts a non-redirecting `api.getIssue` prefetch unless one for the same
 *  report is still on its way. One that already answered is replaced: nobody
 *  took it, and the report may have been triaged since. */
export function prefetchBootIssue(id: string, now = Date.now()): void {
  sweepMap(issueDetailEntries, now);
  const existing = issueDetailEntries.get(id);
  if (existing && !existing.settled && isFresh(existing.at, now)) return;

  const entry: CacheEntry<Issue> = {
    at: now,
    promise: api.getIssue(id, { redirects: false }),
  };
  issueDetailEntries.set(id, entry);
  entry.promise.then(
    (issue) => {
      entry.settled = true;
      if (issueDetailEntries.get(id) === entry) entry.value = issue;
    },
    () => {
      entry.settled = true;
      if (issueDetailEntries.get(id) === entry) issueDetailEntries.delete(id);
    },
  );
  swallowUnhandled(entry.promise);
}

/** Consumes a matching prefetched `getIssue` promise once (evicting via
 *  microtask so StrictMode double-effects share it while later navigations
 *  fetch fresh), or calls `api.getIssue` directly. */
export function consumeBootIssue(id: string, now = Date.now()): Promise<Issue> {
  const entry = issueDetailEntries.get(id);
  if (entry && isFresh(entry.at, now)) {
    queueMicrotask(() => {
      if (issueDetailEntries.get(id) === entry) issueDetailEntries.delete(id);
    });
    return entry.promise.catch(rethrowWithRedirects);
  }
  issueDetailEntries.delete(id);
  return api.getIssue(id);
}

/** Drops a prefetched report, so the next screen to open it fetches it again:
 *  for when it has just been changed here. */
export function forgetBootIssue(id: string): void {
  issueDetailEntries.delete(id);
}

/** Drops every report list fetched ahead, answered or still on its way, so a
 *  list opened next reads the reports as they are now: for a change (a merge,
 *  or its undo) the list it would show was read before. */
export function forgetIssueLists(): void {
  issueListEntries.clear();
  issuePageEntries.clear();
}

/** Drops the project list, so the next screen to need it fetches it again: for
 *  a change made where no `ProjectLayout` is mounted to update it. */
export function forgetProjects(): void {
  projectsEntry = undefined;
}

/** Clears every cached boot entry and remembered module set (e.g. on logout). */
export function clearBootCache(): void {
  generation += 1;
  meEntry = undefined;
  invitesEntry = undefined;
  projectsEntry = undefined;
  knownModules = null;
  issueListEntries.clear();
  issuePageEntries.clear();
  issueDetailEntries.clear();
}
