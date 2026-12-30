import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import {
  Bookmark,
  Camera,
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  Download,
  GitMerge,
  MessageSquare,
  Mic,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Play,
  Search,
  Tag,
  Trash2,
  Upload,
  User,
  Users,
  Video,
  X,
} from "lucide-react";
import { toast } from "sonner";
import type {
  Issue,
  IssueCounts,
  IssueListItem,
  IssuePriority,
  IssueStatus,
  IssueTriagePatch,
  ProjectTag,
  SavedView,
  TeamMember,
} from "@tellfix/shared";

import { BulkBar } from "../components/BulkBar";
import { useConfirm } from "../components/confirm-context";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { MergeReportDialog } from "../components/MergeReportDialog";
import { EmptyState } from "../components/EmptyState";
import { InstallSnippet } from "../components/InstallSnippet";
import { LazyCsvImportWizard } from "../components/LazyCsvImportWizard";
import { PreviewCapturePanel } from "../components/PreviewCapturePanel";
import { SaveViewPopover, type SaveViewFormValues } from "../components/SaveViewPopover";
import { VerifyInstallPanel } from "../components/VerifyInstallPanel";
import { PriorityIcon, StatusDot } from "../components/TriageControls";
import { Button } from "../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../components/ui/dropdown-menu";
import { Input } from "../components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "../components/ui/popover";
import { Select } from "../components/ui/select";
import { FilterToggleGroup, FilterToggleItem } from "../components/ui/toggle-group";
import { LoadError } from "../components/ui/load-error";
import { Loading } from "../components/ui/loading";
import { Kbd, Tip } from "../components/ui/tooltip";
import {
  api,
  type CsvExportResult,
  type ExportIssuesCsvOptions,
  isAuthRedirect,
  type IssueContentFilter,
  type IssuePage,
} from "../lib/api";
import { consumeIssuesPage, forgetIssueLists } from "../lib/boot-cache";
import { mergeCsvExports, readBlobText, triggerCsvDownload } from "../lib/csv-download";
import { providerList } from "../lib/integrations";
import {
  failedDeliveries,
  type IndexedIssue,
  indexIssue,
  issueErrorCount,
  issueTitle,
  matchesIssue,
  matchesSearch,
  narrowsSearch,
  REPORT_FILTERS,
  type ReportFilterKey,
  searchWords,
  shownFilters,
} from "../lib/issue";
import {
  parseHide,
  parsePriorities,
  parseReportsParams,
  priorityFilterLabel,
  type ReportSortKey,
  reportsStateMatchesFilters,
  savedViewFiltersFromState,
  savedViewFiltersToSearchParams,
  updateReportsParams,
} from "../lib/reports-params";
import {
  byPriority,
  chunkIds,
  describeBulkPatch,
  groupUndoPatches,
  PRIORITIES,
  priorityLabel,
  runBatches,
  statusLabel,
  TRIAGE_TABS,
  type TriageTabKey,
} from "../lib/triage";
import { canAdmin } from "../lib/team";
import { ALL_PROJECTS, useProject, withImported } from "../lib/useProject";
import { usePageTitle } from "../lib/page-title";
import { cn, isToday, timeAgo } from "../lib/utils";
import { useModules } from "../lib/modules";
import { hoverIntent } from "../lib/intent";
import { forgetIssue, prefetchIssue } from "../lib/issue-cache";
import {
  formatAriaKeyShortcuts,
  formatShortcutHint,
  notForShortcuts,
  shortcutKey,
  useShortcut,
  useShortcutMode,
} from "../lib/keys";
import { readFrom, readTab, stepIndex, type Queue } from "../lib/queue";
import {
  appendPage,
  applyChanges,
  firstPage,
  mergePages,
  newerFirst,
  type ProjectPage,
  readBoundary,
  restoreRows,
  withinBoundary,
} from "../lib/report-pages";

/** Evidence readout: what the report captured, as a quiet label. Red only for errors. */
function Chip({ error, children }: { error?: boolean; children: React.ReactNode }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-xs leading-none tabular-nums",
        error ? "text-error" : "text-muted",
      )}
    >
      {children}
    </span>
  );
}

function GroupLabel({ children }: { children: React.ReactNode }) {
  return <h2 className="mb-2 mt-6 px-0.5 text-xs text-muted first:mt-0">{children}</h2>;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_INDEX: ReadonlyMap<string, IndexedIssue> = new Map();
const EMPTY_PRIORITIES: ReadonlySet<IssuePriority> = new Set();

/** How many more pages Back from a report reads to find its row. */
const RETURN_SEEK_PAGES = 10;

/** Wait briefly before sending a search query so rapid typing fires one request. */
export const SEARCH_DEBOUNCE_MS = 200;

interface ReportsQueryKey {
  scope: string;
  tab: TriageTabKey;
  q: string;
  priority: string;
  filter: ReportFilterKey;
  sort: ReportSortKey;
  assigneeId: string;
  tagId: string;
  unresolved: boolean;
}

function sameResultQuery(a: ReportsQueryKey, b: ReportsQueryKey, ignoreQ = false): boolean {
  return (
    a.scope === b.scope &&
    a.tab === b.tab &&
    (ignoreQ || a.q === b.q) &&
    a.priority === b.priority &&
    a.filter === b.filter &&
    a.sort === b.sort &&
    a.assigneeId === b.assigneeId &&
    a.tagId === b.tagId &&
    a.unresolved === b.unresolved
  );
}

/** Whether a list was read with no filter on, so any filter can be tried on it
 *  here. */
function isUnfiltered(list: ReportsQueryKey): boolean {
  return (
    list.priority === "" &&
    list.filter === "all" &&
    list.assigneeId === "all" &&
    list.tagId === "all" &&
    !list.unresolved
  );
}

interface ReportsResult extends ReportsQueryKey {
  pages: Readonly<Record<string, ProjectPage>>;
  issues: IssueListItem[];
  issueIndex: Map<string, IndexedIssue>;
  loadingMore: boolean;
  /** Why the last Load more failed: said beside it, the list stays. */
  moreError?: string;
  error?: string;
  failedProjects?: FailedProject[];
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/** Update the issue index incrementally: reuse entries for unchanged Issue
 *  references and run `indexIssue` only on newly arrived or updated rows. */
function updateIssueIndex(
  prevIssues: readonly IssueListItem[] | undefined,
  prevIndex: ReadonlyMap<string, IndexedIssue> | undefined,
  nextIssues: readonly IssueListItem[],
): Map<string, IndexedIssue> {
  const prevById = prevIssues && prevIndex ? new Map(prevIssues.map((i) => [i.id, i])) : null;
  const next = new Map<string, IndexedIssue>();
  for (const issue of nextIssues) {
    const cached = prevById?.get(issue.id) === issue ? prevIndex?.get(issue.id) : undefined;
    next.set(issue.id, cached ?? indexIssue(issue));
  }
  return next;
}

/** The result with these pages: the list merged again, and indexed only
 *  where it changed. */
function withPages(
  prev: ReportsResult,
  projectIds: readonly string[],
  pages: Readonly<Record<string, ProjectPage>>,
): ReportsResult {
  if (pages === prev.pages) return prev;
  const issues = mergePages(projectIds, pages, prev.sort);
  return { ...prev, pages, issues, issueIndex: updateIssueIndex(prev.issues, prev.issueIndex, issues) };
}

/** What a list holds, the search aside: its tab's statuses and its filters, of
 *  the reports read at all (only bugs when Features has the requests). */
function listHolds(list: ReportsQueryKey, featuresOn: boolean): (issue: IssueListItem) => boolean {
  const { match: inTab } = TRIAGE_TABS.find((t) => t.key === list.tab) ?? TRIAGE_TABS[0];
  const { match: inFilter } = REPORT_FILTERS.find((f) => f.key === list.filter) ?? REPORT_FILTERS[0];
  const priorities = parsePriorities(list.priority);
  return (issue) => {
    if (!inTab(issue) || (featuresOn && issue.kind !== "bug")) return false;
    if (priorities.size > 0 && !priorities.has(issue.priority)) return false;
    if (!inFilter(issue)) return false;
    if (
      list.assigneeId === "unassigned"
        ? issue.assigneeId
        : list.assigneeId !== "all" && issue.assigneeId !== list.assigneeId
    ) {
      return false;
    }
    if (list.tagId !== "all" && !issue.tags?.some((t) => t.id === list.tagId)) return false;
    return !list.unresolved || (issue.unresolvedThreadCount ?? 0) > 0;
  };
}

function splitByToday(issues: readonly IssueListItem[]): { today: IssueListItem[]; earlier: IssueListItem[] } {
  const now = new Date();
  const today: IssueListItem[] = [];
  const earlier: IssueListItem[] = [];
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
  issue: IssueListItem;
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
  const errorCount = issueErrorCount(issue);
  const failedProviders = [...new Set(failedDeliveries(issue).map((d) => d.provider))];
  // The project pins the domain, so the meta line shows only the path (or an
  // app's screen) - and not even that when issueTitle already fell back to it.
  // In the all view the project name leads the meta line instead.
  const meta = [...(projectLabel ? [projectLabel] : []), ...(path ? [path] : []), ...(reporter ? [reporter] : [])];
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
      className="group flex items-center gap-3.5 px-4 py-2.5 focus-ring-none"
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
              <StatusDot status={issue.status} srLabel />
            </span>
          </Tip>
        )}
        {triage && issue.priority !== "none" && (
          <Tip label={`${priorityLabel(issue.priority)} priority`}>
            <span className="flex">
              <PriorityIcon priority={issue.priority} srLabel />
            </span>
          </Tip>
        )}
        <span className="truncate text-sm text-emphasis" title={title}>
          {title}
        </span>
        {meta.length > 0 && (
          <span className="hidden min-w-0 truncate text-xs text-muted sm:block" title={meta.join(" · ")}>
            {meta.join(" · ")}
          </span>
        )}
      </span>
      <span className="hidden shrink-0 items-center gap-1.5 sm:flex">
        {issue.tags &&
          issue.tags.slice(0, 2).map((tag) => (
            <span
              key={tag.id}
              title={tag.name}
              className="inline-flex max-w-28 items-center gap-1 truncate rounded-md bg-background px-1.5 py-0.5 text-xs text-default"
            >
              <Tag className="size-2.5 shrink-0 text-muted" aria-hidden />
              {/* truncate-ok: the chip has the title */}
              <span className="truncate">{tag.name}</span>
            </span>
          ))}
        {issue.tags && issue.tags.length > 2 && (
          <span className="text-xs text-muted tabular-nums">+{issue.tags.length - 2}</span>
        )}
        {issue.assignee && (
          <Tip label={`Assigned to ${issue.assignee.name ?? issue.assignee.email}`}>
            {/* truncate-ok: the Tip names them */}
            <span className="inline-flex max-w-24 items-center gap-1 truncate text-xs text-muted">
              <User className="size-3 shrink-0" aria-hidden />
              {/* truncate-ok: the Tip names them */}
              <span className="truncate">{issue.assignee.name ?? issue.assignee.email}</span>
            </span>
          </Tip>
        )}
        {issue.unresolvedThreadCount !== undefined && issue.unresolvedThreadCount > 0 && (
          <Tip
            label={`${issue.unresolvedThreadCount} unresolved ${issue.unresolvedThreadCount === 1 ? "thread" : "threads"}`}
          >
            <span className="flex">
              <Chip>
                <MessageSquare className="h-2.5 w-2.5" aria-hidden />
                <span className="tabular-nums">{issue.unresolvedThreadCount}</span>
              </Chip>
            </span>
          </Tip>
        )}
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
      {issue.mergedCount !== undefined && issue.mergedCount > 0 && (
        <Tip label="Duplicate reports merged into this one">
          <span className="flex">
            <Chip>
              <GitMerge className="h-2.5 w-2.5" aria-hidden />
              {issue.mergedCount} <span className="sr-only sm:not-sr-only">merged</span>
            </Chip>
          </span>
        </Tip>
      )}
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
          {errorCount} <span className="sr-only sm:not-sr-only">{errorCount === 1 ? "error" : "errors"}</span>
        </Chip>
      )}
      {failedProviders.length > 0 && (
        <Tip label={`Delivery failed: ${providerList(failedProviders)}`}>
          <span className="flex">
            <Chip error>
              <CircleAlert className="h-3 w-3" aria-hidden />
              <span className="sr-only sm:not-sr-only">Delivery failed</span>
            </Chip>
          </span>
        </Tip>
      )}
      <span className="w-14 shrink-0 text-right text-xs text-muted">{timeAgo(issue.createdAt)}</span>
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
  issue: IssueListItem;
  title: string;
  path: string;
  reporter: string;
  projectLabel?: string;
  isSelected: boolean;
  anySelected: boolean;
  onToggle?: (id: string, shiftKey?: boolean) => void;
  locked: boolean;
  queue: Queue;
  onOpen: (id: string) => void;
}) {
  const shiftRef = useRef(false);
  return (
    <li
      data-issue={issue.id}
      className={cn(
        // a row moved to with J stops clear of the floating bulk bar and the phone's sticky header
        "group/row flex scroll-mt-16 scroll-mb-[calc(9rem+env(safe-area-inset-bottom))] items-center sm:scroll-mb-24",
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
            onClick={(e) => {
              if (e.shiftKey) shiftRef.current = true;
            }}
            onChange={() => {
              const shift = shiftRef.current;
              shiftRef.current = false;
              onToggle(issue.id, shift);
            }}
            aria-label={`Select "${title}"`}
            className={cn(
              "size-3.5 accent-current",
              // shown on the row J/K is on too, for X to tick; touch devices keep boxes visible
              !anySelected &&
                "[@media(hover:hover)_and_(pointer:fine)]:opacity-0 group-hover/row:opacity-100 group-has-[a[data-row]:focus-visible]/row:opacity-100 focus-visible:opacity-100",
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
  issues: IssueListItem[];
  issueIndex: ReadonlyMap<string, IndexedIssue>;
  queue: Queue;
  onOpen: (id: string) => void;
  /** Present in the all-projects view: id → name for the row meta line. */
  projectNames?: Map<string, string>;
  selected: ReadonlySet<string>;
  /** Absent when the backend has no triage: nothing to select rows for. */
  onToggle?: (id: string, shiftKey?: boolean) => void;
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

type FailedProject = { id: string; name: string; error: string };

function partialErrorMessage(failed: FailedProject[], total: number): string {
  const names = failed.map((p) => p.name).join(", ");
  const ok = total - failed.length;
  return `Couldn't load reports for ${names}. Showing reports from ${ok} of ${total} projects.`;
}

/** How long typing rests before the search lands in `?q=`. */
const QUERY_WRITE_MS = 300;

/**
 * The search box's text. Typing goes to local state, so the input never waits
 * on the router (whose updates are transitions, which can't control an input),
 * and reaches `?q=` once typing rests (Safari throttles replaceState). A `?q=`
 * that changes from elsewhere - Back, a link - replaces the text.
 */
function useSearchText(
  urlQuery: string,
  write: (q: string) => void,
): [string, (q: string) => void, () => void, (syncUrl?: boolean) => void] {
  const [text, setText] = useState(urlQuery);
  const written = useRef(urlQuery);
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (urlQuery === written.current) return;
    written.current = urlQuery;
    pending.current = null;
    clearTimeout(timer.current);
    setText(urlQuery);
  }, [urlQuery]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const next = pending.current;
    pending.current = null;
    if (next === null || next === written.current) return;
    written.current = next;
    write(next);
  }, [write]);
  const change = useCallback(
    (next: string) => {
      setText(next);
      pending.current = next;
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, QUERY_WRITE_MS);
    },
    [flush],
  );
  const clear = useCallback(
    (syncUrl = true) => {
      clearTimeout(timer.current);
      pending.current = null;
      setText("");
      const prev = written.current;
      written.current = "";
      if (syncUrl && prev !== "") write("");
    },
    [write],
  );
  return [text, change, flush, clear];
}

/**
 * Reports a bulk Undo put back, for every list on screen: the Undo toast
 * outlives the list it came from, and the list may have been read again since.
 */
const restoredListeners = new Set<
  (restored: ReadonlyMap<string, Issue>, before: ReadonlyMap<string, IssueStatus>) => void
>();

/** `before`: each report's status just before the undo, which the tab counts
 *  move it out of. */
function announceRestored(restored: ReadonlyMap<string, Issue>, before: ReadonlyMap<string, IssueStatus>) {
  if (restored.size === 0) return;
  for (const id of restored.keys()) forgetIssue(id);
  for (const listener of restoredListeners) listener(restored, before);
}

type StatusCounts = Record<IssueStatus, number>;

/** The counts with each report moved from one status to another. */
function moveCounts(
  byProject: Readonly<Record<string, StatusCounts>>,
  moves: Iterable<{ projectId: string; from: IssueStatus; to: IssueStatus }>,
): Record<string, StatusCounts> {
  const next = { ...byProject };
  for (const { projectId, from, to } of moves) {
    const counts = next[projectId];
    if (!counts || from === to) continue;
    next[projectId] = { ...counts, [from]: Math.max(0, counts[from] - 1), [to]: counts[to] + 1 };
  }
  return next;
}

/** The counts with each deleted report removed from its status bucket. */
function removeCounts(
  byProject: Readonly<Record<string, StatusCounts>>,
  removed: Iterable<{ projectId: string; status: IssueStatus }>,
): Record<string, StatusCounts> {
  const next = { ...byProject };
  for (const { projectId, status } of removed) {
    const counts = next[projectId];
    if (!counts) continue;
    next[projectId] = { ...counts, [status]: Math.max(0, counts[status] - 1) };
  }
  return next;
}

/** Drops deleted issue ids from every project's loaded pages. */
function removeFromPages(
  pages: Readonly<Record<string, ProjectPage>>,
  deletedIds: ReadonlySet<string>,
): Readonly<Record<string, ProjectPage>> {
  let touched = false;
  const next: Record<string, ProjectPage> = {};
  for (const [projectId, page] of Object.entries(pages)) {
    const kept = page.issues.filter((issue) => !deletedIds.has(issue.id));
    const dropped = page.issues.length - kept.length;
    if (dropped === 0) {
      next[projectId] = page;
      continue;
    }
    touched = true;
    next[projectId] = {
      ...page,
      issues: kept,
      total: page.total === null ? null : Math.max(0, page.total - dropped),
    };
  }
  return touched ? next : pages;
}

/** Whether a project is old enough to have reports its plan's history hides.
 *  A newer one with none is simply waiting for its first. */
function olderThanMonths(createdAt: string, months: number): boolean {
  const edge = new Date();
  edge.setUTCMonth(edge.getUTCMonth() - months);
  return new Date(createdAt) < edge;
}

export function Reports() {
  const {
    project,
    projects,
    teams = [],
    setProject,
    savedViews: layoutSavedViews,
    addSavedView: layoutAddSavedView,
    updateSavedView: layoutUpdateSavedView,
    removeSavedView: layoutRemoveSavedView,
    saveViewRequested = false,
    clearSaveViewRequest,
  } = useProject();
  usePageTitle(project ? `Reports · ${project.name}` : "All reports");
  const { has } = useModules();
  const confirm = useConfirm();
  // Without triage every report stays as it arrived: one list, no tabs.
  const triageOn = has("triage");
  // Feature requests are tracked under Features, when there is one.
  const featuresOn = has("features");
  const collaborationOn = has("collaboration");
  const teamsOn = has("teams");
  const [localViewsState, setLocalViewsState] = useState<{ scope: string; items: SavedView[] } | null>(null);
  const [saveViewOpen, setSaveViewOpen] = useState(false);
  const [saveViewDefaultName, setSaveViewDefaultName] = useState("");
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  // Rename was picked: its popover opens once the menu has closed, or the menu
  // giving focus back to its button would dismiss it.
  const renamePicked = useRef(false);
  const viewActions = useRef<HTMLButtonElement>(null);
  const [viewBusy, setViewBusy] = useState(false);
  const [confirmDeleteView, setConfirmDeleteView] = useState(false);
  const [deleteViewError, setDeleteViewError] = useState<string | null>(null);
  // null for a list that couldn't be read: a filter naming one of its ids stays.
  const [collabData, setCollabData] = useState<{
    scope: string;
    members: TeamMember[] | null;
    tags: ProjectTag[] | null;
  } | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const params = useMemo(() => parseReportsParams(searchParams), [searchParams]);
  const filter = params.filter;
  // the sort control sits in the triage row: without it, a shared ?sort= can't be undone
  const sort = triageOn ? params.sort : "newest";
  // Sets keyed on their raw text, so a change to ?q= doesn't refilter by project and priority
  const rawHide = searchParams.get("hide");
  const rawPriority = searchParams.get("priority");
  const projectIds = useMemo(() => new Set(projects.map((p) => p.id)), [projects]);
  const hiddenProjects = useMemo(() => parseHide(rawHide, projectIds), [rawHide, projectIds]);
  const urlPriorities = useMemo(() => parsePriorities(rawPriority), [rawPriority]);
  const activePriorities = triageOn ? urlPriorities : EMPTY_PRIORITIES;
  const location = useLocation();
  const stateTab = readTab(location.state);
  // A filter change keeps the history entry's state: the tab a report was
  // opened from stays picked when there is no ?tab= to say so.
  const stateRef = useRef<unknown>(location.state);
  useEffect(() => {
    stateRef.current = location.state;
  }, [location.state]);
  const [ticks, setTicks] = useState<{ scope: string; ids: ReadonlySet<string> } | null>(null);
  // keyed by scope too: another project doesn't inherit this one's error
  const [bulkState, setBulk] = useState<{ scope: string; busy: boolean; error: string | null } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [bulkDeleteError, setBulkDeleteError] = useState<string | null>(null);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [bulkMergeError, setBulkMergeError] = useState<string | null>(null);
  const [exporting, setExporting] = useState<"listed" | "ticked" | null>(null);
  const [debouncedQuery, setDebouncedQuery] = useState(() => params.q.trim());
  // keyed by (scope, tab, q) so switching projects, tabs, or searches reads as
  // loading rather than stale data
  const [result, setResult] = useState<ReportsResult | null>(null);
  // The last list read with no filter on: what the filters are tried on here,
  // for their counts and for the rows shown until the API answers.
  const [unfiltered, setUnfiltered] = useState<ReportsResult | null>(null);
  if (result && result !== unfiltered && !result.error && isUnfiltered(result)) setUnfiltered(result);
  const [attempt, setAttempt] = useState(0);
  // Each project's reports in each status, read apart from the pages: the
  // tabs' and the header's counts
  const [counts, setCounts] = useState<{
    scope: string;
    byProject: Record<string, StatusCounts>;
    failed: boolean;
  } | null>(null);
  // With no tab picked, an empty Inbox gives way to Open, once per project
  const [fallbackTab, setFallbackTab] = useState<{ scope: string; tab: TriageTabKey } | null>(null);

  const scope = project?.id ?? ALL_PROJECTS;
  const shortcutMode = useShortcutMode();
  const searchShortcutHint = formatShortcutHint("/", shortcutMode);
  const pickedTab = params.tab ?? stateTab;
  const activeTab: TriageTabKey = !triageOn
    ? "all"
    : (pickedTab ?? (fallbackTab?.scope === scope ? fallbackTab.tab : "inbox"));
  const tabDef = useMemo(() => TRIAGE_TABS.find((t) => t.key === activeTab) ?? TRIAGE_TABS[0], [activeTab]);
  const members = useMemo(
    () => (project && collabData?.scope === project.id ? (collabData.members ?? []) : []),
    [project, collabData],
  );
  const projectTags = useMemo(
    () => (project && collabData?.scope === project.id ? (collabData.tags ?? []) : []),
    [project, collabData],
  );
  const collabRead = project && collabData?.scope === project.id ? collabData : null;
  const membersKnown = Boolean(collabRead?.members);
  const tagsKnown = Boolean(collabRead?.tags);
  const assigneeFilter = useMemo(() => {
    if (!triageOn || !collaborationOn || !project) return "all";
    if (params.assignee === "all") return "all";
    if (params.assignee === "unassigned") {
      return !membersKnown || members.length > 0 ? "unassigned" : "all";
    }
    if (membersKnown && !members.some((m) => m.userId === params.assignee)) return "all";
    return params.assignee;
  }, [triageOn, collaborationOn, project, params.assignee, membersKnown, members]);
  const tagFilter = useMemo(() => {
    if (!triageOn || !collaborationOn || !project) return "all";
    if (params.tag === "all") return "all";
    if (tagsKnown && !projectTags.some((t) => t.id === params.tag)) return "all";
    return params.tag;
  }, [triageOn, collaborationOn, project, params.tag, tagsKnown, projectTags]);
  const unresolvedOnly = triageOn && collaborationOn ? params.unresolved : false;
  const hasCollabFilter = assigneeFilter !== "all" || tagFilter !== "all" || unresolvedOnly;
  const apiPriority = useMemo(() => {
    if (activePriorities.size === 0) return undefined;
    return PRIORITIES.map((p) => p.value).filter((p) => activePriorities.has(p));
  }, [activePriorities]);
  const apiPriorityKey = apiPriority ? apiPriority.join(",") : "";
  const apiFilter: IssueContentFilter | undefined = filter === "all" ? undefined : filter;
  const apiAssigneeId = assigneeFilter !== "all" ? assigneeFilter : undefined;
  const apiTagId = tagFilter !== "all" ? tagFilter : undefined;
  const apiUnresolved = unresolvedOnly ? true : undefined;
  const apiSort = sort === "priority" ? "priority" : undefined;
  const queryKey = useMemo<ReportsQueryKey>(
    () => ({
      scope,
      tab: activeTab,
      q: debouncedQuery,
      priority: apiPriorityKey,
      filter,
      sort,
      assigneeId: assigneeFilter,
      tagId: tagFilter,
      unresolved: unresolvedOnly,
    }),
    [scope, activeTab, debouncedQuery, apiPriorityKey, filter, sort, assigneeFilter, tagFilter, unresolvedOnly],
  );
  const anchorRef = useRef<string | null>(null);
  const visibleIdsRef = useRef<string[]>([]);
  const hasSelectionRef = useRef(false);
  const bulkBusyRef = useRef(false);
  const editParams = useCallback(
    (edit: (prev: URLSearchParams) => URLSearchParams) => {
      setSearchParams(edit, { replace: true, state: stateRef.current });
    },
    [setSearchParams],
  );
  const updateParams = useCallback(
    (patch: Parameters<typeof updateReportsParams>[1]) => editParams((prev) => updateReportsParams(prev, patch)),
    [editParams],
  );
  const setFilter = useCallback((next: ReportFilterKey) => updateParams({ filter: next }), [updateParams]);
  const setTab = useCallback((next: TriageTabKey) => updateParams({ tab: next }), [updateParams]);
  const setSort = useCallback((next: "newest" | "priority") => updateParams({ sort: next }), [updateParams]);
  const writeQuery = useCallback((next: string) => updateParams({ q: next }), [updateParams]);
  const [query, setQuery, flushQuery, clearSearchText] = useSearchText(params.q, writeQuery);
  const togglePriority = useCallback(
    (priority: IssuePriority, checked: boolean) => {
      editParams((prev) => {
        const next = new Set(parseReportsParams(prev).priorities);
        if (checked) next.add(priority);
        else next.delete(priority);
        return updateReportsParams(prev, { priorities: next });
      });
    },
    [editParams],
  );
  const clearPriorities = useCallback(() => updateParams({ priorities: EMPTY_PRIORITIES }), [updateParams]);
  const toggleHiddenProject = useCallback(
    (projectId: string, visible: boolean) => {
      editParams((prev) => {
        const next = new Set(parseHide(prev.get("hide"), projectIds));
        if (visible) next.delete(projectId);
        else next.add(projectId);
        return updateReportsParams(prev, { hide: next });
      });
    },
    [editParams, projectIds],
  );
  const resetFilters = useCallback(() => {
    clearSearchText(false);
    setDebouncedQuery("");
    editParams((prev) => {
      const next = updateReportsParams(prev, {
        filter: "all",
        priorities: EMPTY_PRIORITIES,
        sort: "newest",
        q: "",
        hide: EMPTY_SET,
        assignee: "all",
        tag: "all",
        unresolved: false,
      });
      next.delete("view");
      return next;
    });
  }, [clearSearchText, editParams]);
  const prevUrlQuery = useRef(params.q);
  useEffect(() => {
    if (params.q === prevUrlQuery.current) return;
    prevUrlQuery.current = params.q;
    setDebouncedQuery(params.q.trim());
  }, [params.q]);
  const lists = useRef<HTMLDivElement>(null);
  const loadMoreController = useRef<AbortController | null>(null);
  const retryController = useRef<AbortController | null>(null);
  const countsRead = useRef<Promise<Record<string, StatusCounts>> | null>(null);
  // "/" goes to search, as in most tools that have one; Escape leaves it
  const search = useRef<HTMLInputElement>(null);
  const toSearch = useCallback(() => search.current?.focus(), []);
  useShortcut("/", toSearch);
  const clearSearch = useCallback(() => {
    clearSearchText(true);
    setDebouncedQuery("");
    search.current?.focus();
  }, [clearSearchText]);
  const firstTick = useCallback(() => lists.current?.querySelector<HTMLInputElement>('input[type="checkbox"]'), []);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed === debouncedQuery) return;
    const id = window.setTimeout(() => setDebouncedQuery(trimmed), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(id);
  }, [query, debouncedQuery]);

  const from = readFrom(location.state);
  const returned = useRef(false);
  const seekPages = useRef(0);
  const [onboardingImportProjectId, setOnboardingImportProjectId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  // Closed by going to another project, so coming back shows its reports.
  if (onboardingImportProjectId !== null && onboardingImportProjectId !== project?.id) {
    setOnboardingImportProjectId(null);
  }

  // Opening a row notes it, and the tab, on this list's own history entry, so
  // the browser's Back comes back to both, as the report's own link does.
  const navigate = useNavigate();

  // J/K move through the rows, as on a report; Enter opens one (it's a link);
  // X ticks it; Escape clears active ticks. No animation: these are keys, pressed many times a day.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (
          // not a character key, so the shortcut mode doesn't apply to it
          notForShortcuts(e, "single") ||
          document.querySelector('[role="menu"], [role="listbox"]') !== null ||
          !hasSelectionRef.current ||
          bulkBusyRef.current
        ) {
          return;
        }
        e.preventDefault();
        anchorRef.current = null;
        setTicks({ scope, ids: new Set() });
        setBulk((prev) => (prev?.busy ? prev : null));
        return;
      }
      const box = lists.current;
      const key = shortcutKey(e);
      if (!box || notForShortcuts(e) || (key !== "j" && key !== "k" && key !== "x")) return;
      const rows = [...box.querySelectorAll<HTMLElement>("a[data-row]")];
      // the row with focus anywhere in it: its link, or its tick box
      const current = rows.findIndex((row) => row.closest("li")?.contains(document.activeElement));
      if (key === "x") {
        e.preventDefault();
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
  }, [scope]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    loadMoreController.current?.abort();
    loadMoreController.current = null;
    retryController.current?.abort();
    retryController.current = null;
    // With features on, a feature request lives on the Features board, so
    // only bugs are read at all.
    const kind = featuresOn ? "bug" : undefined;
    const shown = project ? [project] : projects;
    const q = debouncedQuery || undefined;
    void Promise.allSettled(
      shown.map((p) =>
        consumeIssuesPage(p.id, {
          kind,
          status: tabDef.statuses,
          priority: apiPriority,
          filter: apiFilter,
          sort: apiSort,
          q,
          assigneeId: apiAssigneeId,
          tagId: apiTagId,
          unresolved: apiUnresolved,
          signal: controller.signal,
        }).then((page) => [p.id, page] as const),
      ),
    ).then(async (outcomes) => {
      if (cancelled) return;
      const pages: Record<string, ProjectPage> = {};
      const failed: FailedProject[] = [];
      for (let i = 0; i < outcomes.length; i += 1) {
        const outcome = outcomes[i];
        const p = shown[i];
        if (!outcome || !p) continue;
        if (outcome.status === "fulfilled") {
          const [, page] = outcome.value;
          pages[p.id] = firstPage(page);
          continue;
        }
        // A 401/402 is already navigating away; rendering it just flashes a
        // red banner over a page that is about to be replaced.
        if (isAbortError(outcome.reason) || isAuthRedirect(outcome.reason)) return;
        const message = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
        failed.push({ id: p.id, name: p.name, error: message });
      }
      if (shown.length > 0 && failed.length === shown.length) {
        const firstError = failed[0]?.error ?? "Couldn't load reports.";
        setResult({
          ...queryKey,
          pages: {},
          issues: [],
          issueIndex: new Map(),
          loadingMore: false,
          error: failed.length === 1 ? firstError : "Couldn't load reports for your projects.",
        });
        return;
      }
      const merged = mergePages(
        shown.map((p) => p.id),
        pages,
        sort,
      );
      // With no tab picked, the list opens on the Inbox, or on Open when
      // nothing is new (a picked tab doesn't read this).
      if (activeTab === "inbox" && !debouncedQuery && failed.length === 0) {
        let anyNew = shown.some((p) => (pages[p.id]?.total ?? pages[p.id]?.issues.length ?? 0) > 0);
        if (!anyNew && !isUnfiltered(queryKey)) {
          // nothing new that the filters match: the counts know of the rest
          const byProject = await countsRead.current;
          if (cancelled) return;
          anyNew = shown.some((p) => byProject?.[p.id]?.new !== 0);
        }
        if (!anyNew) setFallbackTab({ scope, tab: "open" });
      }
      setResult({
        ...queryKey,
        pages,
        issues: merged,
        issueIndex: updateIssueIndex(undefined, undefined, merged),
        loadingMore: false,
        failedProjects: failed,
      });
    });
    return () => {
      cancelled = true;
      controller.abort();
      loadMoreController.current?.abort();
      loadMoreController.current = null;
      retryController.current?.abort();
      retryController.current = null;
    };
  }, [
    project,
    projects,
    scope,
    featuresOn,
    activeTab,
    tabDef.statuses,
    debouncedQuery,
    apiPriority,
    apiFilter,
    apiSort,
    sort,
    apiAssigneeId,
    apiTagId,
    apiUnresolved,
    queryKey,
    attempt,
  ]);

  useEffect(() => {
    let cancelled = false;
    const kind = featuresOn ? "bug" : undefined;
    const shown = project ? [project] : projects;
    countsRead.current = Promise.allSettled(shown.map((p) => api.issueCounts(p.id, { kind }))).then((outcomes) => {
      const byProject: Record<string, StatusCounts> = {};
      outcomes.forEach((outcome, i) => {
        const p = shown[i];
        // a project that failed is left out, as its reports are
        // (an answer that isn't counts, too)
        const byStatus: Partial<StatusCounts> | undefined =
          outcome.status === "fulfilled" ? (outcome.value as Partial<IssueCounts> | undefined)?.byStatus : undefined;
        if (p && byStatus && typeof byStatus === "object") {
          byProject[p.id] = {
            new: byStatus.new ?? 0,
            open: byStatus.open ?? 0,
            in_progress: byStatus.in_progress ?? 0,
            resolved: byStatus.resolved ?? 0,
            closed: byStatus.closed ?? 0,
          };
        }
      });
      if (!cancelled) {
        setCounts({ scope, byProject, failed: shown.length > 0 && Object.keys(byProject).length === 0 });
      }
      return byProject;
    });
    return () => {
      cancelled = true;
    };
  }, [project, projects, scope, featuresOn, attempt]);

  const retryAll = useCallback(() => {
    setResult(null);
    setUnfiltered(null);
    setAttempt((n) => n + 1);
  }, []);

  const retryFailedProjects = useCallback(() => {
    const failedToRetry = result && sameResultQuery(result, queryKey) ? (result.failedProjects ?? []) : [];
    if (failedToRetry.length === 0) return;

    const controller = new AbortController();
    retryController.current?.abort();
    retryController.current = controller;

    const reqKey = queryKey;
    const shown = project ? [project] : projects;
    const kind = featuresOn ? "bug" : undefined;
    const q = debouncedQuery || undefined;

    setResult((prev) => (prev && sameResultQuery(prev, reqKey) ? { ...prev, failedProjects: [] } : prev));

    void Promise.allSettled(
      failedToRetry.map((fp) =>
        api
          .listIssuesPage(fp.id, {
            kind,
            status: tabDef.statuses,
            priority: apiPriority,
            filter: apiFilter,
            sort: apiSort,
            q,
            assigneeId: apiAssigneeId,
            tagId: apiTagId,
            unresolved: apiUnresolved,
            signal: controller.signal,
          })
          .then((page) => [fp.id, page] as const),
      ),
    ).then((outcomes) => {
      if (controller.signal.aborted) return;
      const recovered: [string, ProjectPage][] = [];
      const stillFailed: FailedProject[] = [];
      for (let i = 0; i < outcomes.length; i += 1) {
        const outcome = outcomes[i];
        const fp = failedToRetry[i];
        if (!outcome || !fp) continue;
        if (outcome.status === "fulfilled") {
          const [, page] = outcome.value;
          recovered.push([fp.id, firstPage(page)]);
          continue;
        }
        if (isAbortError(outcome.reason) || isAuthRedirect(outcome.reason)) return;
        const message = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
        stillFailed.push({ id: fp.id, name: fp.name, error: message });
      }
      setResult((prev) => {
        if (!prev || !sameResultQuery(prev, reqKey)) return prev;
        const nextPages: Record<string, ProjectPage> = { ...prev.pages };
        for (const [id, page] of recovered) {
          nextPages[id] = page;
        }
        return {
          ...withPages(
            prev,
            shown.map((p) => p.id),
            nextPages,
          ),
          failedProjects: stillFailed,
        };
      });
    });
  }, [
    result,
    queryKey,
    debouncedQuery,
    project,
    projects,
    featuresOn,
    tabDef.statuses,
    apiPriority,
    apiFilter,
    apiSort,
    apiAssigneeId,
    apiTagId,
    apiUnresolved,
  ]);

  // Fetch per-project members and governed tags when viewing a project
  useEffect(() => {
    if (!project) return;
    let cancelled = false;
    Promise.all([
      teamsOn ? api.listMembers(project.team.id).catch(() => null) : [],
      collaborationOn ? api.listProjectTags(project.id).catch(() => null) : [],
    ]).then(([membersList, tagsList]) => {
      if (!cancelled) setCollabData({ scope: project.id, members: membersList, tags: tagsList });
    });
    return () => {
      cancelled = true;
    };
  }, [project, teamsOn, collaborationOn]);

  // Fallback fetch when Reports is mounted standalone without ProjectLayout's savedViews
  useEffect(() => {
    if (!collaborationOn || layoutSavedViews !== undefined) return;
    let cancelled = false;
    api
      .listSavedViews(scope)
      .then((items) => {
        if (!cancelled) setLocalViewsState({ scope, items });
      })
      .catch(() => {
        // Non-fatal: toolbar still works without preloaded views.
      });
    return () => {
      cancelled = true;
    };
  }, [collaborationOn, layoutSavedViews, scope]);

  const savedViews = useMemo(
    () => layoutSavedViews ?? (localViewsState?.scope === scope ? localViewsState.items : []),
    [layoutSavedViews, localViewsState, scope],
  );
  const teamViews = useMemo(() => savedViews.filter((v) => v.visibility === "team"), [savedViews]);
  const personalViews = useMemo(() => savedViews.filter((v) => v.visibility === "personal"), [savedViews]);
  const activeViewId = searchParams.get("view");
  const activeView = useMemo(
    () => (activeViewId ? (savedViews.find((v) => v.id === activeViewId) ?? null) : null),
    [activeViewId, savedViews],
  );

  const validMemberIds = useMemo(
    () => (membersKnown ? new Set(members.map((m) => m.userId)) : null),
    [membersKnown, members],
  );
  const validTagIds = useMemo(
    () => (tagsKnown ? new Set(projectTags.map((t) => t.id)) : null),
    [tagsKnown, projectTags],
  );

  const currentViewState = useMemo(
    () => ({
      tab: triageOn ? activeTab : null,
      filter,
      priorities: activePriorities,
      sort,
      q: query,
      hide: hiddenProjects,
      assignee: assigneeFilter,
      tag: tagFilter,
      unresolved: unresolvedOnly,
    }),
    [
      triageOn,
      activeTab,
      filter,
      activePriorities,
      sort,
      query,
      hiddenProjects,
      assigneeFilter,
      tagFilter,
      unresolvedOnly,
    ],
  );

  const isViewModified = useMemo(() => {
    if (!activeView) return false;
    return !reportsStateMatchesFilters(currentViewState, activeView.filters, {
      isAllProjects: !project,
      validProjectIds: projectIds,
      validMemberIds,
      validTagIds,
      triageOn,
      collaborationOn,
    });
  }, [activeView, currentViewState, project, projectIds, validMemberIds, validTagIds, triageOn, collaborationOn]);

  const addViewToState = useCallback(
    (created: SavedView) => {
      if (layoutAddSavedView) {
        layoutAddSavedView(created);
      } else {
        setLocalViewsState((prev) => {
          const list = prev?.scope === scope ? prev.items.filter((v) => v.id !== created.id) : [];
          return { scope, items: [...list, created] };
        });
      }
    },
    [layoutAddSavedView, scope],
  );

  const updateViewInState = useCallback(
    (updated: SavedView) => {
      if (layoutUpdateSavedView) {
        layoutUpdateSavedView(updated);
      } else {
        setLocalViewsState((prev) => {
          const list = prev?.scope === scope ? prev.items : [];
          return { scope, items: list.map((v) => (v.id === updated.id ? updated : v)) };
        });
      }
    },
    [layoutUpdateSavedView, scope],
  );

  const removeViewFromState = useCallback(
    (id: string) => {
      if (layoutRemoveSavedView) {
        layoutRemoveSavedView(id);
      } else {
        setLocalViewsState((prev) => {
          if (!prev || prev.scope !== scope) return prev;
          return { scope, items: prev.items.filter((v) => v.id !== id) };
        });
      }
    },
    [layoutRemoveSavedView, scope],
  );

  const openSavedView = useCallback(
    (view: SavedView) => {
      const next = savedViewFiltersToSearchParams(view.filters, view.id);
      setSearchParams(next, { replace: false, state: stateRef.current });
    },
    [setSearchParams],
  );

  const exitSavedView = useCallback(() => {
    editParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete("view");
      return next;
    });
  }, [editParams]);

  const handleSaveView = useCallback(
    async (values: SaveViewFormValues) => {
      const filters = savedViewFiltersFromState(currentViewState);
      const created = await api.createSavedView(scope, {
        name: values.name,
        visibility: values.visibility,
        pinned: values.pinned,
        ...(values.teamId ? { teamId: values.teamId } : {}),
        filters,
      });
      addViewToState(created);
      const next = savedViewFiltersToSearchParams(created.filters, created.id);
      setSearchParams(next, { replace: true, state: stateRef.current });
      toast.success(`Saved view "${created.name}"`);
    },
    [currentViewState, scope, addViewToState, setSearchParams],
  );

  const handleUpdateActiveView = useCallback(async () => {
    if (!activeView || viewBusy) return;
    setViewBusy(true);
    try {
      const updated = await api.updateSavedView(scope, activeView.id, {
        filters: savedViewFiltersFromState(currentViewState),
      });
      updateViewInState(updated);
      toast.success(`Updated "${updated.name}"`);
    } catch (err) {
      if (!isAuthRedirect(err)) {
        toast.error(err instanceof Error ? err.message : "Could not update view");
      }
    } finally {
      setViewBusy(false);
    }
  }, [activeView, viewBusy, scope, currentViewState, updateViewInState]);

  const handleTogglePinActiveView = useCallback(async () => {
    if (!activeView || viewBusy) return;
    setViewBusy(true);
    try {
      const updated = await api.updateSavedView(scope, activeView.id, { pinned: !activeView.pinned });
      updateViewInState(updated);
      toast.success(updated.pinned ? "Pinned to sidebar" : "Unpinned from sidebar");
    } catch (err) {
      if (!isAuthRedirect(err)) {
        toast.error(err instanceof Error ? err.message : "Could not update view");
      }
    } finally {
      setViewBusy(false);
    }
  }, [activeView, viewBusy, scope, updateViewInState]);

  const handleRenameActiveView = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!activeView || viewBusy) return;
      const trimmed = renameValue.trim();
      if (!trimmed) return;
      setViewBusy(true);
      try {
        const updated = await api.updateSavedView(scope, activeView.id, { name: trimmed });
        updateViewInState(updated);
        setRenameOpen(false);
        toast.success(`Renamed to "${updated.name}"`);
      } catch (err) {
        if (!isAuthRedirect(err)) {
          toast.error(err instanceof Error ? err.message : "Could not rename view");
        }
      } finally {
        setViewBusy(false);
      }
    },
    [activeView, viewBusy, renameValue, scope, updateViewInState],
  );

  const handleDuplicateActiveView = useCallback(async () => {
    if (!activeView || viewBusy) return;
    setViewBusy(true);
    try {
      const copyName = `${activeView.name} (copy)`.slice(0, 80);
      const created = await api.createSavedView(scope, {
        name: copyName,
        visibility: "personal",
        pinned: false,
        filters: savedViewFiltersFromState(currentViewState),
      });
      addViewToState(created);
      openSavedView(created);
      toast.success(`Duplicated as "${created.name}"`);
    } catch (err) {
      if (!isAuthRedirect(err)) {
        toast.error(err instanceof Error ? err.message : "Could not duplicate view");
      }
    } finally {
      setViewBusy(false);
    }
  }, [activeView, viewBusy, scope, currentViewState, addViewToState, openSavedView]);

  const handleDeleteActiveView = useCallback(async () => {
    if (!activeView || viewBusy) return;
    setViewBusy(true);
    setDeleteViewError(null);
    try {
      await api.deleteSavedView(scope, activeView.id);
      removeViewFromState(activeView.id);
      setConfirmDeleteView(false);
      exitSavedView();
      toast.success(`Deleted "${activeView.name}"`);
    } catch (err) {
      if (!isAuthRedirect(err)) {
        setDeleteViewError(err instanceof Error ? err.message : "Could not delete view");
      }
    } finally {
      setViewBusy(false);
    }
  }, [activeView, viewBusy, scope, removeViewFromState, exitSavedView]);

  const setAssigneeFilter = useCallback((assignee: string) => updateParams({ assignee }), [updateParams]);
  const setTagFilter = useCallback((tag: string) => updateParams({ tag }), [updateParams]);
  const toggleUnresolvedOnly = useCallback(() => {
    editParams((prev) => updateReportsParams(prev, { unresolved: !parseReportsParams(prev).unresolved }));
  }, [editParams]);

  // the list read for this project, tab, filters, sort, and search
  const fresh = result && sameResultQuery(result, queryKey) ? result : null;
  const typedQuery = query.trim();
  // The same list with no filter on, when it was read.
  const everything =
    unfiltered?.scope === scope && unfiltered.tab === activeTab && unfiltered.q === debouncedQuery ? unfiltered : null;
  // While a narrower search is on its way, the last one's list stays, searched
  // again here, rather than a spinner on every pause in typing.
  const current =
    fresh ??
    (result &&
    sameResultQuery(result, queryKey, true) &&
    !result.error &&
    narrowsSearch(result.q, debouncedQuery) &&
    narrowsSearch(result.q, typedQuery)
      ? result
      : // and while a filter is, the unfiltered one's, filtered here
        everything);
  const issues = current && !current.error ? current.issues : null;
  const bulk = bulkState?.scope === scope ? bulkState : { busy: false, error: null };
  const error = current?.error ?? null;
  const failedProjects = current?.failedProjects ?? [];
  const projectNames = useMemo(
    () => (project ? undefined : new Map(projects.map((p) => [p.id, p.name]))),
    [project, projects],
  );
  const issueIndex: ReadonlyMap<string, IndexedIssue> = current?.issueIndex ?? EMPTY_INDEX;
  // A pill goes only when nothing can match it: the unfiltered list, read to
  // its end, says so. Before a list arrives the last one's stay, so the pill
  // just clicked keeps its place and focus.
  const pillList = everything ?? current ?? (result?.scope === scope ? result : null);
  const visibleFilters = useMemo(() => {
    if (!pillList) return [];
    const whole = isUnfiltered(pillList) && Object.values(pillList.pages).every((page) => page.next === null);
    if (!whole) return REPORT_FILTERS;
    const shown = shownFilters(pillList.issues);
    return REPORT_FILTERS.filter((f) => f.key === filter || shown.includes(f));
  }, [pillList, filter]);
  const active = useMemo(() => REPORT_FILTERS.find((f) => f.key === filter) ?? REPORT_FILTERS[0], [filter]);
  // all view: apply the project tick/untick before anything else, so the
  // filter buttons and counts reflect what's actually on screen
  const hidden = project ? undefined : hiddenProjects;
  const visibleProjects = useMemo(
    () => (project ? [project] : projects.filter((p) => !hiddenProjects.has(p.id))),
    [project, projects, hiddenProjects],
  );
  // across projects, a report after where a project's unread pages start
  // waits for them: shown now, earlier ones would land above it later
  const boundary = useMemo(
    () =>
      current && visibleProjects.length > 1
        ? readBoundary(
            visibleProjects.map((p) => p.id),
            current.pages,
            current.sort,
          )
        : null,
    [current, visibleProjects],
  );
  const scoped = useMemo(
    () => issues?.filter((i) => !hidden?.has(i.projectId) && withinBoundary(i, boundary, current?.sort)) ?? null,
    [issues, hidden, boundary, current?.sort],
  );
  const totalCount = useMemo(() => {
    if (!fresh || fresh.error) return null;
    let sum = 0;
    for (const p of visibleProjects) {
      const page = fresh.pages[p.id];
      if (!page) continue;
      sum += page.total ?? page.issues.length;
    }
    return sum;
  }, [fresh, visibleProjects]);
  const hasMore = useMemo(
    () => Boolean(fresh && !fresh.error && visibleProjects.some((p) => Boolean(fresh.pages[p.id]?.next))),
    [fresh, visibleProjects],
  );
  // what each tab holds across the ticked projects, whatever the search, as
  // the tabs have always counted
  const tabCounts = useMemo(() => {
    if (!counts || counts.scope !== scope || counts.failed) return null;
    const sums: Record<TriageTabKey, number> = { inbox: 0, open: 0, done: 0, all: 0 };
    for (const p of visibleProjects) {
      const byStatus = counts.byProject[p.id];
      if (!byStatus) continue;
      for (const t of TRIAGE_TABS) {
        const statuses: readonly IssueStatus[] = t.statuses ?? (Object.keys(byStatus) as IssueStatus[]);
        for (const status of statuses) sums[t.key] += byStatus[status];
      }
    }
    return sums;
  }, [counts, scope, visibleProjects]);
  const countsFailed = counts?.scope === scope && counts.failed;
  // whether the shown projects have any report at all, ticked or not: what
  // the search and the filter pills wait for (unknown counts don't hide them)
  const hasReports = useMemo(() => {
    if (!counts || counts.scope !== scope) return false;
    if (counts.failed) return true;
    return Object.values(counts.byProject).some((byStatus) => Object.values(byStatus).some((n) => n > 0));
  }, [counts, scope]);
  // Its own button opens it, or the sidebar's "New view", perhaps clicked on
  // another page: the popover hangs off the filter row, which waits for counts.
  const saveViewShown = saveViewOpen || (saveViewRequested && hasReports);
  // What each filter would list, known only once the unfiltered list has been
  // read to its end: a count of the first pages would be too low.
  const countable = useMemo(() => {
    if (!everything || visibleProjects.some((p) => everything.pages[p.id]?.next !== null)) return null;
    const holds = listHolds({ ...queryKey, filter: "all", priority: "" }, featuresOn);
    return everything.issues.filter((i) => !hidden?.has(i.projectId) && holds(i));
  }, [everything, visibleProjects, hidden, queryKey, featuresOn]);
  const priorityCounts = useMemo(() => {
    if (!countable) return null;
    const counts: Record<IssuePriority, number> = { urgent: 0, high: 0, medium: 0, low: 0, none: 0 };
    for (const issue of countable) counts[issue.priority] += 1;
    return counts;
  }, [countable]);
  // The API has filtered what it sent; rows changed here since, or shown from
  // the unfiltered list, are filtered here.
  const held = useMemo(() => scoped?.filter(listHolds(queryKey, featuresOn)) ?? null, [scoped, queryKey, featuresOn]);
  const filterCounts = useMemo(() => {
    const counts: Partial<Record<ReportFilterKey, number>> = {};
    if (countable) {
      const inPriority = countable.filter((i) => activePriorities.size === 0 || activePriorities.has(i.priority));
      for (const { key, match } of REPORT_FILTERS) counts[key] = inPriority.filter(match).length;
    } else if (
      fresh &&
      !fresh.error &&
      filter === "all" &&
      held &&
      visibleProjects.every((p) => fresh.pages[p.id]?.next === null)
    ) {
      for (const { key, match } of REPORT_FILTERS) counts[key] = held.filter(match).length;
    } else if (totalCount !== null) {
      counts[filter] = totalCount;
    }
    return counts;
  }, [countable, activePriorities, fresh, filter, held, visibleProjects, totalCount]);
  const listedFor = current?.q ?? "";
  const filtered = useMemo(() => {
    if (!held) return null;
    // The API has searched for what the list was read with (in console
    // errors and transcripts too); what was typed since is searched here,
    // among those, until its own list arrives.
    if (typedQuery === "" || searchWords(typedQuery).join(" ") === searchWords(listedFor).join(" ")) return held;
    return held.filter((issue) => {
      const indexed = issueIndex.get(issue.id);
      return indexed ? matchesSearch(indexed.searchHaystack, typedQuery) : matchesIssue(issue, typedQuery);
    });
  }, [held, typedQuery, listedFor, issueIndex]);
  const readSort = current?.sort;
  const visible = useMemo(() => {
    if (!filtered || (sort === "newest" && readSort === "newest")) return filtered;
    return sort === "priority" ? byPriority(filtered) : [...filtered].sort(newerFirst);
  }, [filtered, sort, readSort]);
  // no match in part of the unfiltered list says nothing yet
  const undecided = !fresh && current === everything && !countable && visible?.length === 0;
  const visibleIds = useMemo(() => visible?.map((i) => i.id) ?? [], [visible]);
  const { today, earlier } = useMemo(() => {
    if (!visible || sort === "priority") {
      return { today: [] as IssueListItem[], earlier: [] as IssueListItem[] };
    }
    return splitByToday(visible);
  }, [visible, sort]);
  // group headers only when they separate something, and only in time order
  const grouped = sort === "newest" && today.length > 0 && earlier.length > 0;
  const selected: ReadonlySet<string> = ticks?.scope === scope ? ticks.ids : EMPTY_SET;
  // a ticked row that has left the view (another tab, a search) isn't edited
  const ticked = useMemo(() => visible?.filter((i) => selected.has(i.id)).map((i) => i.id) ?? [], [visible, selected]);
  useEffect(() => {
    visibleIdsRef.current = visibleIds;
    hasSelectionRef.current = ticked.length > 0;
    bulkBusyRef.current = bulk.busy;
  }, [visibleIds, ticked.length, bulk.busy]);
  useEffect(() => {
    anchorRef.current = null;
  }, [scope]);
  useEffect(() => {
    const shownIds = (project ? [project] : projects).map((p) => p.id);
    // an undo puts reports back as they were, wherever the list they are in
    const onRestored = (restored: ReadonlyMap<string, Issue>, before: ReadonlyMap<string, IssueStatus>) => {
      setCounts((prev) =>
        prev
          ? {
              ...prev,
              byProject: moveCounts(
                prev.byProject,
                [...restored.values()].flatMap((issue) => {
                  const from = before.get(issue.id);
                  return from ? [{ projectId: issue.projectId, from, to: issue.status }] : [];
                }),
              ),
            }
          : prev,
      );
      const restore = (prev: ReportsResult | null) => {
        if (!prev || prev.error) return prev;
        const pages = restoreRows(
          prev.pages,
          restored,
          listHolds(prev, featuresOn),
          (issue) => matchesIssue(issue, prev.q),
          prev.sort,
        );
        return withPages(prev, shownIds, pages);
      };
      setResult(restore);
      setUnfiltered(restore);
    };
    restoredListeners.add(onRestored);
    return () => {
      restoredListeners.delete(onRestored);
    };
  }, [project, projects, featuresOn]);
  const currentUrl = `${location.pathname}${location.search}`;
  // what a report opened from here steps through: this list, in this order
  const queue = useMemo<Queue>(
    () => ({
      items: (visible ?? []).map(({ id, projectId }) => ({ id, projectId })),
      back: currentUrl,
      ...(triageOn && { tab: activeTab }),
    }),
    [visible, currentUrl, triageOn, activeTab],
  );
  const noteOpened = useCallback(
    (id: string) => {
      void navigate(currentUrl, { replace: true, state: { tab: activeTab, from: id } });
    },
    [navigate, currentUrl, activeTab],
  );
  const setSelected = useCallback(
    (ids: ReadonlySet<string>) => {
      if (ids.size === 0) anchorRef.current = null;
      setTicks({ scope, ids });
      // the error was about the last change to a selection that is now another
      setBulk((prev) => (prev?.busy ? prev : null));
    },
    [scope],
  );
  const selectAll = useCallback(() => {
    if (bulkBusyRef.current) return;
    setSelected(new Set(visibleIdsRef.current));
  }, [setSelected]);
  const toggle = useCallback(
    (id: string, shiftKey = false) => {
      if (bulkBusyRef.current) return;
      setTicks((prev) => {
        const prevIds = prev?.scope === scope ? prev.ids : EMPTY_SET;
        const next = new Set(prevIds);
        const nextChecked = !prevIds.has(id);
        const ids = visibleIdsRef.current;
        const anchor = anchorRef.current;
        if (shiftKey && anchor) {
          const a = ids.indexOf(anchor);
          const b = ids.indexOf(id);
          if (a !== -1 && b !== -1) {
            const [start, end] = a < b ? [a, b] : [b, a];
            for (let i = start; i <= end; i += 1) {
              const rowId = ids[i];
              if (!rowId) continue;
              if (nextChecked) next.add(rowId);
              else next.delete(rowId);
            }
          } else if (nextChecked) {
            next.add(id);
          } else {
            next.delete(id);
          }
        } else if (nextChecked) {
          next.add(id);
        } else {
          next.delete(id);
        }
        anchorRef.current = id;
        return { scope, ids: next };
      });
      setBulk((prev) => (prev?.busy ? prev : null));
    },
    [scope],
  );

  // The next page of each shown project that has one. One that fails says
  // so beside the button; the pages that came stay.
  const loadMore = useCallback(async () => {
    if (!fresh || fresh.error || fresh.loadingMore) return;
    const moreProjects = visibleProjects.flatMap((p) => {
      const cursor = fresh.pages[p.id]?.next;
      return cursor ? [{ id: p.id, cursor }] : [];
    });
    if (moreProjects.length === 0) return;

    const controller = new AbortController();
    loadMoreController.current?.abort();
    loadMoreController.current = controller;
    const kind = featuresOn ? "bug" : undefined;
    const shownIds = (project ? [project] : projects).map((p) => p.id);
    const read = queryKey;
    const sameList = (prev: ReportsResult | null): prev is ReportsResult =>
      prev !== null && sameResultQuery(prev, read) && !prev.error;

    setResult((prev) => (sameList(prev) ? { ...prev, loadingMore: true, moreError: undefined } : prev));
    const outcomes = await Promise.allSettled(
      moreProjects.map(({ id, cursor }) =>
        api.listIssuesPage(id, {
          kind,
          status: tabDef.statuses,
          priority: apiPriority,
          filter: apiFilter,
          sort: apiSort,
          q: read.q || undefined,
          assigneeId: apiAssigneeId,
          tagId: apiTagId,
          unresolved: apiUnresolved,
          cursor,
          signal: controller.signal,
        }),
      ),
    );
    if (loadMoreController.current === controller) loadMoreController.current = null;
    if (controller.signal.aborted) return;
    const fetched: [string, IssuePage][] = [];
    let failure: string | undefined;
    for (let i = 0; i < outcomes.length; i += 1) {
      const outcome = outcomes[i];
      const more = moreProjects[i];
      if (!outcome || !more) continue;
      if (outcome.status === "fulfilled") {
        fetched.push([more.id, outcome.value]);
        continue;
      }
      // a 401/402 is already navigating away
      if (isAbortError(outcome.reason) || isAuthRedirect(outcome.reason)) return;
      failure ??= outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
    }
    setResult((prev) => {
      if (!sameList(prev)) return prev;
      const pages: Record<string, ProjectPage> = { ...prev.pages };
      for (const [id, page] of fetched) pages[id] = appendPage(pages[id], page);
      return { ...withPages(prev, shownIds, pages), loadingMore: false, moreError: failure };
    });
  }, [
    fresh,
    visibleProjects,
    featuresOn,
    project,
    projects,
    queryKey,
    tabDef.statuses,
    apiPriority,
    apiFilter,
    apiSort,
    apiAssigneeId,
    apiTagId,
    apiUnresolved,
  ]);

  // Every report read so far has left the list (e.g. triaged away): read one
  // more page rather than saying it is empty while older matches exist.
  const ranOut = held !== null && held.length === 0;
  useEffect(() => {
    if (!hasMore || !fresh || fresh.loadingMore || fresh.moreError || !ranOut) return undefined;
    // after this render, once: a StrictMode remount doesn't ask twice
    const id = window.setTimeout(() => void loadMore(), 0);
    return () => window.clearTimeout(id);
  }, [hasMore, fresh, ranOut, loadMore]);

  // Back from a report, the list picks up at that report's row, not at the
  // top: once, when the list first arrives, whether or not that report is
  // still in it. One in an older page waits for that page (as far as a few
  // pages: one gone from the list would otherwise read the whole history).
  useEffect(() => {
    if (!from || returned.current || !fresh) return undefined;
    const row = lists.current?.querySelector<HTMLElement>(`li[data-issue="${CSS.escape(from)}"] a[data-row]`);
    if (!row && hasMore && !fresh.moreError && seekPages.current < RETURN_SEEK_PAGES) {
      if (fresh.loadingMore) return undefined;
      const id = window.setTimeout(() => {
        seekPages.current += 1;
        void loadMore();
      }, 0);
      return () => window.clearTimeout(id);
    }
    returned.current = true;
    const li = row?.closest("li");
    if (!row || !li) return undefined;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "center" });
    li.dataset.returned = "";
    row.addEventListener("blur", () => delete li.dataset.returned, { once: true });
    return undefined;
  }, [from, fresh, hasMore, loadMore]);

  // Ahead of everything the list decides: once the first batch is in, the
  // project isn't empty any more, and the import has to stay on screen.
  if (project && onboardingImportProjectId === project.id && canAdmin(project.team.role)) {
    const close = () => {
      setImporting(false);
      setOnboardingImportProjectId(null);
      retryAll();
    };
    const handleBackToSetup = async () => {
      if (importing) {
        const leave = await confirm({
          title: "Stop the import and leave?",
          description: "Reports already imported stay. To import the rest later, upload the same file again.",
          confirmLabel: "Stop and leave",
          cancelLabel: "Keep importing",
          tone: "neutral",
        });
        if (!leave) return;
      }
      close();
    };
    return (
      <div className="min-h-0 flex-1 lg:overflow-y-auto lg:scrollbar-gutter-stable">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-10 sm:px-6 sm:py-14">
          <header className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5">
              <h1 className="text-2xl font-bold tracking-tight text-emphasis">Import reports from CSV</h1>
              <p className="text-sm text-muted">
                Bring your existing BugHerd, Marker.io, or spreadsheet backlog into {project.name}.
              </p>
            </div>
            <Button type="button" variant="secondary" size="sm" onClick={() => void handleBackToSetup()}>
              Back to setup
            </Button>
          </header>
          <LazyCsvImportWizard
            key={`onboarding-import:${project.id}`}
            projectId={project.id}
            admin
            featuresEnabled={featuresOn}
            onRunningChange={setImporting}
            onImported={(added) => {
              forgetIssueLists();
              setProject(withImported(project, added));
              // Imported reports keep their status, so only All is sure to show them.
              setFallbackTab({ scope: project.id, tab: "all" });
            }}
            onViewReports={close}
          />
        </div>
      </div>
    );
  }

  if (error) {
    return <LoadError variant="page" message={error} onRetry={retryAll} className="min-h-0 flex-1" />;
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
    !tabCounts?.all &&
    !query.trim() &&
    !debouncedQuery &&
    hiddenProjects.size === 0 &&
    failedProjects.length === 0 &&
    issues !== null &&
    issues.length === 0 &&
    (projects.every((p) => projectReportCount(p) === 0) ||
      (projects.every((p) => projectReportCount(p) === undefined) && activeTab === "all"));

  if (isAllProjectsEmpty) {
    return (
      <div className="flex flex-1 items-center justify-center p-6 py-16">
        <EmptyState icon={<Camera />} title="No reports yet">
          <p className="mt-1 text-sm text-muted">Reports from all your projects land here as end-users send them.</p>
        </EmptyState>
      </div>
    );
  }

  // First-run: channel hub, live install verifier, and local widget preview.
  const singleProjectCount = project ? projectReportCount(project) : undefined;
  const isProjectEmpty =
    Boolean(project) &&
    !tabCounts?.all &&
    !query.trim() &&
    !debouncedQuery &&
    issues !== null &&
    issues.length === 0 &&
    (singleProjectCount === 0 || (singleProjectCount === undefined && activeTab === "all"));

  if (isProjectEmpty && project) {
    const isAdmin = canAdmin(project.team.role);
    const handleSampleCreated = (created: Issue) => {
      setCounts((prev) => {
        const byStatus = prev?.byProject[project.id];
        if (!prev || !byStatus) return prev;
        const status = created.status;
        return {
          ...prev,
          byProject: { ...prev.byProject, [project.id]: { ...byStatus, [status]: byStatus[status] + 1 } },
        };
      });
      setResult((prev) => {
        if (!prev || prev.scope !== scope) return prev;
        const existing = prev.pages[project.id];
        const page: ProjectPage = existing
          ? {
              ...existing,
              issues: [created, ...existing.issues],
              total: existing.total === null ? null : existing.total + 1,
            }
          : firstPage({ issues: [created], next: null, total: 1 });
        return withPages(prev, [project.id], { ...prev.pages, [project.id]: page });
      });
    };

    return (
      <div className="min-h-0 flex-1 lg:overflow-y-auto lg:scrollbar-gutter-stable">
        <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-10 sm:px-6 sm:py-14">
          <header className="space-y-1.5">
            <h1 className="text-2xl font-bold tracking-tight text-emphasis">
              {project.historyMonths && olderThanMonths(project.createdAt, project.historyMonths)
                ? `No reports in the last ${project.historyMonths} months`
                : "Waiting for the first report"}
            </h1>
            <p className="text-sm text-muted">
              Install the widget on your app, verify the connection, preview capture, or import an existing CSV backlog.
            </p>
          </header>

          <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-12">
            <div className="flex flex-col gap-6 lg:col-span-7">
              <InstallSnippet
                projectKey={project.key}
                projectId={project.id}
                projectName={project.name}
                allowedOrigins={project.allowedOrigins}
                manageDomainsAction={
                  <Link
                    to={`/projects/${project.id}/settings?tab=general`}
                    className="shrink-0 font-bold text-emphasis underline underline-offset-4"
                  >
                    Manage domains
                  </Link>
                }
              />
              <VerifyInstallPanel
                project={project}
                onProjectChange={setProject}
                showSampleAction={false}
                showSettingsLink
              />
            </div>
            <div className="flex flex-col gap-6 lg:col-span-5">
              <PreviewCapturePanel
                projectId={project.id}
                projectName={project.name}
                onSampleCreated={handleSampleCreated}
              />
              {isAdmin && (
                <section
                  aria-label="Import existing reports"
                  className="flex flex-col gap-3 rounded-xl bg-elevated p-5"
                >
                  <div className="space-y-1">
                    <h2 className="text-sm font-bold text-emphasis">Import existing reports</h2>
                    <p className="text-xs text-muted">
                      Moving from BugHerd, Marker.io, or another tracker? Upload a CSV export to bring your backlog into
                      Tellfix.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      onClick={() => setOnboardingImportProjectId(project.id)}
                    >
                      <Upload aria-hidden className="size-4" />
                      Import from CSV
                    </Button>
                    <Link
                      to={`/projects/${project.id}/settings?tab=tools`}
                      className="text-xs text-muted underline underline-offset-4 hover:text-emphasis"
                    >
                      Open in Settings
                    </Link>
                  </div>
                </section>
              )}
              {teamsOn && isAdmin && (
                <div className="rounded-xl bg-elevated p-5">
                  <h2 className="text-sm font-bold text-emphasis">Invite teammates</h2>
                  <p className="mt-1 text-xs text-muted">
                    Add engineers or QA teammates to {project.team.name} so they can help install and test the widget.
                    Every plan includes unlimited teammates.
                  </p>
                  <Link
                    to={`/projects/${project.id}/team`}
                    className="mt-3 inline-flex items-center text-xs font-bold text-emphasis underline underline-offset-4 focus-ring"
                  >
                    Invite teammates
                  </Link>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    );
  }

  async function applyBulk(patch: IssueTriagePatch): Promise<string | null> {
    if (bulk.busy || ticked.length === 0) return null;
    const applyScope = scope;
    const targetIds = [...ticked];
    const issueById = new Map((issues ?? []).map((i) => [i.id, i]));
    const snapshots = targetIds.flatMap((id) => {
      const item = issueById.get(id);
      if (!item) return [];
      return [
        {
          id,
          before: {
            status: item.status,
            priority: item.priority,
            closeReason: item.closeReason,
            duplicateOf: item.duplicateOf,
            assigneeId: item.assigneeId,
            tags: item.tags,
          },
        },
      ];
    });
    setBulk({ scope: applyScope, busy: true, error: null });
    // Sent 100 at a time; the batches that land show, even when a later one fails.
    const updated = new Map<string, Issue>();
    const shownIds = (project ? [project] : projects).map((p) => p.id);
    const showUpdated = () => {
      if (updated.size === 0) return;
      // a report fetched ahead must not open as it was
      for (const id of updated.keys()) forgetIssue(id);
      setCounts((prev) =>
        prev
          ? {
              ...prev,
              byProject: moveCounts(
                prev.byProject,
                [...updated.values()].flatMap((item) => {
                  const from = issueById.get(item.id)?.status;
                  return from ? [{ projectId: item.projectId, from, to: item.status }] : [];
                }),
              ),
            }
          : prev,
      );
      // on whatever tab is on screen by then: one switched to meanwhile keeps
      // its own reports
      const change = (prev: ReportsResult | null) =>
        prev && prev.scope === applyScope && !prev.error
          ? withPages(prev, shownIds, applyChanges(prev.pages, updated, listHolds(prev, featuresOn)))
          : prev;
      setResult(change);
      setUnfiltered(change);
    };
    const { results, error } = await runBatches(chunkIds(targetIds), (chunk) => api.triageIssues(chunk, patch));
    for (const batch of results) {
      for (const item of batch) {
        updated.set(item.id, item);
      }
    }
    if (error !== undefined) {
      showUpdated();
      const errMsg = isAuthRedirect(error) ? null : (error as Error).message;
      setBulk({ scope: applyScope, busy: false, error: errMsg });
      return errMsg;
    }
    for (const id of targetIds) forgetIssue(id);
    if (typeof patch.duplicateOf === "string") {
      forgetIssue(patch.duplicateOf);
      forgetIssueLists();
    }
    showUpdated();
    anchorRef.current = null;
    setTicks({ scope: applyScope, ids: new Set() });
    setBulk(null);

    // Puts back each report's own status, priority, close reason, assignee and
    // tags, as they were before this change, on whatever list is on screen by then.
    let undoing = false;
    const undo = async () => {
      if (undoing) return;
      undoing = true;
      const restored = new Map<string, Issue>();
      try {
        const { results: undoResults, error: undoError } = await runBatches(
          groupUndoPatches(snapshots, patch),
          (group) => api.triageIssues(group.ids, group.patch),
        );
        for (const batch of undoResults) {
          for (const item of batch) {
            restored.set(item.id, item);
          }
        }
        if (undoError !== undefined && !isAuthRedirect(undoError)) {
          toast.error("Couldn't undo", {
            description: (undoError as Error).message,
            action: { label: "Retry", onClick: () => void undo() },
          });
        }
      } finally {
        undoing = false;
        if (typeof patch.duplicateOf === "string") {
          forgetIssue(patch.duplicateOf);
          forgetIssueLists();
        }
        announceRestored(restored, new Map([...updated].map(([id, item]) => [id, item.status])));
      }
    };
    toast(describeBulkPatch(targetIds.length, patch), {
      action: { label: "Undo", onClick: () => void undo() },
    });
    return null;
  }

  const mergeProjectId = (() => {
    if (project) return project.id;
    if (ticked.length === 0) return null;
    const issueById = new Map((issues ?? []).map((i) => [i.id, i]));
    let common: string | null = null;
    for (const id of ticked) {
      const pid = issueById.get(id)?.projectId;
      if (!pid) return null;
      if (common === null) common = pid;
      else if (common !== pid) return null;
    }
    return common;
  })();

  const canDeleteTicked = (() => {
    if (!triageOn || ticked.length === 0) return false;
    if (project) return canAdmin(project.team.role);
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const issueById = new Map((issues ?? []).map((i) => [i.id, i]));
    return ticked.every((id) => {
      const item = issueById.get(id);
      const proj = item ? projectById.get(item.projectId) : undefined;
      return proj ? canAdmin(proj.team.role) : false;
    });
  })();

  async function deleteBulk() {
    if (bulk.busy || ticked.length === 0) return;
    const applyScope = scope;
    const targetIds = [...ticked];
    const issueById = new Map((issues ?? []).map((i) => [i.id, i]));
    setBulk({ scope: applyScope, busy: true, error: null });
    setBulkDeleteError(null);
    const deleted = new Set<string>();
    const shownIds = (project ? [project] : projects).map((p) => p.id);
    const dropDeleted = () => {
      if (deleted.size === 0) return;
      for (const id of deleted) forgetIssue(id);
      forgetIssueLists();
      const removedMeta = [...deleted].flatMap((id) => {
        const item = issueById.get(id);
        return item ? [{ projectId: item.projectId, status: item.status }] : [];
      });
      setCounts((prev) =>
        prev
          ? {
              ...prev,
              byProject: removeCounts(prev.byProject, removedMeta),
            }
          : prev,
      );
      const drop = (prev: ReportsResult | null) =>
        prev && prev.scope === applyScope && !prev.error
          ? withPages(prev, shownIds, removeFromPages(prev.pages, deleted))
          : prev;
      setResult(drop);
      setUnfiltered(drop);
    };
    const { results, error } = await runBatches(chunkIds(targetIds), async (chunk) => {
      await api.deleteIssues(chunk);
      return chunk;
    });
    for (const chunk of results) {
      for (const id of chunk) deleted.add(id);
    }
    if (error !== undefined) {
      dropDeleted();
      const msg = isAuthRedirect(error) ? null : (error as Error).message;
      setBulk({ scope: applyScope, busy: false, error: msg });
      setBulkDeleteError(msg);
      return;
    }
    dropDeleted();
    anchorRef.current = null;
    setTicks({ scope: applyScope, ids: new Set() });
    setBulk(null);
    setConfirmDelete(false);
    setBulkDeleteError(null);
    toast(targetIds.length === 1 ? "Deleted 1 report" : `Deleted ${targetIds.length} reports`);
  }

  // Known to list nothing: not while it is being read, nor when a project's
  // reports couldn't be, which an export may still find.
  const nothingListed =
    visible !== null && visible.length === 0 && !undecided && !hasMore && failedProjects.length === 0;
  const exportMatchCount = failedProjects.length > 0 ? null : (totalCount ?? (countable && visible?.length) ?? null);

  /** Downloads what the list holds, loaded or not, or only the ticked reports. */
  async function exportReports(what: "listed" | "ticked") {
    if (exporting !== null) return;
    if (what === "listed" && nothingListed) return;
    const jobs = new Map<string, ExportIssuesCsvOptions>();
    if (what === "listed") {
      for (const p of visibleProjects) {
        jobs.set(p.id, {
          kind: featuresOn ? "bug" : undefined,
          status: tabDef.statuses,
          priority: apiPriority,
          filter: apiFilter,
          sort: apiSort,
          q: typedQuery || undefined,
          assigneeId: apiAssigneeId,
          tagId: apiTagId,
          unresolved: apiUnresolved,
        });
      }
    } else {
      const ids = new Map<string, string[]>();
      for (const issue of visible ?? []) {
        if (selected.has(issue.id)) ids.set(issue.projectId, [...(ids.get(issue.projectId) ?? []), issue.id]);
      }
      for (const [id, picked] of ids) jobs.set(id, { ids: picked });
    }
    if (jobs.size === 0) return;
    setExporting(what);
    try {
      const files: CsvExportResult[] = [];
      // one project after another, each being a read of its whole history
      for (const [id, opts] of jobs) {
        const file = await api.exportIssuesCsv(id, opts);
        if (file) files.push(file);
      }
      if (files.length === 0) {
        toast("No matching reports to export");
        return;
      }
      const [only] = files;
      if (only && files.length === 1) {
        triggerCsvDownload(only.blob, only.filename);
        toast("Exported CSV");
        return;
      }
      const merged = mergeCsvExports(await Promise.all(files.map((f) => readBlobText(f.blob))), sort);
      const date = new Date().toISOString().slice(0, 10);
      triggerCsvDownload(new Blob([merged], { type: "text/csv;charset=utf-8" }), `all-projects-issues-${date}.csv`);
      toast("Exported CSV");
    } catch (err) {
      if (!isAuthRedirect(err)) toast.error("Couldn't export", { description: (err as Error).message });
    } finally {
      setExporting(null);
    }
  }

  const hasOtherFilters =
    filter !== "all" ||
    (!project && hiddenProjects.size > 0) ||
    activePriorities.size > 0 ||
    assigneeFilter !== "all" ||
    tagFilter !== "all" ||
    unresolvedOnly;
  const isNarrowed = query.trim() !== "" || params.q !== "" || hasOtherFilters;
  const hasActiveFilters = isNarrowed || sort !== "newest";

  return (
    <div className="min-h-0 flex-1 lg:overflow-y-auto lg:scrollbar-gutter-stable">
      <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-baseline gap-3">
            <h1 className="text-lg font-bold tracking-tight text-emphasis">Reports</h1>
            <span className="text-xs text-muted">
              {tabCounts ? tabCounts.all : countsFailed && totalCount !== null ? totalCount : "…"}
              {project?.historyMonths && ` · Last ${project.historyMonths} months`}
            </span>
          </div>
          {collaborationOn && savedViews.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                aria-label="Saved views"
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border border-default px-2.5 py-1 text-xs focus-ring",
                  activeView
                    ? "bg-interactive-hover text-emphasis"
                    : "text-muted hover:bg-interactive-hover hover:text-emphasis data-[state=open]:bg-interactive-hover data-[state=open]:text-emphasis",
                )}
              >
                <Bookmark className="size-3.5 shrink-0" aria-hidden />
                <span className="max-w-36 truncate" title={activeView ? activeView.name : undefined}>
                  {activeView ? activeView.name : "Views"}
                </span>
                <ChevronDown className="size-3 text-muted" aria-hidden />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="min-w-56">
                {teamViews.length > 0 && (
                  <>
                    <DropdownMenuLabel>Team views</DropdownMenuLabel>
                    {teamViews.map((view) => (
                      <DropdownMenuItem key={view.id} onSelect={() => openSavedView(view)} className="gap-2">
                        <Users className="size-3.5 shrink-0 text-muted" aria-hidden />
                        <span className="min-w-0 flex-1 truncate" title={view.name}>
                          {view.name}
                        </span>
                        {view.pinned && <Pin className="size-3 shrink-0 text-muted" aria-hidden />}
                        {activeView?.id === view.id && <Check className="size-3.5 shrink-0" aria-hidden />}
                      </DropdownMenuItem>
                    ))}
                  </>
                )}
                {personalViews.length > 0 && (
                  <>
                    <DropdownMenuLabel className={teamViews.length > 0 ? "mt-1" : undefined}>
                      Personal views
                    </DropdownMenuLabel>
                    {personalViews.map((view) => (
                      <DropdownMenuItem key={view.id} onSelect={() => openSavedView(view)} className="gap-2">
                        <User className="size-3.5 shrink-0 text-muted" aria-hidden />
                        <span className="min-w-0 flex-1 truncate" title={view.name}>
                          {view.name}
                        </span>
                        {view.pinned && <Pin className="size-3 shrink-0 text-muted" aria-hidden />}
                        {activeView?.id === view.id && <Check className="size-3.5 shrink-0" aria-hidden />}
                      </DropdownMenuItem>
                    ))}
                  </>
                )}
                {activeView && (
                  <DropdownMenuItem onSelect={exitSavedView} className="mt-1 text-muted">
                    Clear active view
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          {hasReports && (
            <div className="flex min-w-40 flex-1 items-center gap-2 rounded-lg border border-interactive px-2.5 py-1.5 text-muted focus-ring-within sm:max-w-xs">
              <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <input
                ref={search}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onBlur={flushQuery}
                onKeyDown={(e) => {
                  if (e.key === "Enter") flushQuery();
                  if (e.key === "Escape") e.currentTarget.blur();
                }}
                placeholder="Search title, reporter, or page…"
                aria-label="Search reports"
                aria-keyshortcuts={formatAriaKeyShortcuts("/", shortcutMode)}
                className="peer w-full min-w-0 bg-transparent text-sm text-emphasis focus-ring-none placeholder:text-muted"
              />
              {query ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Clear search"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={clearSearch}
                  className="-my-1 rounded text-muted"
                >
                  <X className="size-3.5" aria-hidden />
                </Button>
              ) : (
                /* the key that comes here, until it has */
                searchShortcutHint && (
                  <Kbd className="hidden shrink-0 sm:block peer-focus:hidden peer-[:not(:placeholder-shown)]:hidden">
                    {searchShortcutHint}
                  </Kbd>
                )
              )}
            </div>
          )}
          {hasReports && (
            // Reset and Projects sit in the group too, so the row wraps as one.
            <FilterToggleGroup aria-label="Filter reports" value={filter} onValueChange={setFilter} className="ml-auto">
              {/* stable while ticking projects; the count is what this tab
                  holds, where it is known */}
              {visibleFilters.map((f) => (
                <FilterToggleItem key={f.key} value={f.key}>
                  {f.label} <span className="tabular-nums">{filterCounts[f.key]}</span>
                </FilterToggleItem>
              ))}
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="rounded-md px-2 py-1 text-xs text-muted hover:bg-interactive-hover hover:text-emphasis focus-ring"
                >
                  Reset
                </button>
              )}
              {collaborationOn && (
                <SaveViewPopover
                  open={saveViewShown}
                  onOpenChange={(nextOpen) => {
                    setSaveViewDefaultName("");
                    setSaveViewOpen(nextOpen);
                    if (!nextOpen) clearSaveViewRequest?.();
                  }}
                  onSave={handleSaveView}
                  defaultName={saveViewDefaultName}
                  isAllProjects={!project}
                  teams={teams}
                />
              )}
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
                        onCheckedChange={(checked) => toggleHiddenProject(p.id, checked === true)}
                        // keep the menu open while ticking several projects
                        onSelect={(e) => e.preventDefault()}
                      >
                        {p.name}
                      </DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </FilterToggleGroup>
          )}
          {hasReports && visibleProjects.length > 0 && (
            <button
              type="button"
              // not `disabled`, which would drop the focus of whoever pressed it
              aria-disabled={exporting !== null || nothingListed}
              title={nothingListed ? "No matching reports to export" : undefined}
              onClick={() => void exportReports("listed")}
              className="inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs text-muted hover:bg-interactive-hover hover:text-emphasis focus-ring aria-disabled:cursor-not-allowed aria-disabled:bg-transparent aria-disabled:text-muted aria-disabled:opacity-60 aria-disabled:hover:bg-transparent aria-disabled:hover:text-muted"
            >
              <Download className="size-3.5 shrink-0" aria-hidden />
              {exporting === "listed" ? (
                "Exporting…"
              ) : (
                <span>
                  {isNarrowed ? "Export filtered" : "Export listed"}
                  {exportMatchCount !== null && exportMatchCount > 0 && (
                    <>
                      {" "}
                      (<span className="tabular-nums">{exportMatchCount}</span>)
                    </>
                  )}
                </span>
              )}
            </button>
          )}
        </div>

        {collaborationOn && activeView && (
          <div
            data-testid="active-view-bar"
            className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-default bg-elevated/60 px-3 py-1.5 text-xs"
          >
            <Bookmark className="size-3.5 shrink-0 text-muted" aria-hidden />
            <span className="font-bold text-emphasis">{activeView.name}</span>
            <span className="rounded bg-interactive-hover px-1.5 py-0.5 text-xs text-muted">
              {activeView.visibility === "team" ? "Team" : "Personal"}
            </span>
            {isViewModified && (
              <span className="inline-flex items-center gap-1 rounded bg-interactive-hover px-2 py-0.5 text-xs text-emphasis">
                <span className="size-1.5 rounded-full bg-brand" aria-hidden />
                Modified
              </span>
            )}
            <div className="ml-auto flex flex-wrap items-center gap-1.5">
              {isViewModified && activeView.canEdit && (
                <Button
                  type="button"
                  size="sm"
                  disabled={viewBusy}
                  onClick={() => void handleUpdateActiveView()}
                  className="h-6 px-2 text-xs"
                >
                  Update view
                </Button>
              )}
              {isViewModified && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={viewBusy}
                  onClick={() => {
                    setSaveViewDefaultName(`${activeView.name} copy`.slice(0, 80));
                    setSaveViewOpen(true);
                  }}
                  className="h-6 px-2 text-xs"
                >
                  Save as new
                </Button>
              )}
              {activeView.canEdit && (
                <Popover
                  open={renameOpen}
                  onOpenChange={(open) => {
                    if (open) setRenameValue(activeView.name);
                    setRenameOpen(open);
                  }}
                >
                  <PopoverTrigger asChild>
                    <span className="sr-only" aria-hidden />
                  </PopoverTrigger>
                  <PopoverContent
                    align="end"
                    className="w-64 p-3"
                    onCloseAutoFocus={(e) => {
                      e.preventDefault();
                      viewActions.current?.focus();
                    }}
                  >
                    <form onSubmit={(e) => void handleRenameActiveView(e)} className="flex flex-col gap-2.5">
                      <label className="text-xs text-muted">
                        Rename view
                        <Input
                          value={renameValue}
                          onChange={(e) => setRenameValue(e.target.value)}
                          maxLength={80}
                          autoFocus
                          className="mt-1 h-8 text-sm"
                        />
                      </label>
                      <div className="flex justify-end gap-1.5">
                        <Button type="button" variant="secondary" size="sm" onClick={() => setRenameOpen(false)}>
                          Cancel
                        </Button>
                        <Button type="submit" size="sm" disabled={!renameValue.trim() || viewBusy}>
                          Save
                        </Button>
                      </div>
                    </form>
                  </PopoverContent>
                </Popover>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger
                  ref={viewActions}
                  aria-label="View actions"
                  className="rounded-md p-1 text-muted hover:bg-interactive-hover hover:text-emphasis focus-ring"
                >
                  <MoreHorizontal className="size-3.5" aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  onCloseAutoFocus={(e) => {
                    if (!renamePicked.current) return;
                    renamePicked.current = false;
                    e.preventDefault();
                    setRenameValue(activeView.name);
                    setRenameOpen(true);
                  }}
                >
                  {activeView.canEdit && (
                    <DropdownMenuItem
                      onSelect={() => {
                        renamePicked.current = true;
                      }}
                    >
                      <Pencil className="size-3.5" aria-hidden />
                      Rename
                    </DropdownMenuItem>
                  )}
                  {activeView.canEdit && (
                    <DropdownMenuItem onSelect={() => void handleTogglePinActiveView()}>
                      {activeView.pinned ? (
                        <>
                          <PinOff className="size-3.5" aria-hidden />
                          Unpin from sidebar
                        </>
                      ) : (
                        <>
                          <Pin className="size-3.5" aria-hidden />
                          Pin to sidebar
                        </>
                      )}
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onSelect={() => void handleDuplicateActiveView()}>
                    <Copy className="size-3.5" aria-hidden />
                    Duplicate
                  </DropdownMenuItem>
                  {activeView.canEdit && (
                    <DropdownMenuItem
                      onSelect={() => {
                        setDeleteViewError(null);
                        setConfirmDeleteView(true);
                      }}
                      className="mt-1 text-error focus:text-error"
                    >
                      <Trash2 className="size-3.5" aria-hidden />
                      Delete
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
              <button
                type="button"
                aria-label="Exit saved view"
                onClick={exitSavedView}
                className="rounded-md p-1 text-muted hover:bg-interactive-hover hover:text-emphasis focus-ring"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </div>
          </div>
        )}

        {failedProjects.length > 0 && (
          <LoadError
            variant="inline"
            message={partialErrorMessage(failedProjects, project ? 1 : projects.length)}
            onRetry={retryFailedProjects}
            retryLabel="Retry failed"
            className="mt-4"
          />
        )}

        {triageOn && (tabCounts ? tabCounts.all > 0 : countsFailed) && (
          <div className="mt-5 flex flex-wrap items-center gap-1">
            <FilterToggleGroup
              aria-label="Filter reports by status"
              value={activeTab}
              onValueChange={setTab}
              className="gap-1"
            >
              {TRIAGE_TABS.map((t) => (
                <FilterToggleItem
                  key={t.key}
                  value={t.key}
                  className="rounded-none border-b-2 border-transparent px-3 py-2 text-sm text-muted hover:text-emphasis data-[state=on]:border-current data-[state=on]:bg-transparent data-[state=on]:text-emphasis"
                >
                  {tabCounts ? (
                    <>
                      {t.label} <span className="text-xs tabular-nums">{tabCounts[t.key]}</span>
                    </>
                  ) : (
                    t.label
                  )}
                </FilterToggleItem>
              ))}
            </FilterToggleGroup>
            <div className="ml-auto flex flex-wrap items-center gap-2 pb-1">
              {collaborationOn && project && members.length > 0 && (
                <Select
                  aria-label="Filter by assignee"
                  value={assigneeFilter}
                  onValueChange={setAssigneeFilter}
                  align="end"
                  className="gap-1 rounded-md px-2 py-1 text-xs text-emphasis"
                  options={[
                    { value: "all", label: "All assignees" },
                    { value: "unassigned", label: "Unassigned" },
                    ...members.map((m) => ({ value: m.userId, label: m.name ?? m.email })),
                  ]}
                />
              )}
              {collaborationOn && project && projectTags.length > 0 && (
                <Select
                  aria-label="Filter by tag"
                  value={tagFilter}
                  onValueChange={setTagFilter}
                  align="end"
                  className="gap-1 rounded-md px-2 py-1 text-xs text-emphasis"
                  options={[
                    { value: "all", label: "All tags" },
                    ...projectTags.map((t) => ({ value: t.id, label: t.name })),
                  ]}
                />
              )}
              {collaborationOn && (
                <button
                  type="button"
                  aria-pressed={unresolvedOnly}
                  onClick={toggleUnresolvedOnly}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs focus-ring",
                    unresolvedOnly ? "bg-interactive-hover text-emphasis" : "text-muted hover:text-emphasis",
                  )}
                >
                  <MessageSquare className="size-3" aria-hidden />
                  Unresolved
                </button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger
                  className={cn(
                    "flex items-center gap-1 rounded-md px-2.5 py-1 text-xs focus-ring",
                    activePriorities.size > 0
                      ? "bg-interactive-hover text-emphasis"
                      : "text-muted hover:bg-interactive-hover hover:text-emphasis data-[state=open]:bg-interactive-hover data-[state=open]:text-emphasis",
                  )}
                >
                  <span>{priorityFilterLabel(activePriorities)}</span>
                  <ChevronDown className="size-3 text-muted" aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-48">
                  {PRIORITIES.map((p) => (
                    <DropdownMenuCheckboxItem
                      key={p.value}
                      checked={activePriorities.has(p.value)}
                      onCheckedChange={(checked) => togglePriority(p.value, checked === true)}
                      onSelect={(e) => e.preventDefault()}
                    >
                      <PriorityIcon priority={p.value} />
                      <span>{p.label}</span>
                      <span className="ml-auto pl-3 text-xs tabular-nums text-muted">{priorityCounts?.[p.value]}</span>
                    </DropdownMenuCheckboxItem>
                  ))}
                  {activePriorities.size > 0 && (
                    <DropdownMenuItem onSelect={() => clearPriorities()} className="mt-1 text-xs text-muted">
                      Clear priorities
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
              <label className="flex items-center gap-1.5 text-xs text-muted">
                Sort
                <Select
                  aria-label="Sort"
                  value={sort}
                  onValueChange={(v) => setSort(v === "priority" ? "priority" : "newest")}
                  align="end"
                  className="gap-1 rounded-md px-1 py-0.5 text-emphasis"
                  options={[
                    { value: "newest", label: "Newest" },
                    { value: "priority", label: "Priority" },
                  ]}
                />
              </label>
            </div>
          </div>
        )}

        {/* Room under the last row for the floating bar, kept while triage is on:
            taking it away as the bar leaves would shorten the page and, scrolled
            to the bottom, move every row under the pointer. */}
        <div
          ref={lists}
          className={cn("mt-6", triageOn ? "pb-[calc(9rem+env(safe-area-inset-bottom))] sm:pb-24" : "pb-6")}
        >
          {(!visible || undecided) && <Loading className="block pt-10 text-center" />}
          {visible && visible.length > 0 && !grouped && (
            <ReportList
              issues={visible}
              issueIndex={issueIndex}
              projectNames={projectNames}
              selected={selected}
              onToggle={triageOn ? toggle : undefined}
              locked={bulk.busy}
              queue={queue}
              onOpen={noteOpened}
            />
          )}
          {visible && grouped && (
            <>
              <GroupLabel>Today</GroupLabel>
              <ReportList
                issues={today}
                issueIndex={issueIndex}
                projectNames={projectNames}
                selected={selected}
                onToggle={triageOn ? toggle : undefined}
                locked={bulk.busy}
                queue={queue}
                onOpen={noteOpened}
              />
              <GroupLabel>Earlier</GroupLabel>
              <ReportList
                issues={earlier}
                issueIndex={issueIndex}
                projectNames={projectNames}
                selected={selected}
                onToggle={triageOn ? toggle : undefined}
                locked={bulk.busy}
                queue={queue}
                onOpen={noteOpened}
              />
            </>
          )}
          {nothingListed && (
            <div className="flex flex-col items-center gap-3 pb-4 pt-10 text-center">
              <p className="text-sm text-muted">
                {!project && scoped && scoped.length === 0 && hiddenProjects.size > 0
                  ? "No projects ticked - pick some in the Projects filter."
                  : query.trim()
                    ? hasOtherFilters
                      ? `No reports match "${query.trim()}" with current filters.`
                      : `No reports match "${query.trim()}".`
                    : activeTab === "inbox" && !hasOtherFilters
                      ? "Inbox zero. New reports land here until someone triages them."
                      : `No ${filter === "all" ? "" : `${active.label.toLowerCase()} `}reports${hasCollabFilter ? " matching current filters" : activePriorities.size > 0 ? " with that priority" : ""} in ${tabDef.label} ${project ? "in this project" : "across your projects"}.`}
              </p>
              {hasActiveFilters && (
                <Button type="button" variant="secondary" size="sm" onClick={resetFilters}>
                  Clear filters
                </Button>
              )}
            </div>
          )}
          {visible && hasMore && (
            <div className="flex flex-col items-center gap-2 pt-4">
              {fresh?.moreError ? (
                <LoadError
                  variant="inline"
                  compact
                  message={fresh.moreError}
                  onRetry={() => void loadMore()}
                  className="w-full max-w-md"
                />
              ) : fresh?.loadingMore || ranOut ? (
                <p className="text-xs text-muted" role="status">
                  Loading older reports…
                </p>
              ) : (
                <>
                  <p className="text-xs tabular-nums text-muted" role="status">
                    Showing {visible.length}
                    {totalCount !== null ? ` of ${totalCount}` : ""} reports
                  </p>
                  <Button type="button" variant="secondary" size="sm" onClick={() => void loadMore()}>
                    Load more
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
      {triageOn && (
        <BulkBar
          count={ticked.length}
          total={visible?.length ?? 0}
          busy={bulk.busy}
          error={bulk.error}
          members={project ? members : undefined}
          tags={project && collaborationOn ? projectTags : undefined}
          onApply={(patch) => void applyBulk(patch)}
          onPickDuplicate={
            mergeProjectId
              ? () => {
                  setBulkMergeError(null);
                  setMergeOpen(true);
                }
              : undefined
          }
          onExport={() => void exportReports("ticked")}
          exporting={exporting === "ticked"}
          exportDisabled={exporting !== null}
          onDelete={
            canDeleteTicked
              ? () => {
                  setBulkDeleteError(null);
                  setConfirmDelete(true);
                }
              : undefined
          }
          onSelectAll={selectAll}
          onClear={() => setSelected(new Set())}
          returnFocus={firstTick}
        />
      )}
      {mergeProjectId && (
        <MergeReportDialog
          open={mergeOpen}
          projectId={mergeProjectId}
          excludeIds={ticked}
          sourceCount={ticked.length}
          busy={bulk.busy}
          error={bulkMergeError}
          onCancel={() => {
            setMergeOpen(false);
            setBulkMergeError(null);
          }}
          onMerge={(target) => {
            setBulkMergeError(null);
            void applyBulk({ duplicateOf: target.id }).then((err) => {
              if (err) {
                setBulkMergeError(err);
              } else {
                setMergeOpen(false);
                setBulkMergeError(null);
              }
            });
          }}
          onCloseWithoutLinking={() => {
            setBulkMergeError(null);
            void applyBulk({ status: "closed", closeReason: "duplicate" }).then((err) => {
              if (err) {
                setBulkMergeError(err);
              } else {
                setMergeOpen(false);
                setBulkMergeError(null);
              }
            });
          }}
        />
      )}
      <ConfirmDialog
        open={confirmDelete}
        title={ticked.length === 1 ? "Delete 1 report?" : `Delete ${ticked.length} reports?`}
        description="This permanently removes the selected reports, their comments and activity, and all attached media (screenshots, recordings, replays, voice notes, and logs). This cannot be undone."
        confirmLabel="Delete permanently"
        busyLabel="Deleting…"
        tone="destructive"
        busy={bulk.busy}
        error={bulkDeleteError}
        onCancel={() => {
          setConfirmDelete(false);
          setBulkDeleteError(null);
        }}
        onConfirm={() => void deleteBulk()}
      />
      <ConfirmDialog
        open={confirmDeleteView && activeView !== null}
        title={activeView ? `Delete "${activeView.name}"?` : "Delete view?"}
        description={
          activeView?.visibility === "team"
            ? "This removes the shared team view for everyone in the project. Reports themselves are not affected."
            : "This permanently removes your saved view. Reports themselves are not affected."
        }
        confirmLabel="Delete view"
        busyLabel="Deleting…"
        tone="destructive"
        busy={viewBusy}
        error={deleteViewError}
        onCancel={() => {
          setConfirmDeleteView(false);
          setDeleteViewError(null);
        }}
        onConfirm={() => void handleDeleteActiveView()}
      />
    </div>
  );
}
