import type { BackendModule, Issue, Me, Project, ReceivedInvite } from "@tellfix/shared";

import { ApiError, api, handleAuthStatus } from "./api";
import { modulesFrom } from "./modules";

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
}

interface IssueListEntry extends CacheEntry<Issue[]> {
  sofar?: Issue[];
  listeners: Set<(sofar: Issue[]) => void>;
}

let meEntry: CacheEntry<Partial<Me>> | undefined;
let invitesEntry: CacheEntry<ReceivedInvite[]> | undefined;
let projectsEntry: CacheEntry<Project[]> | undefined;
let knownModules: ReadonlySet<BackendModule> | null = null;

const issueListEntries = new Map<string, IssueListEntry>();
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

/** Starts a non-redirecting `/api/me` prefetch unless one is already fresh. */
export function prefetchMe(now = Date.now()): void {
  if (meEntry && isFresh(meEntry.at, now)) return;
  const entry: CacheEntry<Partial<Me>> = {
    at: now,
    promise: api.getMe({ redirects: false }),
  };
  meEntry = entry;
  entry.promise.then(
    (me) => {
      if (meEntry === entry) entry.value = me;
      knownModules = modulesFrom(me);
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
  return api.getMe().then((me) => {
    knownModules = modulesFrom(me);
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

/** Starts a non-redirecting `api.listIssues` prefetch unless one is already fresh. */
export function prefetchIssues(projectId: string, kind?: Issue["kind"], now = Date.now()): void {
  sweepMap(issueListEntries, now);
  const key = issueListKey(projectId, kind);
  const existing = issueListEntries.get(key);
  if (existing && isFresh(existing.at, now)) return;

  const listeners = new Set<(sofar: Issue[]) => void>();
  const entry: IssueListEntry = {
    at: now,
    listeners,
    promise: api.listIssues(projectId, {
      kind,
      redirects: false,
      onPage: (sofar) => {
        entry.sofar = sofar;
        for (const fn of listeners) fn(sofar);
      },
    }),
  };
  issueListEntries.set(key, entry);
  entry.promise.then(
    (issues) => {
      if (issueListEntries.get(key) === entry) entry.value = issues;
      listeners.clear();
    },
    () => {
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
  opts: { kind?: Issue["kind"]; onPage?: (sofar: Issue[]) => void; stopped?: () => boolean } = {},
  now = Date.now(),
): Promise<Issue[]> {
  const key = issueListKey(projectId, opts.kind);
  const entry = issueListEntries.get(key);
  if (entry && isFresh(entry.at, now)) {
    queueMicrotask(() => {
      if (issueListEntries.get(key) === entry) issueListEntries.delete(key);
    });
    if (opts.onPage) {
      const notify = opts.onPage;
      const stopped = opts.stopped;
      if (entry.sofar && !stopped?.()) notify(entry.sofar);
      const listener = (sofar: Issue[]) => {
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

/** Starts a non-redirecting `api.getIssue` prefetch unless one is already fresh. */
export function prefetchBootIssue(id: string, now = Date.now()): void {
  sweepMap(issueDetailEntries, now);
  const existing = issueDetailEntries.get(id);
  if (existing && isFresh(existing.at, now)) return;

  const entry: CacheEntry<Issue> = {
    at: now,
    promise: api.getIssue(id, { redirects: false }),
  };
  issueDetailEntries.set(id, entry);
  entry.promise.then(
    (issue) => {
      if (issueDetailEntries.get(id) === entry) entry.value = issue;
    },
    () => {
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

/** Clears every cached boot entry and remembered module set (e.g. on logout). */
export function clearBootCache(): void {
  meEntry = undefined;
  invitesEntry = undefined;
  projectsEntry = undefined;
  knownModules = null;
  issueListEntries.clear();
  issueDetailEntries.clear();
}
