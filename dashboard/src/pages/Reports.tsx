import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { Camera, Copy, Mic, Play, Search, Tag, User, Video } from "lucide-react";
import type { Issue, IssueTriagePatch, TeamMember } from "@tellfix/shared";

import { BulkBar } from "../components/BulkBar";
import { EmptyState } from "../components/EmptyState";
import { InstallSnippet } from "../components/InstallSnippet";
import { AssigneeAvatar, PriorityIcon, StatusDot } from "../components/TriageControls";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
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
import { priorityLabel, statusLabel, TRIAGE_TABS, byPriority, defaultTab, type TriageTabKey } from "../lib/triage";
import { ALL_PROJECTS, useProject } from "../lib/useProject";
import { cn, isToday, timeAgo } from "../lib/utils";
import { useMe, useModules } from "../lib/modules";
import { memberLabel, useTeamMembers } from "../lib/use-team-members";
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
  assignee,
  triage,
  queue,
  onOpen,
}: {
  issue: Issue;
  title: string;
  path: string;
  reporter: string;
  projectLabel?: string;
  assignee?: TeamMember;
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
      {triage && issue.tags && issue.tags.length > 0 && (
        <span className="hidden shrink-0 items-center gap-1 md:flex">
          {issue.tags.slice(0, 2).map((tag) => (
            <span key={tag} className="rounded-md bg-background px-1.5 py-0.5 text-xs text-muted">
              {tag}
            </span>
          ))}
          {issue.tags.length > 2 && (
            <span className="text-xs text-muted">+{issue.tags.length - 2}</span>
          )}
        </span>
      )}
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
      {triage && assignee && (
        <Tip label={`Assigned to ${memberLabel(assignee)}`}>
          <span className="flex shrink-0">
            <AssigneeAvatar member={assignee} className="size-5" />
          </span>
        </Tip>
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
  assignee,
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
  assignee?: TeamMember;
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
          assignee={assignee}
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
  membersById,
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
  membersById: ReadonlyMap<string, TeamMember>;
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
            assignee={issue.assigneeId ? membersById.get(issue.assigneeId) : undefined}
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
  const { userId: currentUserId } = useMe();
  // Without triage every report stays as it arrived: one list, no tabs.
  const triageOn = has("triage");
  // Feature requests are tracked under Features, when there is one.
  const featuresOn = has("features");
  const [pickedFilter, setFilter] = useState<ReportFilterKey>("all");
  const [assigneeFilter, setAssigneeFilter] = useState<string>("all");
  const [selectedTags, setSelectedTags] = useState<ReadonlySet<string>>(EMPTY_SET);
  const teamIds = useMemo(
    () => (project ? (project.team ? [project.team.id] : []) : projects.flatMap((p) => (p.team ? [p.team.id] : []))),
    [project, projects],
  );
  const { byTeam: membersByTeam, byUser: membersById, allMembers } = useTeamMembers(teamIds);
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
  // all-projects view: ids unticked in the Projects dropdown
  const [hiddenProjects, setHiddenProjects] = useState<ReadonlySet<string>>(new Set());
  // keyed by scope so switching projects reads as loading, not stale data
  // `reading` while older pages are still on their way; `read` names the read
  // the list came from
  const [result, setResult] = useState<{
    scope: string;
    read?: object;
    issues?: Issue[];
    reading?: boolean;
    error?: string;
  } | null>(null);

  const scope = project?.id ?? ALL_PROJECTS;
  const lists = useRef<HTMLDivElement>(null);
  // "/" goes to search, as in most tools that have one; Escape leaves it
  const search = useRef<HTMLInputElement>(null);
  const toSearch = useCallback(() => search.current?.focus(), []);
  useShortcut("/", toSearch);
  const firstTick = useCallback(() => lists.current?.querySelector<HTMLInputElement>('input[type="checkbox"]'), []);

  // Back from a report, the list picks up at that report's row, not at the top:
  // once, when the list first arrives, whether or not that report is still in it.
  const from = readFrom(location.state);
  const returned = useRef(false);
  // A report in an older page waits for that page; one gone from the list
  // waits for the last.
  useEffect(() => {
    if (!from || returned.current || !result?.issues) return;
    const row = lists.current?.querySelector<HTMLElement>(`li[data-issue="${CSS.escape(from)}"] a[data-row]`);
    if (!row && result.reading) return;
    returned.current = true;
    const li = row?.closest("li");
    if (!row || !li) return;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: "center" });
    li.dataset.returned = "";
    row.addEventListener("blur", () => delete li.dataset.returned, { once: true });
  }, [from, result]);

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
    const stopped = () => cancelled;
    // With features on, a feature request lives on the Features board, so
    // only bugs are read at all.
    const kind = featuresOn ? "bug" : undefined;
    const shown = project ? [project] : projects;
    // Each project's reports read so far; the list shows them as they arrive,
    // newest first across projects, and says when older ones are still coming.
    const sofar = new Map<string, Issue[]>();
    // A report triaged here while older pages were on their way keeps its
    // change: this read's own earlier list has it.
    const read = {};
    const show = (reading: boolean) =>
      setResult((prev) => {
        const listed = new Map(prev?.read === read ? (prev.issues ?? []).map((i) => [i.id, i]) : []);
        const issues = shown.flatMap((p) => sofar.get(p.id) ?? []).map((i) => listed.get(i.id) ?? i);
        return { scope, read, issues: newestFirst(issues), reading };
      });
    Promise.all(
      shown.map((p) =>
        api
          .listIssues(p.id, {
            kind,
            stopped,
            onPage: (issues) => {
              if (cancelled) return;
              sofar.set(p.id, issues);
              show(true);
            },
          })
          .then((issues) => {
            sofar.set(p.id, issues);
          }),
      ),
    )
      .then(() => {
        if (!cancelled) show(false);
      })
      .catch((e: Error) => {
        // A 401/402 is already navigating away; rendering it just flashes a
        // red banner over a page that is about to be replaced.
        if (!cancelled && !isAuthRedirect(e)) setResult({ scope, error: e.message });
      });
    return () => {
      cancelled = true;
    };
  }, [project, projects, scope, featuresOn]);

  const current = result?.scope === scope ? result : null;
  const issues = current?.issues ?? null;
  const bulk = bulkState?.scope === scope ? bulkState : { busy: false, error: null };
  const error = current?.error ?? null;
  const projectNames = useMemo(
    () => (project ? undefined : new Map(projects.map((p) => [p.id, p.name]))),
    [project, projects],
  );
  const issueIndex = useMemo(() => {
    const map = new Map<string, IndexedIssue>();
    if (issues) {
      for (const issue of issues) {
        map.set(issue.id, indexIssue(issue));
      }
    }
    return map;
  }, [issues]);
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
  const scoped = useMemo(
    () => issues?.filter((i) => !hidden?.has(i.projectId)) ?? null,
    [issues, hidden],
  );
  const activeTab = useMemo<TriageTabKey>(
    () => (!triageOn ? "all" : picked?.scope === scope ? picked.tab : defaultTab(scoped ?? [])),
    [triageOn, picked, scope, scoped],
  );
  const tabDef = useMemo(
    () => TRIAGE_TABS.find((t) => t.key === activeTab) ?? TRIAGE_TABS[0],
    [activeTab],
  );
  const tabIssues = useMemo(
    () => (scoped ? scoped.filter(tabDef.match) : null),
    [scoped, tabDef],
  );
  const tabCounts = useMemo(() => {
    const counts: Record<TriageTabKey, number> = { inbox: 0, open: 0, done: 0, all: 0 };
    if (!scoped) return counts;
    for (const issue of scoped) {
      for (const { key, match } of TRIAGE_TABS) {
        if (match(issue)) counts[key] += 1;
      }
    }
    return counts;
  }, [scoped]);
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
  const allTags = useMemo(() => {
    if (!scoped) return [];
    const set = new Set<string>();
    for (const issue of scoped) {
      for (const tag of issue.tags ?? []) set.add(tag);
    }
    return [...set].sort();
  }, [scoped]);
  const activeSelectedTags = useMemo(() => {
    if (selectedTags.size === 0) return EMPTY_SET;
    const known = new Set(allTags);
    const next = new Set([...selectedTags].filter((t) => known.has(t)));
    return next;
  }, [selectedTags, allTags]);
  const filtered = useMemo(() => {
    if (!tabIssues) return null;
    const q = query.trim().toLowerCase();
    const { match: matchesFilter } = active;
    return tabIssues.filter((issue) => {
      if (!matchesFilter(issue)) return false;
      if (assigneeFilter === "unassigned" && issue.assigneeId) return false;
      if (assigneeFilter === "me" && (!currentUserId || issue.assigneeId !== currentUserId)) return false;
      if (
        assigneeFilter !== "all" &&
        assigneeFilter !== "unassigned" &&
        assigneeFilter !== "me" &&
        issue.assigneeId !== assigneeFilter
      ) {
        return false;
      }
      if (activeSelectedTags.size > 0) {
        const tags = issue.tags ?? [];
        for (const tag of activeSelectedTags) {
          if (!tags.includes(tag)) return false;
        }
      }
      if (!q) return true;
      const indexed = issueIndex.get(issue.id);
      return indexed ? indexed.searchHaystack.includes(q) : matchesIssue(issue, q);
    });
  }, [tabIssues, active, assigneeFilter, currentUserId, activeSelectedTags, query, issueIndex]);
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
  // Bulk assignee picker: only offer teammates who belong to every ticked report's team.
  const bulkMembers = useMemo(() => {
    if (project?.team) return membersByTeam.get(project.team.id) ?? allMembers;
    if (ticked.length === 0) return allMembers;
    const projectTeam = new Map(projects.map((p) => [p.id, p.team?.id]));
    const tickedSet = new Set(ticked);
    const teams = new Set<string>();
    for (const issue of visible ?? []) {
      if (!tickedSet.has(issue.id)) continue;
      const tid = projectTeam.get(issue.projectId);
      if (tid) teams.add(tid);
    }
    if (teams.size === 1) {
      const [only] = teams;
      return only ? (membersByTeam.get(only) ?? []) : [];
    }
    return [];
  }, [project, projects, ticked, visible, membersByTeam, allMembers]);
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

  // All view with nothing anywhere: no snippet (it's per-project).
  if (!project && issues && issues.length === 0) {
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
  if (project && issues && issues.length === 0) {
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

  async function applyBulk(patch: IssueTriagePatch) {
    if (bulk.busy) return;
    setBulk({ scope, busy: true, error: null });
    try {
      const updated = new Map((await api.triageIssues(ticked, patch)).map((i) => [i.id, i]));
      // a report fetched ahead must not open as it was
      for (const id of ticked) forgetIssue(id);
      setResult((prev) =>
        prev?.issues ? { ...prev, issues: prev.issues.map((i) => updated.get(i.id) ?? i) } : prev,
      );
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
              {scoped ? scoped.length : "…"}
              {/* more than this: older reports are still on their way */}
              {scoped && current?.reading && "+"}
            </span>
          </div>
          {issues && issues.length > 0 && (
            <label className="flex min-w-40 flex-1 items-center gap-2 rounded-lg border border-interactive px-2.5 py-1.5 text-muted focus-within:ring-[3px] focus-within:ring-focus sm:max-w-xs">
              <Search className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <input
                ref={search}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => e.key === "Escape" && e.currentTarget.blur()}
                placeholder="Search title, reporter, tag, or page…"
                aria-label="Search reports"
                aria-keyshortcuts="/"
                className="peer w-full min-w-0 bg-transparent text-sm text-emphasis outline-none placeholder:text-muted"
              />
              {/* the key that comes here, until it has */}
              <Kbd className="hidden shrink-0 sm:block peer-focus:hidden peer-[:not(:placeholder-shown)]:hidden">/</Kbd>
            </label>
          )}
          {issues && issues.length > 0 && (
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
              {triageOn && allMembers.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label="Filter by assignee"
                    className={cn(
                      "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs hover:bg-interactive-hover hover:text-emphasis data-[state=open]:bg-interactive-hover data-[state=open]:text-emphasis",
                      assigneeFilter === "all" ? "text-muted" : "bg-interactive-hover text-emphasis",
                    )}
                  >
                    <User className="size-3 shrink-0" aria-hidden />
                    {assigneeFilter === "all"
                      ? "Assignee"
                      : assigneeFilter === "me"
                        ? "Assigned to me"
                        : assigneeFilter === "unassigned"
                          ? "Unassigned"
                          : (() => {
                              const m = membersById.get(assigneeFilter);
                              return m ? memberLabel(m) : "Assignee";
                            })()}
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-48">
                    <DropdownMenuItem onSelect={() => setAssigneeFilter("all")}>All assignees</DropdownMenuItem>
                    {currentUserId && (
                      <DropdownMenuItem onSelect={() => setAssigneeFilter("me")}>Assigned to me</DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={() => setAssigneeFilter("unassigned")}>Unassigned</DropdownMenuItem>
                    {allMembers.map((m) => (
                      <DropdownMenuItem key={m.userId} onSelect={() => setAssigneeFilter(m.userId)}>
                        <AssigneeAvatar member={m} />
                        <span className="truncate">{memberLabel(m)}</span>
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              {triageOn && allTags.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label="Filter by tags"
                    className={cn(
                      "flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs hover:bg-interactive-hover hover:text-emphasis data-[state=open]:bg-interactive-hover data-[state=open]:text-emphasis",
                      activeSelectedTags.size === 0 ? "text-muted" : "bg-interactive-hover text-emphasis",
                    )}
                  >
                    <Tag className="size-3 shrink-0" aria-hidden />
                    Tags{activeSelectedTags.size > 0 ? ` (${activeSelectedTags.size})` : ""}
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="min-w-44">
                    {allTags.map((tag) => (
                      <DropdownMenuCheckboxItem
                        key={tag}
                        checked={activeSelectedTags.has(tag)}
                        onCheckedChange={(checked) =>
                          setSelectedTags((prev) => {
                            const next = new Set(prev);
                            if (checked === true) next.add(tag);
                            else next.delete(tag);
                            return next;
                          })
                        }
                        onSelect={(e) => e.preventDefault()}
                      >
                        {tag}
                      </DropdownMenuCheckboxItem>
                    ))}
                    {activeSelectedTags.size > 0 && (
                      <DropdownMenuItem onSelect={() => setSelectedTags(EMPTY_SET)}>Clear tags</DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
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

        {triageOn && scoped && scoped.length > 0 && (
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
                {t.label} <span className="text-xs">{tabCounts[t.key]}</span>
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
            <ReportList issues={visible} issueIndex={issueIndex} projectNames={projectNames} membersById={membersById} selected={selected} onToggle={triageOn ? toggle : undefined} locked={bulk.busy} queue={queue} onOpen={noteOpened} />
          )}
          {visible && grouped && (
            <>
              <GroupLabel>Today</GroupLabel>
              <ReportList issues={today} issueIndex={issueIndex} projectNames={projectNames} membersById={membersById} selected={selected} onToggle={triageOn ? toggle : undefined} locked={bulk.busy} queue={queue} onOpen={noteOpened} />
              <GroupLabel>Earlier</GroupLabel>
              <ReportList issues={earlier} issueIndex={issueIndex} projectNames={projectNames} membersById={membersById} selected={selected} onToggle={triageOn ? toggle : undefined} locked={bulk.busy} queue={queue} onOpen={noteOpened} />
            </>
          )}
          {visible && current?.reading && (
            <p className="pt-4 text-center text-xs text-muted" role="status">
              Loading older reports…
            </p>
          )}
          {visible && visible.length === 0 && !current?.reading && (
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
        </div>
      </div>
      {triageOn && (
        <BulkBar
          count={ticked.length}
          busy={bulk.busy}
          error={bulk.error}
          members={bulkMembers}
          availableTags={allTags}
          onApply={(patch) => void applyBulk(patch)}
          onClear={() => setSelected(new Set())}
          returnFocus={firstTick}
        />
      )}
    </div>
  );
}
