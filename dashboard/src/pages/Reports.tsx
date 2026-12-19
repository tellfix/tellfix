import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Camera, Copy, Mic, Play, Search, Video } from "lucide-react";
import type { Issue, IssueTriagePatch } from "@tellfix/shared";

import { BulkBar } from "../components/BulkBar";
import { EmptyState } from "../components/EmptyState";
import { InstallSnippet } from "../components/InstallSnippet";
import { PriorityIcon, StatusDot } from "../components/TriageControls";
import { Button } from "../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { Select } from "../components/ui/select";
import { Loading } from "../components/ui/loading";
import { Kbd, Tip } from "../components/ui/tooltip";
import { api, isAuthRedirect } from "../lib/api";
import {
  type IndexedIssue,
  indexIssue,
  issueTitle,
  matchesIssue,
  newestFirst,
  REPORT_FILTERS,
  type ReportFilterKey,
  shownFilters,
} from "../lib/issue";
import { priorityLabel, statusLabel, TRIAGE_TABS, byPriority, type TriageTabKey } from "../lib/triage";
import { ALL_PROJECTS, useProject } from "../lib/useProject";
import { cn, isToday, timeAgo } from "../lib/utils";
import { useModules } from "../lib/modules";
import { hoverIntent } from "../lib/intent";
import { forgetIssue, prefetchIssue } from "../lib/issue-cache";
import { notForShortcuts, shortcutKey, useShortcut } from "../lib/keys";
import { readFrom, readTab, stepIndex, type Queue } from "../lib/queue";

/** Evidence readout: what the report captured, as a quiet label. Red only for errors. */
function Chip({ error, children }: { error?: boolean; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-xs leading-none",
        error ? "text-error" : "text-muted",
      )}
    >
      {children}
    </span>
  );
}

function GroupLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="mb-2 mt-6 px-0.5 text-xs text-muted first:mt-0">
      {children}
    </div>
  );
}

const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_INDEX: ReadonlyMap<string, IndexedIssue> = new Map();

/** Wait briefly before sending a search query so rapid typing fires one request. */
export const SEARCH_DEBOUNCE_MS = 200;

interface ProjectPageState {
  issues: Issue[];
  next: string | null;
  total: number | null;
}

interface ReportsResult {
  scope: string;
  tab: TriageTabKey;
  q: string;
  pages: Record<string, ProjectPageState>;
  issues: Issue[];
  issueIndex: Map<string, IndexedIssue>;
  loadingMore: boolean;
  error?: string;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/** Update the issue index incrementally: reuse entries for unchanged Issue
 *  references and run `indexIssue` only on newly arrived or updated rows. */
function updateIssueIndex(
  prevIssues: readonly Issue[] | undefined,
  prevIndex: ReadonlyMap<string, IndexedIssue> | undefined,
  nextIssues: readonly Issue[],
): Map<string, IndexedIssue> {
  const prevById = prevIssues && prevIndex ? new Map(prevIssues.map((i) => [i.id, i])) : null;
  const next = new Map<string, IndexedIssue>();
  for (const issue of nextIssues) {
    const cached = prevById?.get(issue.id) === issue ? prevIndex?.get(issue.id) : undefined;
    next.set(issue.id, cached ?? indexIssue(issue));
  }
  return next;
}

/** Combine loaded pages across shown projects. Single-project responses arrive
 *  newest-first from the API, so skip redundant full-array sorting there. */
function mergeProjectIssues(
  shown: readonly { id: string }[],
  pages: Record<string, ProjectPageState>,
): Issue[] {
  const [only] = shown;
  if (shown.length === 1 && only) {
    return pages[only.id]?.issues ?? [];
  }
  return newestFirst(shown.flatMap((p) => pages[p.id]?.issues ?? []));
}

function splitByToday(issues: readonly Issue[]): { today: Issue[]; earlier: Issue[] } {
  const now = new Date();
  const today: Issue[] = [];
  const earlier: Issue[] = [];
  for (const issue of issues) {
    if (isToday(issue.createdAt, now)) today.push(issue);
    else earlier.push(issue);
  }
  return { today, earlier };
}

const ReportRow = memo(function ReportRow({
  issue,
  title,
  path,
  reporter,
  projectLabel,
  triage,
  queue,
  onOpen,
}: {
  issue: Issue;
  title: string;
  path: string;
  reporter: string;
  projectLabel?: string;
  triage: boolean;
  /** The list as shown, so the report can step through it. */
  queue: Queue;
  /** Notes the row being left, for the browser's Back to come back to. */
  onOpen: (id: string) => void;
}) {
  const to = `/projects/${issue.projectId}/issues/${issue.id}`;
  const errorCount = issue.metadata.consoleErrors.length;
  // The project pins the domain, so the meta line shows only the path (or an
  // app's screen) - and not even that when issueTitle already fell back to it.
  // In the all view the project name leads the meta line instead.
  const meta = [
    ...(projectLabel ? [projectLabel] : []),
    ...(path ? [path] : []),
    ...(reporter ? [reporter] : []),
  ];
  const thumb = issue.crop?.url ?? issue.screenshot?.url;
  // A row the pointer rests on, or J lands on, is fetched before it's opened,
  // so the report paints at once instead of through a skeleton.
  const intent = useMemo(() => hoverIntent(() => prefetchIssue(issue.id)), [issue.id]);
  useEffect(() => intent.leave, [intent]);
  return (
    <Link
      to={to}
      state={{ queue }}
      onClick={() => onOpen(issue.id)}
      onPointerEnter={(e) => e.pointerType === "mouse" && intent.enter()}
      onPointerLeave={intent.leave}
      onFocus={() => prefetchIssue(issue.id)}
      data-row
      // its row draws the focus (below), so it takes the whole row, tick box and all
      className="group flex items-center gap-3.5 px-4 py-2.5 focus-visible:outline-none"
    >
      <span className="relative h-14 w-24 shrink-0 overflow-hidden rounded-lg bg-background">
        {thumb ? (
          <img src={thumb} alt="" loading="lazy" className="h-full w-full object-cover object-top" />
        ) : issue.video?.url ? (
          // no stored poster - let the browser paint the first video frame
          <video
            src={`${issue.video.url}#t=0.1`}
            preload="metadata"
            muted
            playsInline
            tabIndex={-1}
            aria-hidden
            className="pointer-events-none h-full w-full object-cover object-top"
          />
        ) : (
          <span className="grid h-full w-full place-items-center text-muted">
            <Video className="h-4 w-4" />
          </span>
        )}
        {(issue.session ?? issue.video) && (
          <span className="absolute inset-0 grid place-items-center">
            <span className="grid size-6 place-items-center rounded-full bg-brand text-on-brand">
              <Play className="h-3 w-3" />
            </span>
          </span>
        )}
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-2">
        {triage && (
          <Tip label={statusLabel(issue.status)}>
            <span className="flex">
              <StatusDot status={issue.status} />
            </span>
          </Tip>
        )}
        {triage && issue.priority !== "none" && (
          <Tip label={`${priorityLabel(issue.priority)} priority`}>
            <span className="flex">
              <PriorityIcon priority={issue.priority} />
            </span>
          </Tip>
        )}
        <span className="truncate text-sm text-emphasis">{title}</span>
        {meta.length > 0 && (
          <span className="hidden min-w-0 truncate text-xs text-muted sm:block">
            {meta.join(" · ")}
          </span>
        )}
      </span>
      <span className="hidden shrink-0 items-center gap-1.5 sm:flex">
        {issue.session && (
          <Chip>
            <Play className="h-2.5 w-2.5" aria-hidden />
            replay
          </Chip>
        )}
        {issue.video && (
          <Chip>
            <Video className="h-2.5 w-2.5" aria-hidden />
            rec
          </Chip>
        )}
        {issue.audio && (
          <Chip>
            <Mic className="h-2.5 w-2.5" aria-hidden />
            voice
          </Chip>
        )}
      </span>
      {issue.similarCount !== undefined && issue.similarCount > 0 && (
        <Tip label="Open reports that look like the same problem">
          <span className="flex">
            <Chip>
              <Copy className="h-2.5 w-2.5" aria-hidden />
              {issue.similarCount} <span className="sr-only sm:not-sr-only">similar</span>
            </Chip>
          </span>
        </Tip>
      )}
      {errorCount > 0 && (
        // just the count on a phone, so a big one can't squeeze the title out
        <Chip error>
          {errorCount}{" "}
          <span className="sr-only sm:not-sr-only">{errorCount === 1 ? "error" : "errors"}</span>
        </Chip>
      )}
      <span className="w-14 shrink-0 text-right text-xs text-muted">
        {timeAgo(issue.createdAt)}
      </span>
    </Link>
  );
});

const ReportListItem = memo(function ReportListItem({
  issue,
  title,
  path,
  reporter,
  projectLabel,
  isSelected,
  anySelected,
  onToggle,
  locked,
  queue,
  onOpen,
}: {
  issue: Issue;
  title: string;
  path: string;
  reporter: string;
  projectLabel?: string;
  isSelected: boolean;
  anySelected: boolean;
  onToggle?: (id: string) => void;
  locked: boolean;
  queue: Queue;
  onOpen: (id: string) => void;
}) {
  return (
    <li
      data-issue={issue.id}
      className={cn(
        // a row moved to with J stops clear of the floating bulk bar and the phone's sticky header
        "group/row flex scroll-mt-16 scroll-mb-24 items-center",
        // the whole row lights on hover, tick box and all, not just the link beside it
        "hover:bg-interactive-hover",
        // J and K land on its link: the browser's own focus outline, drawn inside,
        // where the list's clipped corners can't cut it, and the lift of a hover -
        // unless it's ticked, which keeps its own colour
        "has-[a[data-row]:focus-visible]:[outline:auto] has-[a[data-row]:focus-visible]:[outline-offset:-2px]",
        // the row just come back to, lit until focus moves on: by mouse, focus isn't drawn
        isSelected
          ? "bg-interactive-hover"
          : "has-[a[data-row]:focus-visible]:bg-interactive-hover data-returned:bg-interactive-hover",
      )}
    >
      {/* outside the row link, so ticking never opens the report */}
      {onToggle && (
        <label className="flex cursor-pointer items-center self-stretch pl-4">
          <input
            type="checkbox"
            checked={isSelected}
            disabled={locked}
            onChange={() => onToggle(issue.id)}
            aria-label={`Select "${title}"`}
            className={cn(
              "size-3.5 accent-current",
              // shown on the row J/K is on too, for X to tick
              !anySelected &&
                "opacity-0 group-hover/row:opacity-100 group-has-[a[data-row]:focus-visible]/row:opacity-100 focus-visible:opacity-100",
            )}
          />
        </label>
      )}
      <div className="min-w-0 flex-1">
        <ReportRow
          issue={issue}
          title={title}
          path={path}
          reporter={reporter}
          projectLabel={projectLabel}
          triage={Boolean(onToggle)}
          queue={queue}
          onOpen={onOpen}
        />
      </div>
    </li>
  );
});

function ReportList({
  issues,
  issueIndex,
  projectNames,
  selected,
  onToggle,
  locked = false,
  queue,
  onOpen,
}: {
  issues: Issue[];
  issueIndex: ReadonlyMap<string, IndexedIssue>;
  queue: Queue;
  onOpen: (id: string) => void;
  /** Present in the all-projects view: id → name for the row meta line. */
  projectNames?: Map<string, string>;
  selected: ReadonlySet<string>;
  /** Absent when the backend has no triage: nothing to select rows for. */
  onToggle?: (id: string) => void;
  /** A bulk change is out: the ticks it applies to stay as they are. */
  locked?: boolean;
}) {
  const anySelected = selected.size > 0;
  return (
    <ul className="overflow-hidden rounded-xl bg-elevated">
      {issues.map((issue) => {
        const indexed = issueIndex.get(issue.id);
        return (
          <ReportListItem
            key={issue.id}
            issue={issue}
            title={indexed?.title ?? issueTitle(issue)}
            path={indexed?.path ?? ""}
            reporter={indexed?.reporter ?? ""}
            projectLabel={projectNames?.get(issue.projectId)}
            isSelected={selected.has(issue.id)}
            anySelected={anySelected}
            onToggle={onToggle}
            locked={locked}
            queue={queue}
            onOpen={onOpen}
          />
        );
      })}
    </ul>
  );
}

export function Reports() {
  const { project, projects } = useProject();
  const { has } = useModules();
  // Without triage every report stays as it arrived: one list, no tabs.
  const triageOn = has("triage");
  // Feature requests are tracked under Features, when there is one.
  const featuresOn = has("features");
  const [pickedFilter, setFilter] = useState<ReportFilterKey>("all");
  // Both keyed by scope, so another project starts on its default tab with
  // nothing ticked. No tab picked yet means it follows the data (defaultTab).
  const location = useLocation();
  // a report sent back here names the tab it was opened from
  const [picked, setPicked] = useState<{ scope: string; tab: TriageTabKey } | null>(() => {
    const tab = readTab(location.state);
    return tab ? { scope: project?.id ?? ALL_PROJECTS, tab } : null;
  });
  const [ticks, setTicks] = useState<{ scope: string; ids: ReadonlySet<string> } | null>(null);
  const [sort, setSort] = useState<"newest" | "priority">("newest");
  // keyed by scope too: another project doesn't inherit this one's error
  const [bulkState, setBulk] = useState<{ scope: string; busy: boolean; error: string | null } | null>(
    null,
  );
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  // all-projects view: ids unticked in the Projects dropdown
  const [hiddenProjects, setHiddenProjects] = useState<ReadonlySet<string>>(new Set());
  // keyed by (scope, tab, q) so switching projects, tabs, or searches reads as
  // loading rather than stale data
  const [result, setResult] = useState<ReportsResult | null>(null);

  const scope = project?.id ?? ALL_PROJECTS;
  const activeTab: TriageTabKey = !triageOn ? "all" : picked?.scope === scope ? picked.tab : "inbox";
  const tabDef = useMemo(
    () => TRIAGE_TABS.find((t) => t.key === activeTab) ?? TRIAGE_TABS[0],
    [activeTab],
  );
  const lists = useRef<HTMLDivElement>(null);
  const loadMoreController = useRef<AbortController | null>(null);
  // "/" goes to search, as in most tools that have one; Escape leaves it
  const search = useRef<HTMLInputElement>(null);
  const toSearch = useCallback(() => search.current?.focus(), []);
  useShortcut("/", toSearch);
  const firstTick = useCallback(() => lists.current?.querySelector<HTMLInputElement>('input[type="checkbox"]'), []);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === debouncedQuery) return;
    const id = window.setTimeout(() => setDebouncedQuery(trimmed), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [query, debouncedQuery]);

  // Back from a report, the list picks up at that report's row, not at the top:
  // once, when the list first arrives, whether or not that report is still in it.
  const from = readFrom(location.state);
  const returned = useRef(false);
  useEffect(() => {
    if (!from || returned.current || !result || result.scope !== scope || result.tab !== activeTab || result.q !== debouncedQuery) {
      return;
    }
    const row = lists.current?.querySelector<HTMLElement>(`li[data-issue="${CSS.escape(from)}"] a[data-row]`);
    returned.current = true;
    const li = row?.closest("li");
    if (!row || !li) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "center" });
    li.dataset.returned = "";
    row.addEventListener("blur", () => delete li.dataset.returned, { once: true });
  }, [from, result, scope, activeTab, debouncedQuery]);

  // Opening a row notes it, and the tab, on this list's own history entry, so
  // the browser's Back comes back to both, as the report's own link does.
  const navigate = useNavigate();

  // J/K move through the rows, as on a report; Enter opens one (it's a link);
  // X ticks it. No animation: these are keys, pressed many times a day.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const box = lists.current;
      const key = shortcutKey(e);
      if (!box || notForShortcuts(e) || (key !== "j" && key !== "k" && key !== "x")) return;
      const rows = [...box.querySelectorAll<HTMLElement>("a[data-row]")];
      // the row with focus anywhere in it: its link, or its tick box
      const current = rows.findIndex((row) => row.closest("li")?.contains(document.activeElement));
      if (key === "x") {
        rows[current]?.closest("li")?.querySelector<HTMLInputElement>('input[type="checkbox"]')?.click();
        return;
      }
      const to = stepIndex(current, rows.length, key);
      const row = to === null ? undefined : rows[to];
      if (!row) return;
      e.preventDefault();
      row.focus({ preventScroll: true });
      row.scrollIntoView({ block: "nearest" });
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    loadMoreController.current?.abort();
    loadMoreController.current = null;
    // With features on, a feature request lives on the Features board, so
    // only bugs are read at all.
    const kind = featuresOn ? "bug" : undefined;
    const shown = project ? [project] : projects;
    const q = debouncedQuery || undefined;
    Promise.all(
      shown.map((p) =>
        api
          .listIssuesPage(p.id, {
            kind,
            status: tabDef.statuses,
            q,
            signal: controller.signal,
          })
          .then((page) => [p.id, page] as const),
      ),
    )
      .then((entries) => {
        if (cancelled) return;
        const pages: Record<string, ProjectPageState> = {};
        for (const [id, page] of entries) {
          pages[id] = { issues: page.issues, next: page.next, total: page.total };
        }
        const merged = mergeProjectIssues(shown, pages);
        setResult({
          scope,
          tab: activeTab,
          q: debouncedQuery,
          pages,
          issues: merged,
          issueIndex: updateIssueIndex(undefined, undefined, merged),
          loadingMore: false,
        });
      })
      .catch((e: Error) => {
        // A 401/402 is already navigating away; rendering it just flashes a
        // red banner over a page that is about to be replaced.
        if (cancelled || isAbortError(e) || isAuthRedirect(e)) return;
        setResult({
          scope,
          tab: activeTab,
          q: debouncedQuery,
          pages: {},
          issues: [],
          issueIndex: new Map(),
          loadingMore: false,
          error: e.message,
        });
      });
    return () => {
      cancelled = true;
      controller.abort();
      loadMoreController.current?.abort();
      loadMoreController.current = null;
    };
  }, [project, projects, scope, featuresOn, activeTab, tabDef.statuses, debouncedQuery]);

  const current =
    result && result.scope === scope && result.tab === activeTab && result.q === debouncedQuery
      ? result
      : null;
  const issues = current && !current.error ? current.issues : null;
  const bulk = bulkState?.scope === scope ? bulkState : { busy: false, error: null };
  const error = current?.error ?? null;
  const projectNames = useMemo(
    () => (project ? undefined : new Map(projects.map((p) => [p.id, p.name]))),
    [project, projects],
  );
  const issueIndex: ReadonlyMap<string, IndexedIssue> = current?.issueIndex ?? EMPTY_INDEX;
  const visibleFilters = useMemo(() => (issues ? shownFilters(issues) : []), [issues]);
  const filter = useMemo<ReportFilterKey>(() => {
    if (!issues) return pickedFilter;
    return visibleFilters.some((f) => f.key === pickedFilter) ? pickedFilter : "all";
  }, [issues, pickedFilter, visibleFilters]);
  const active = useMemo(
    () => REPORT_FILTERS.find((f) => f.key === filter) ?? REPORT_FILTERS[0],
    [filter],
  );
  // all view: apply the project tick/untick before anything else, so the
  // filter buttons and counts reflect what's actually on screen
  const hidden = project ? undefined : hiddenProjects;
  const visibleProjects = useMemo(
    () => (project ? [project] : projects.filter((p) => !hiddenProjects.has(p.id))),
    [project, projects, hiddenProjects],
  );
  const scoped = useMemo(
    () => issues?.filter((i) => !hidden?.has(i.projectId)) ?? null,
    [issues, hidden],
  );
  const totalCount = useMemo(() => {
    if (!current || current.error) return null;
    let sum = 0;
    for (const p of visibleProjects) {
      const page = current.pages[p.id];
      if (!page) continue;
      sum += page.total ?? page.issues.length;
    }
    return sum;
  }, [current, visibleProjects]);
  const hasMore = useMemo(
    () => Boolean(current && !current.error && visibleProjects.some((p) => Boolean(current.pages[p.id]?.next))),
    [current, visibleProjects],
  );
  const tabIssues = useMemo(
    () => (scoped ? scoped.filter(tabDef.match) : null),
    [scoped, tabDef],
  );
  const filterCounts = useMemo(() => {
    const counts: Record<ReportFilterKey, number> = { all: 0, replay: 0, video: 0, errors: 0, crash: 0 };
    if (!tabIssues) return counts;
    for (const issue of tabIssues) {
      for (const { key, match } of REPORT_FILTERS) {
        if (match(issue)) counts[key] += 1;
      }
    }
    return counts;
  }, [tabIssues]);
  const filtered = useMemo(() => {
    if (!tabIssues) return null;
    const q = query.trim().toLowerCase();
    // Once the server has answered for this exact query, trust its results
    // (which also search console errors and transcripts). Filter client-side
    // only while typing ahead of the debounced server request.
    const clientSearch = q.length > 0 && q !== debouncedQuery.toLowerCase();
    if (!clientSearch && active.key === "all") return tabIssues;
    const { match: matchesFilter } = active;
    return tabIssues.filter((issue) => {
      if (!matchesFilter(issue)) return false;
      if (!clientSearch) return true;
      const indexed = issueIndex.get(issue.id);
      return indexed ? indexed.searchHaystack.includes(q) : matchesIssue(issue, q);
    });
  }, [tabIssues, active, query, debouncedQuery, issueIndex]);
  const visible = useMemo(
    () => (filtered && sort === "priority" ? byPriority(filtered) : filtered),
    [filtered, sort],
  );
  const { today, earlier } = useMemo(() => {
    if (!visible || sort === "priority") {
      return { today: [] as Issue[], earlier: [] as Issue[] };
    }
    return splitByToday(visible);
  }, [visible, sort]);
  // group headers only when they separate something, and only in time order
  const grouped = sort === "newest" && today.length > 0 && earlier.length > 0;
  const selected: ReadonlySet<string> = ticks?.scope === scope ? ticks.ids : EMPTY_SET;
  // a ticked row that has left the view (another tab, a search) isn't edited
  const ticked = useMemo(
    () => visible?.filter((i) => selected.has(i.id)).map((i) => i.id) ?? [],
    [visible, selected],
  );
  // what a report opened from here steps through: this list, in this order
  const queue = useMemo<Queue>(
    () => ({
      items: (visible ?? []).map(({ id, projectId }) => ({ id, projectId })),
      back: location.pathname,
      ...(triageOn && { tab: activeTab }),
    }),
    [visible, location.pathname, triageOn, activeTab],
  );
  const noteOpened = useCallback(
    (id: string) => {
      void navigate(location.pathname, { replace: true, state: { tab: activeTab, from: id } });
    },
    [navigate, location.pathname, activeTab],
  );
  const setSelected = useCallback(
    (ids: ReadonlySet<string>) => {
      setTicks({ scope, ids });
      // the error was about the last change to a selection that is now another
      setBulk((prev) => (prev?.busy ? prev : null));
    },
    [scope],
  );
  const toggle = useCallback(
    (id: string) => {
      if (bulk.busy) return;
      setTicks((prev) => {
        const next = new Set(prev?.scope === scope ? prev.ids : EMPTY_SET);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return { scope, ids: next };
      });
      setBulk((prev) => (prev?.busy ? prev : null));
    },
    [bulk.busy, scope],
  );

  if (error) {
    return (
      <div className="flex flex-1 items-center justify-center p-6">
        <p className="text-sm text-error">{error}</p>
      </div>
    );
  }

  const projectReportCount = (p: { issueCount?: number; featureRequestCount?: number }) =>
    p.issueCount === undefined
      ? undefined
      : featuresOn
        ? Math.max(0, p.issueCount - (p.featureRequestCount ?? 0))
        : p.issueCount;

  // All view with nothing anywhere: no snippet (it's per-project).
  const isAllProjectsEmpty =
    !project &&
    !query.trim() &&
    !debouncedQuery &&
    hiddenProjects.size === 0 &&
    issues !== null &&
    issues.length === 0 &&
    (projects.every((p) => projectReportCount(p) === 0) ||
      (projects.every((p) => projectReportCount(p) === undefined) && activeTab === "all"));

  if (isAllProjectsEmpty) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 py-16">
        <EmptyState icon={<Camera />} title="No reports yet">
          <p className="mt-1 text-sm text-muted">
            Reports from all your projects land here as end-users send them.
          </p>
        </EmptyState>
      </div>
    );
  }

  // First-run: the snippet lives where the first report will land.
  const singleProjectCount = project ? projectReportCount(project) : undefined;
  const isProjectEmpty =
    Boolean(project) &&
    !query.trim() &&
    !debouncedQuery &&
    issues !== null &&
    issues.length === 0 &&
    (singleProjectCount === 0 || (singleProjectCount === undefined && activeTab === "all"));

  if (isProjectEmpty && project) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 py-16">
        <div className="w-full max-w-lg">
          <EmptyState icon={<Camera />} title="Waiting for the first report">
            <p className="mt-1 text-sm text-muted">
              Paste this into your app, just before <code>&lt;/body&gt;</code>.
              Reports land here as end-users send them. Lock reporting to your own domains in{" "}
              <Link to={`/projects/${project.id}/settings`} className="text-emphasis underline underline-offset-4">
                Settings
              </Link>
              .
            </p>
          </EmptyState>
          <div className="mt-6">
            <InstallSnippet projectKey={project.key} />
          </div>
        </div>
      </div>
    );
  }

  async function loadMore() {
    if (!current || current.loadingMore) return;
    const moreProjects = visibleProjects.flatMap((p) => {
      const cursor = current.pages[p.id]?.next;
      return cursor ? [{ id: p.id, cursor }] : [];
    });
    if (moreProjects.length === 0) return;

    const controller = new AbortController();
    loadMoreController.current?.abort();
    loadMoreController.current = controller;

    const kind = featuresOn ? "bug" : undefined;
    const shown = project ? [project] : projects;
    const q = debouncedQuery || undefined;
    const reqScope = scope;
    const reqTab = activeTab;
    const reqQ = debouncedQuery;

    setResult((prev) =>
      prev && prev.scope === reqScope && prev.tab === reqTab && prev.q === reqQ
        ? { ...prev, loadingMore: true }
        : prev,
    );

    try {
      const entries = await Promise.all(
        moreProjects.map(({ id, cursor }) =>
          api
            .listIssuesPage(id, {
              kind,
              status: tabDef.statuses,
              q,
              cursor,
              signal: controller.signal,
            })
            .then((page) => [id, page] as const),
        ),
      );
      if (controller.signal.aborted) return;
      setResult((prev) => {
        if (!prev || prev.scope !== reqScope || prev.tab !== reqTab || prev.q !== reqQ) return prev;
        const nextPages: Record<string, ProjectPageState> = { ...prev.pages };
        for (const [id, page] of entries) {
          const existing = nextPages[id];
          nextPages[id] = {
            issues: existing ? [...existing.issues, ...page.issues] : page.issues,
            next: page.next,
            total: existing?.total ?? page.total,
          };
        }
        const nextIssues = mergeProjectIssues(shown, nextPages);
        return {
          ...prev,
          pages: nextPages,
          issues: nextIssues,
          issueIndex: updateIssueIndex(prev.issues, prev.issueIndex, nextIssues),
          loadingMore: false,
        };
      });
    } catch (e) {
      if (controller.signal.aborted || isAbortError(e) || isAuthRedirect(e)) return;
      setResult((prev) =>
        prev && prev.scope === reqScope && prev.tab === reqTab && prev.q === reqQ
          ? { ...prev, loadingMore: false, error: (e as Error).message }
          : prev,
      );
    } finally {
      if (loadMoreController.current === controller) {
        loadMoreController.current = null;
      }
    }
  }

  async function applyBulk(patch: IssueTriagePatch) {
    if (bulk.busy) return;
    setBulk({ scope, busy: true, error: null });
    try {
      const updated = new Map((await api.triageIssues(ticked, patch)).map((i) => [i.id, i]));
      // a report fetched ahead must not open as it was
      for (const id of ticked) forgetIssue(id);
      const shown = project ? [project] : projects;
      const { match: matchesTab } = tabDef;
      setResult((prev) => {
        if (!prev) return prev;
        const nextPages: Record<string, ProjectPageState> = {};
        for (const [id, page] of Object.entries(prev.pages)) {
          let removed = 0;
          const nextPageIssues: Issue[] = [];
          for (const issue of page.issues) {
            const nextIssue = updated.get(issue.id) ?? issue;
            if (matchesTab(nextIssue)) {
              nextPageIssues.push(nextIssue);
            } else {
              removed += 1;
            }
          }
          nextPages[id] = {
            issues: nextPageIssues,
            next: page.next,
            total: page.total !== null ? Math.max(0, page.total - removed) : null,
          };
        }
        const nextIssues = mergeProjectIssues(shown, nextPages);
        return {
          ...prev,
          pages: nextPages,
          issues: nextIssues,
          issueIndex: updateIssueIndex(prev.issues, prev.issueIndex, nextIssues),
        };
      });
      setTicks({ scope, ids: new Set() });
      setBulk(null);
    } catch (e) {
      setBulk({ scope, busy: false, error: isAuthRedirect(e) ? null : (e as Error).message });
    }
  }

  return (
    <div className="min-h-0 flex-1 lg:overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-baseline gap-3">
            <h1 className="text-lg font-bold tracking-tight text-emphasis">Reports</h1>
            <span className="text-xs text-muted">
              {totalCount !== null ? totalCount : "…"}
            </span>
          </div>
          <label className="flex min-w-40 flex-1 items-center gap-2 rounded-lg border border-interactive px-2.5 py-1.5 text-muted focus-within:ring-[3px] focus-within:ring-focus sm:max-w-xs">
            <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
            <input
              ref={search}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Escape" && e.currentTarget.blur()}
              placeholder="Search title, reporter, or page…"
              aria-label="Search reports"
              aria-keyshortcuts="/"
              className="peer w-full min-w-0 bg-transparent text-sm text-emphasis outline-none placeholder:text-muted"
            />
            {/* the key that comes here, until it has */}
            <Kbd className="hidden shrink-0 sm:block peer-focus:hidden peer-[:not(:placeholder-shown)]:hidden">/</Kbd>
          </label>
          {(issues && issues.length > 0 || !project) && (
            <div className="ml-auto flex flex-wrap items-center gap-1">
              {/* presence keyed to everything fetched (stable while ticking
                  projects and switching tabs); the count is what this tab holds */}
              {visibleFilters.map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setFilter(f.key)}
                  className={cn(
                    "rounded-md px-3 py-1 text-xs",
                    filter === f.key
                      ? "bg-interactive-hover text-emphasis"
                      : "text-muted hover:text-emphasis",
                  )}
                >
                  {f.label} <span className="tabular-nums">{filterCounts[f.key]}</span>
                </button>
              ))}
              {/* last in the right-aligned row: its right edge stays put while
                  button widths change, so the open menu doesn't jump around */}
              {!project && (
                <DropdownMenu>
                  <DropdownMenuTrigger className="rounded-md px-3 py-1 text-xs text-muted hover:bg-interactive-hover hover:text-emphasis data-[state=open]:bg-interactive-hover data-[state=open]:text-emphasis">
                    Projects{" "}
                    <span className="tabular-nums">
                      {projects.length - hiddenProjects.size}/{projects.length}
                    </span>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {projects.map((p) => (
                      <DropdownMenuCheckboxItem
                        key={p.id}
                        checked={!hiddenProjects.has(p.id)}
                        onCheckedChange={(checked) =>
                          setHiddenProjects((prev) => {
                            const next = new Set(prev);
                            if (checked === true) next.delete(p.id);
                            else next.add(p.id);
                            return next;
                          })
                        }
                        // keep the menu open while ticking several projects
                        onSelect={(e) => e.preventDefault()}
                      >
                        {p.name}
                      </DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          )}
        </div>

        {triageOn && (
          <div className="mt-5 flex flex-wrap items-center gap-1">
            {TRIAGE_TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => setPicked({ scope, tab: t.key })}
                aria-pressed={activeTab === t.key}
                className={cn(
                  "border-b-2 px-3 py-2 text-sm",
                  activeTab === t.key
                    ? "border-current text-emphasis"
                    : "border-transparent text-muted hover:text-emphasis",
                )}
              >
                {t.label}
                {activeTab === t.key && totalCount !== null && (
                  <>
                    {" "}
                    <span className="text-xs">{totalCount}</span>
                  </>
                )}
              </button>
            ))}
            <label className="ml-auto flex items-center gap-1.5 pb-1 text-xs text-muted">
              Sort
              <Select
                aria-label="Sort"
                value={sort}
                onValueChange={(v) => setSort(v === "priority" ? "priority" : "newest")}
                align="end"
                className="gap-1 rounded-md px-1 py-0.5 text-emphasis outline-none hover:bg-interactive-hover focus-visible:ring-[3px] focus-visible:ring-focus data-[state=open]:bg-interactive-hover"
                options={[
                  { value: "newest", label: "Newest" },
                  { value: "priority", label: "Priority" },
                ]}
              />
            </label>
          </div>
        )}

        {/* Room under the last row for the floating bar, kept while triage is on:
            taking it away as the bar leaves would shorten the page and, scrolled
            to the bottom, move every row under the pointer. */}
        <div ref={lists} className={cn("mt-6", triageOn ? "pb-24" : "pb-6")}>
          {!visible && <Loading className="block pt-10 text-center" />}
          {visible && visible.length > 0 && !grouped && (
            <ReportList issues={visible} issueIndex={issueIndex} projectNames={projectNames} selected={selected} onToggle={triageOn ? toggle : undefined} locked={bulk.busy} queue={queue} onOpen={noteOpened} />
          )}
          {visible && grouped && (
            <>
              <GroupLabel>Today</GroupLabel>
              <ReportList issues={today} issueIndex={issueIndex} projectNames={projectNames} selected={selected} onToggle={triageOn ? toggle : undefined} locked={bulk.busy} queue={queue} onOpen={noteOpened} />
              <GroupLabel>Earlier</GroupLabel>
              <ReportList issues={earlier} issueIndex={issueIndex} projectNames={projectNames} selected={selected} onToggle={triageOn ? toggle : undefined} locked={bulk.busy} queue={queue} onOpen={noteOpened} />
            </>
          )}
          {visible && visible.length === 0 && (
            <p className="pb-4 pt-10 text-center text-sm text-muted">
              {!project && scoped && scoped.length === 0 && hiddenProjects.size > 0
                ? "No projects ticked - pick some in the Projects filter."
                : query.trim()
                  ? `No reports match "${query.trim()}".`
                  : activeTab === "inbox" && filter === "all"
                    ? "Inbox zero. New reports land here until someone triages them."
                    : `No ${filter === "all" ? "" : `${active.label.toLowerCase()} `}reports in ${tabDef.label} ${project ? "in this project" : "across your projects"}.`}
            </p>
          )}
          {visible && hasMore && (
            <div className="flex flex-col items-center gap-2 pt-4">
              <p className="text-xs text-muted" role="status">
                Showing {scoped?.length ?? 0}
                {totalCount !== null ? ` of ${totalCount}` : ""} loaded reports
                {(filter !== "all" || sort === "priority") && " - filters and priority sort apply to loaded pages"}
              </p>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={current?.loadingMore}
                onClick={() => void loadMore()}
              >
                {current?.loadingMore ? "Loading older reports…" : "Load more"}
              </Button>
            </div>
          )}
        </div>
      </div>
      {triageOn && (
        <BulkBar
          count={ticked.length}
          busy={bulk.busy}
          error={bulk.error}
          onApply={(patch) => void applyBulk(patch)}
          onClear={() => setSelected(new Set())}
          returnFocus={firstTick}
        />
      )}
    </div>
  );
}
