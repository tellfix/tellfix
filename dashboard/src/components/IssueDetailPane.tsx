import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useSession } from "@hono/auth-js/react";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  GitMerge,
  Inbox,
  Lightbulb,
  RotateCcw,
  Sparkles,
  Trash2,
  ZoomIn,
} from "lucide-react";
import { toast } from "sonner";
import type {
  Delivery,
  DuplicateTarget,
  IntegrationProvider,
  Issue,
  IssueComment,
  IssueEvent,
  IssueTriagePatch,
  ProjectDestination,
  ProjectTag,
  TeamMember,
} from "@tellfix/shared";
import {
  SessionReplay,
  type SessionReplayHandle,
  type SessionReplayMarker,
  type SessionReplayMeta,
} from "@tellfix/replay";
import "@tellfix/replay/styles.css";
import { requestAddress, requestFailed } from "@tellfix/cli/src/timeline.ts";

import { api, ApiError, isAuthRedirect } from "../lib/api";
import { cachedShareUrl, formatAiHandoff, rememberShare } from "../lib/ai-handoff";
import { consumeBootIssue, forgetIssueLists } from "../lib/boot-cache";
import { useFlash } from "../lib/flash";
import { syncsComments } from "../lib/integrations";
import { cachedIssue, forgetIssue, prefetchIssue } from "../lib/issue-cache";
import { formatAriaKeyShortcuts, formatShortcutHint, notForShortcuts, shortcutKey, useShortcutMode } from "../lib/keys";
import { trailCursor, trailTimes } from "../lib/trail";
import {
  environmentMeta,
  importanceLabel,
  importSourceName,
  isAppReport,
  issueTitle,
  openableUrl,
  pageLabel,
} from "../lib/issue";
import { requestGate } from "../lib/latest";
import { afterTriage, issuePath, position, readQueue, type Queue, type QueueItem } from "../lib/queue";
import { applyTriage, revertTriage, statusLabel, TRIAGE_TABS, undoPatch } from "../lib/triage";
import { canAdmin } from "../lib/team";
import { useProject } from "../lib/useProject";
import { usePageTitle } from "../lib/page-title";
import { cn } from "../lib/utils";
import { useModules } from "../lib/modules";
import { useAppEvents } from "../lib/use-app-events";
import { ConfirmDeleteDialog } from "./ConfirmDeleteDialog";
import { CopyButton } from "./CopyButton";
import { ErrorBoundary } from "./ErrorBoundary";
import { Eyebrow } from "./Eyebrow";
import { IssueDeliveries } from "./IssueDeliveries";
import { IssueDiscussionPanel } from "./IssueDiscussionPanel";
import { IssueFeature } from "./IssueFeature";
import { IssuePropertiesCard } from "./IssuePropertiesCard";
import { AppSteps, CrashBlock, VideoWithTaps } from "./IssueAppEvents";
import { IssueTrail } from "./IssueTrail";
import { ReporterCard } from "./IssueReporter";
import { IssueSentry } from "./IssueSentry";
import { ShareLinkPopover } from "./ShareLinkPopover";
import { SimilarReports } from "./SimilarReports";
import { Lightbox } from "./Lightbox";
import { StatusDot } from "./TriageControls";
import { Button } from "./ui/button";
import { StatusBanner } from "./ui/status-banner";
import { LoadError } from "./ui/load-error";
import { Loading } from "./ui/loading";
import { Tip } from "./ui/tooltip";

function renderReplayFallback(error: Error, reset: () => void) {
  return <LoadError variant="inline" message={`Session replay failed: ${error.message}`} onRetry={reset} />;
}

function Figure({ label, aside, children }: { label: string; aside?: string; children: React.ReactNode }) {
  return (
    <figure>
      <div className="flex items-baseline justify-between px-1 pb-2">
        <Eyebrow as="h2">{label}</Eyebrow>
        {aside && <span className="text-xs text-muted">{aside}</span>}
      </div>
      {children}
    </figure>
  );
}

function Shot({ label, url, onZoom }: { label: string; url: string; onZoom: (u: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onZoom(url)}
      aria-label={`Enlarge ${label.toLowerCase()}`}
      className="group relative block w-full overflow-hidden rounded-xl"
    >
      <img src={url} alt={label} className="w-full cursor-zoom-in group-hover:opacity-95" />
      <span className="pointer-events-none absolute right-3 top-3 flex items-center gap-1 rounded-md bg-elevated px-2 py-1 text-xs text-emphasis opacity-0 group-hover:opacity-100">
        <ZoomIn className="h-3.5 w-3.5" /> Enlarge
      </span>
    </button>
  );
}

/** A move to resolved, told not to email the reporter when "Notify reporter"
 *  is unticked on a report that has an email. */
function withNotify(issue: Issue, notifyReporter: boolean, patch: IssueTriagePatch): IssueTriagePatch {
  const hasReporterEmail = !!issue.metadata.identity?.email?.trim();
  return patch.status === "resolved" && hasReporterEmail && !notifyReporter
    ? { ...patch, notifyReporter: false }
    : patch;
}

/** The one obvious next triage action, with its shortcut. */
function TriageBar({
  issue,
  busy,
  error,
  notifyReporter,
  onNotifyReporterChange,
  onChange,
  onQuick,
}: {
  issue: Issue;
  busy: boolean;
  error: string | null;
  notifyReporter: boolean;
  onNotifyReporterChange: (next: boolean) => void;
  onChange: (patch: IssueTriagePatch) => void;
  /** Accept and Resolve: the triage decisions, which move on to the next report. */
  onQuick: (patch: IssueTriagePatch) => void;
}) {
  const done = issue.status === "resolved" || issue.status === "closed";
  const shortcutMode = useShortcutMode();
  const acceptHint = formatShortcutHint("A", shortcutMode);
  const resolveHint = formatShortcutHint("E", shortcutMode);
  const hasReporterEmail = !!issue.metadata.identity?.email?.trim();
  return (
    <div className="flex flex-wrap items-center gap-2">
      {issue.status === "new" && (
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          aria-keyshortcuts={formatAriaKeyShortcuts("A", shortcutMode)}
          onClick={() => onQuick({ status: "open" })}
        >
          <Inbox /> Accept {acceptHint && <kbd className="text-xs text-muted">{acceptHint}</kbd>}
        </Button>
      )}
      {!done && (
        <Button
          size="sm"
          variant="secondary"
          disabled={busy}
          aria-keyshortcuts={formatAriaKeyShortcuts("E", shortcutMode)}
          onClick={() => onQuick(withNotify(issue, notifyReporter, { status: "resolved" }))}
        >
          <Check /> Resolve {resolveHint && <kbd className="text-xs text-muted">{resolveHint}</kbd>}
        </Button>
      )}
      {!done && hasReporterEmail && (
        <label className="flex cursor-pointer items-center gap-1.5 px-1 text-xs text-muted select-none hover:text-default">
          <input
            type="checkbox"
            checked={notifyReporter}
            disabled={busy}
            onChange={(e) => onNotifyReporterChange(e.target.checked)}
            className="size-3.5 accent-[var(--bg-brand)]"
          />
          Notify reporter
        </label>
      )}
      {done && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onChange({ status: "open" })}>
          <RotateCcw /> Reopen
        </Button>
      )}
      {error && (
        <StatusBanner as="span" className="text-xs">
          {error}
        </StatusBanner>
      )}
    </div>
  );
}

/** One step through the list the report came from, or a dead one at its end. */
function Step({
  item,
  queue,
  label,
  shortcut,
  children,
}: {
  item: QueueItem | undefined;
  queue: Queue;
  label: string;
  shortcut: string;
  children: React.ReactNode;
}) {
  const shortcutMode = useShortcutMode();
  const box = "grid size-6 place-items-center rounded-md [&_svg]:size-4";
  if (!item) {
    return (
      <button type="button" disabled aria-label={label} className={`${box} opacity-40`}>
        {children}
      </button>
    );
  }
  return (
    <Tip label={label} keys={shortcut}>
      <Link
        to={issuePath(item)}
        state={{ queue }}
        aria-label={label}
        aria-keyshortcuts={formatAriaKeyShortcuts(shortcut, shortcutMode)}
        className={`${box} hover:bg-interactive-hover hover:text-emphasis`}
      >
        {children}
      </Link>
    </Tip>
  );
}

/** Drops what is cached of two reports a merge (or its undo) changed, and of
 *  the lists they are on, so the next screen to show them reads them again. */
function forgetMerge(id: string, targetId: string): void {
  forgetIssue(id);
  forgetIssue(targetId);
  forgetIssueLists();
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2 text-xs">
      <span className="shrink-0 text-muted">{label}</span>
      <span className="truncate text-default" title={value}>
        {value}
      </span>
    </div>
  );
}

const EMPTY_DELIVERIES: Delivery[] = [];

export function IssueDetailPane({ issueId, projectId }: { issueId: string; projectId: string }) {
  // a report fetched ahead, as the one before or after, paints at once
  const [issue, setIssue] = useState<Issue | null>(() => cachedIssue(issueId) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [reloadAttempt, setReloadAttempt] = useState(0);
  const [pollRetry, setPollRetry] = useState(0);
  const hasIssueRef = useRef(issue !== null);
  useEffect(() => {
    hasIssueRef.current = issue !== null;
  }, [issue]);
  const [zoomUrl, setZoomUrl] = useState<string | null>(null);
  const [events, setEvents] = useState<IssueEvent[]>([]);
  const [comments, setComments] = useState<IssueComment[]>([]);
  const [destinations, setDestinations] = useState<ProjectDestination[]>([]);
  const commentSyncProviders = useMemo(() => {
    const providers: IntegrationProvider[] = [];
    for (const d of issue?.deliveries ?? EMPTY_DELIVERIES) {
      if (d.status !== "sent" || !d.destinationId) continue;
      const dest = destinations.find((x) => x.id === d.destinationId);
      if (dest && "syncComments" in dest.config && syncsComments(dest.config) && !providers.includes(d.provider)) {
        providers.push(d.provider);
      }
    }
    return providers;
  }, [issue?.deliveries, destinations]);
  const [projectTags, setProjectTags] = useState<ProjectTag[]>([]);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const { data: session } = useSession();
  const currentUserId = session?.user?.id;
  const [triage, setTriage] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // Unticking "Notify reporter" holds for this report only: the pane stays
  // mounted as Resolve moves on, and the next report starts ticked again.
  const [muteReporterFor, setMuteReporterFor] = useState<string | null>(null);
  const notifyReporter = muteReporterFor !== issueId;
  const setNotifyReporter = (next: boolean) => setMuteReporterFor(next ? null : issueId);
  const [copiedForAi, flashCopiedForAi] = useFlash(1500);
  // Orders the answers that write `issue` and `events`: a poll that left before
  // a local change must not land after it and put the old values back.
  const [issueGate] = useState(requestGate);
  const [activityGate] = useState(requestGate);
  const triageInFlight = useRef(false);
  // Set once this report has sent the screen on to another: keys pressed before
  // the next one is up still reach this one's listener, and must not act on it.
  const leaving = useRef(false);
  // A save outlives the report it was made on; what it does next asks this first.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const { has } = useModules();
  const { project, projects } = useProject();
  usePageTitle(issue ? (project ? `${issueTitle(issue)} · ${project.name}` : issueTitle(issue)) : null);
  const triageOn = has("triage");
  const collaborationOn = has("collaboration");
  const teamsOn = has("teams");
  const team = useMemo(() => projects.find((p) => p.id === projectId)?.team, [projects, projectId]);
  const teamId = team?.id;
  // owners and admins govern project tags and may delete anyone's comment
  const teamAdmin = team ? canAdmin(team.role) : false;
  // An app's steps: loaded once per report, not again each time a poll
  // brings a fresh link to the same file.
  const appEvents = useAppEvents(issue?.events);

  const replayRef = useRef<SessionReplayHandle>(null);
  const [replayState, setReplayState] = useState<{
    issueId: string;
    meta: SessionReplayMeta | null;
    time: number;
  }>({ issueId, meta: null, time: 0 });
  const replayMeta = replayState.issueId === issueId ? replayState.meta : null;
  const replayTime = replayState.issueId === issueId ? replayState.time : 0;

  // Playback reports its clock every frame; the trail only needs to hear when
  // the clock passes one of its entries, so only that is kept in state.
  const replayTrailTimes = useMemo(() => (issue ? trailTimes(issue.metadata) : []), [issue]);
  const handleReplayMeta = useCallback(
    (meta: SessionReplayMeta) => {
      setReplayState((prev) => ({
        issueId,
        meta,
        time: trailCursor(replayTrailTimes, meta.startTime, prev.issueId === issueId ? prev.time : 0),
      }));
    },
    [issueId, replayTrailTimes],
  );
  const handleReplayTime = useCallback(
    (time: number) => {
      setReplayState((prev) => {
        const meta = prev.issueId === issueId ? prev.meta : null;
        const next = meta ? trailCursor(replayTrailTimes, meta.startTime, time) : time;
        if (prev.issueId === issueId && prev.time === next) return prev;
        return { issueId, meta, time: next };
      });
    },
    [issueId, replayTrailTimes],
  );

  const replayMarkers = useMemo<SessionReplayMarker[]>(() => {
    if (!replayMeta || !issue) return [];
    const meta = issue.metadata;
    const markers: SessionReplayMarker[] = [];
    for (const req of meta.requests ?? []) {
      if (!requestFailed(req)) continue;
      const at = Math.max(0, Math.min(req.at - replayMeta.startTime, replayMeta.totalTime));
      const outcome = req.status !== undefined ? String(req.status) : `failed: ${req.failed}`;
      markers.push({
        at,
        label: `${req.method} ${requestAddress(req.url, meta.url)} (${outcome})`,
        tone: "error",
      });
    }
    for (const entry of meta.console ?? []) {
      if (entry.level !== "error") continue;
      const at = Math.max(0, Math.min(entry.at - replayMeta.startTime, replayMeta.totalTime));
      markers.push({
        at,
        label: entry.text.slice(0, 120),
        tone: "error",
      });
    }
    return markers;
  }, [issue, replayMeta]);

  const seekReplayTo = useCallback(
    (atEpochMs: number) => {
      if (!replayMeta) return;
      replayRef.current?.seek(Math.max(0, atEpochMs - replayMeta.startTime));
    },
    [replayMeta],
  );

  const navigate = useNavigate();
  const state = useLocation().state;
  const queue = useMemo(() => readQueue(state), [state]);
  const at = queue ? position(queue, issueId) : null;
  const prev = at?.prev;
  const next = at?.next;

  // the reports either side, fetched now so stepping to them is instant
  useEffect(() => {
    if (prev) prefetchIssue(prev.id);
    if (next) prefetchIssue(next.id);
  }, [prev, next]);

  const loadActivity = useCallback(() => {
    if (!triageOn) return;
    const ticket = activityGate.next();
    api
      .getIssueActivity(issueId)
      .then((next) => {
        if (activityGate.isCurrent(ticket)) setEvents(next);
      })
      .catch(() => {
        /* the log is secondary; the issue itself still renders */
      });
  }, [issueId, triageOn, activityGate]);

  useEffect(() => {
    loadActivity();
    return () => activityGate.invalidate();
  }, [loadActivity, activityGate]);

  useEffect(() => {
    if (!collaborationOn) return;
    let cancelled = false;
    api
      .listIssueComments(issueId)
      .then((list) => {
        if (!cancelled) setComments(list);
      })
      .catch(() => undefined);
    api
      .listProjectTags(projectId)
      .then((list) => {
        if (!cancelled) setProjectTags(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [issueId, projectId, collaborationOn]);

  useEffect(() => {
    if (!teamsOn || !teamId) return;
    let cancelled = false;
    api
      .listMembers(teamId)
      .then((list) => {
        if (!cancelled) setMembers(list);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [teamsOn, teamId]);

  /** A change made here, applied to the issue as it is now - not as it was
   *  when the action started - and outranking any poll already out. */
  const updateIssue = useCallback(
    (change: (prev: Issue) => Issue) => {
      issueGate.invalidate();
      // a step back here must not paint it as it was
      forgetIssue(issueId);
      setIssue((prev) => (prev ? change(prev) : prev));
    },
    [issueGate, issueId],
  );

  // Shows the change at once and puts it back if the server refuses it.
  const changeTriage = useCallback(
    async (patch: IssueTriagePatch, optimistic?: { duplicateTarget?: DuplicateTarget }): Promise<boolean> => {
      if (!issue || triage.busy) return false;
      const before = {
        status: issue.status,
        priority: issue.priority,
        closeReason: issue.closeReason,
        duplicateOf: issue.duplicateOf,
        duplicateTarget: issue.duplicateTarget,
        assigneeId: issue.assigneeId,
        assignee: issue.assignee,
      };
      triageInFlight.current = true;
      updateIssue((prev) => ({
        ...applyTriage(prev, patch),
        ...(optimistic?.duplicateTarget && { duplicateTarget: optimistic.duplicateTarget }),
      }));
      setTriage({ busy: true, error: null });
      try {
        const saved = await api.triageIssue(issueId, patch);
        // PATCH answers without deliveries; keep the ones on screen
        updateIssue((prev) => ({ ...saved, deliveries: prev.deliveries }));
        setTriage({ busy: false, error: null });
        loadActivity();
        return true;
      } catch (e) {
        // only the fields this patch touched; anything else that changed
        // while it was out stays
        updateIssue((prev) => revertTriage(prev, before, patch));
        setTriage({ busy: false, error: isAuthRedirect(e) ? null : (e as Error).message });
        return false;
      } finally {
        triageInFlight.current = false;
      }
    },
    [issue, issueId, triage.busy, loadActivity, updateIssue],
  );
  // An Undo pressed later must act on the report as it is then (and wait its
  // turn behind a change still saving), not on the one its toast was made with.
  const latestChangeTriage = useRef(changeTriage);
  useEffect(() => {
    latestChangeTriage.current = changeTriage;
  }, [changeTriage]);

  /**
   * Accept or Resolve. Opened from a list, that is the decision on this report,
   * so the screen moves straight on to the next one while the change saves,
   * and says what it did, with an Undo that puts it back and returns here.
   * Opened on its own, the change is made in place.
   */
  const quickTriage = useCallback(
    (patch: IssueTriagePatch) => {
      if (!issue || triage.busy || leaving.current) return;
      if (!queue || !at) {
        void changeTriage(patch);
        return;
      }
      const here = { id: issue.id, projectId: issue.projectId };
      const before = {
        status: issue.status,
        priority: issue.priority,
        closeReason: issue.closeReason,
        duplicateOf: issue.duplicateOf,
        duplicateTarget: issue.duplicateTarget,
      };
      const title = issueTitle(issue);
      const verb = patch.status === "open" ? "Accepted" : "Resolved";
      // on the All tab, say, the report stays in the list: step past it
      const stays = TRIAGE_TABS.find((t) => t.key === queue.tab)?.match(applyTriage(issue, patch)) ?? false;
      const onward = afterTriage(queue, issue.id, stays);
      if (!onward && stays) {
        void changeTriage(patch);
        return;
      }
      const returnHere = () => navigate(issuePath(here), { state: { queue } });
      const backToList = () => navigate(queue.back, { state: { tab: queue.tab, from: here.id } });

      forgetIssue(here.id);
      const saving = api.triageIssue(here.id, patch);
      if (onward) {
        leaving.current = true;
        navigate(issuePath(onward.item), { state: { queue: onward.queue } });
      } else {
        // the last one: the list it goes back to reads the change, so show it
        // here and go once it has landed - unless they have gone elsewhere
        triageInFlight.current = true;
        updateIssue((prev) => applyTriage(prev, patch));
        setTriage({ busy: true, error: null });
        void saving
          .then(() => {
            if (mounted.current) backToList();
          })
          .catch(() => undefined)
          .finally(() => {
            triageInFlight.current = false;
          });
      }

      const id = toast(verb, {
        description: title,
        action: {
          label: "Undo",
          onClick: () => {
            void saving.then(
              () =>
                api.triageIssue(here.id, undoPatch(before, patch)).then(
                  () => {
                    forgetIssue(here.id);
                    returnHere();
                  },
                  (e: unknown) => {
                    if (!isAuthRedirect(e)) toast.error("Couldn't undo", { description: (e as Error).message });
                  },
                ),
              // the change never happened: its own toast says so, and there is nothing to undo
              () => undefined,
            );
          },
        },
      });
      saving.catch((e: unknown) => {
        if (isAuthRedirect(e)) return;
        if (!onward) {
          updateIssue((prev) => revertTriage(prev, before, patch));
          setTriage({ busy: false, error: (e as Error).message });
        }
        // the same toast, so its Undo can't be pressed on a change that didn't happen
        toast.error(`Couldn't mark it ${verb.toLowerCase()}`, {
          id,
          description: `${title}. ${(e as Error).message}`,
          action: onward ? { label: "Open", onClick: returnHere } : undefined,
        });
      });
    },
    [issue, triage.busy, queue, at, changeTriage, navigate, updateIssue],
  );

  /** Merge this report into `target`: advances the triage queue when opened
   *  from a list, or updates in place when opened directly, always with Undo. */
  const mergeInto = useCallback(
    async (target: Issue) => {
      if (!issue || triage.busy || leaving.current) return;
      const patch: IssueTriagePatch = { duplicateOf: target.id };
      const targetTitle = issueTitle(target);
      const before = {
        status: issue.status,
        priority: issue.priority,
        closeReason: issue.closeReason,
        duplicateOf: issue.duplicateOf,
        duplicateTarget: issue.duplicateTarget,
      };
      const undo = undoPatch(before, patch);

      if (queue && at) {
        const stays = TRIAGE_TABS.find((t) => t.key === queue.tab)?.match(applyTriage(issue, patch)) ?? false;
        const onward = afterTriage(queue, issue.id, stays);
        if (onward || !stays) {
          const here = { id: issue.id, projectId: issue.projectId };
          const returnHere = () => navigate(issuePath(here), { state: { queue } });
          const backToList = () => navigate(queue.back, { state: { tab: queue.tab, from: here.id } });
          forgetIssue(here.id);
          const saving = api.triageIssue(here.id, patch);
          if (onward) {
            leaving.current = true;
            navigate(issuePath(onward.item), { state: { queue: onward.queue } });
          } else {
            triageInFlight.current = true;
            updateIssue((prev) => ({
              ...applyTriage(prev, patch),
              duplicateTarget: { id: target.id, title: targetTitle, status: target.status },
            }));
            setTriage({ busy: true, error: null });
            void saving
              .then(() => {
                if (mounted.current) backToList();
              })
              .catch(() => undefined)
              .finally(() => {
                triageInFlight.current = false;
              });
          }

          const toastId = toast("Merged into report", {
            description: targetTitle,
            action: {
              label: "Undo",
              onClick: () => {
                void saving.then(
                  () =>
                    api.triageIssue(here.id, undo).then(
                      () => {
                        forgetMerge(here.id, target.id);
                        returnHere();
                      },
                      (e: unknown) => {
                        if (!isAuthRedirect(e)) toast.error("Couldn't undo", { description: (e as Error).message });
                      },
                    ),
                  () => undefined,
                );
              },
            },
          });
          saving.catch((e: unknown) => {
            if (isAuthRedirect(e)) return;
            if (!onward) {
              updateIssue((prev) => revertTriage(prev, before, patch));
              setTriage({ busy: false, error: (e as Error).message });
            }
            toast.error("Couldn't merge report", {
              id: toastId,
              description: `${targetTitle}. ${(e as Error).message}`,
              action: onward ? { label: "Open", onClick: returnHere } : undefined,
            });
          });
          return;
        }
      }

      const ok = await changeTriage(patch, {
        duplicateTarget: { id: target.id, title: targetTitle, status: target.status },
      });
      if (!ok) return;
      forgetMerge(issue.id, target.id);
      toast("Merged into report", {
        description: targetTitle,
        action: {
          label: "Undo",
          onClick: () => {
            void latestChangeTriage.current(undo).then((undone) => {
              if (undone) forgetMerge(issue.id, target.id);
            });
          },
        },
      });
    },
    [issue, triage.busy, queue, at, changeTriage, navigate, updateIssue],
  );

  /** Clear this report's duplicate link in place, with an Undo toast. */
  const unmergeCurrent = useCallback(async () => {
    if (!issue || !issue.duplicateOf || triage.busy) return;
    const patch: IssueTriagePatch = { status: "open" };
    const before = {
      status: issue.status,
      priority: issue.priority,
      closeReason: issue.closeReason,
      duplicateOf: issue.duplicateOf,
      duplicateTarget: issue.duplicateTarget,
    };
    const prevTargetTitle = issue.duplicateTarget?.title ?? "another report";
    const was = issue.duplicateOf;
    const ok = await changeTriage(patch);
    if (!ok) return;
    forgetMerge(issue.id, was);
    toast("Unmerged report", {
      description: prevTargetTitle,
      action: {
        label: "Undo",
        onClick: () => {
          void latestChangeTriage.current(undoPatch(before, patch)).then((undone) => {
            if (undone) forgetMerge(issue.id, was);
          });
        },
      },
    });
  }, [issue, triage.busy, changeTriage]);

  /** Permanently deletes this report and all attached media, then advances
   *  the queue or returns to the report list. */
  const deleteCurrent = useCallback(async () => {
    if (!issue || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    const id = issue.id;
    const isFeature = issue.kind === "feature";
    try {
      await api.deleteIssue(id);
    } catch (e) {
      if (!isAuthRedirect(e)) setDeleteError((e as Error).message);
      setDeleting(false);
      return;
    }
    forgetIssue(id);
    forgetIssueLists();
    // The deletion still invalidates caches if the user has already left.
    if (!mounted.current) return;
    setConfirmDelete(false);
    setDeleting(false);
    toast("Report deleted");
    leaving.current = true;
    const onward = queue && at ? afterTriage(queue, id, false) : null;
    if (onward) {
      navigate(issuePath(onward.item), { state: { queue: onward.queue } });
    } else if (queue) {
      navigate(queue.back, { state: { tab: queue.tab } });
    } else {
      navigate(`/projects/${projectId}${isFeature ? "/features" : ""}`);
    }
  }, [issue, deleting, queue, at, navigate, projectId]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (notForShortcuts(e) || leaving.current) return;
      const key = shortcutKey(e);
      // j/k step through the list, as in a mail client; no animation, as for any key
      const step = key === "j" ? next : key === "k" ? prev : undefined;
      if (step && queue) {
        e.preventDefault();
        leaving.current = true;
        navigate(issuePath(step), { state: { queue } });
        return;
      }
      // a backend without triage has no API for these
      if (!issue || !triageOn) return;
      if (key === "a" && issue.status === "new") {
        e.preventDefault();
        quickTriage({ status: "open" });
      }
      if (key === "e" && issue.status !== "resolved" && issue.status !== "closed") {
        e.preventDefault();
        quickTriage(withNotify(issue, notifyReporter, { status: "resolved" }));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [issue, triageOn, quickTriage, notifyReporter, next, prev, queue, navigate]);

  // Fetched fresh even when the cache painted it: it may have changed since.
  // Gated like the poll, so a change made here in the meantime isn't undone.
  useEffect(() => {
    let cancelled = false;
    const ticket = issueGate.next();
    consumeBootIssue(issueId)
      .then((loaded) => {
        if (!cancelled && issueGate.isCurrent(ticket)) {
          setIssue(loaded);
          setError(null);
          setRefreshError(null);
        }
      })
      .catch((e: Error) => {
        if (cancelled || isAuthRedirect(e)) return;
        // gone, or no longer this person's to see: a cached copy must not
        // stay on screen with its triage menus working
        const gone = e instanceof ApiError && (e.status === 404 || e.status === 403);
        if (hasIssueRef.current && !gone) {
          setRefreshError(e.message);
          return;
        }
        if (gone) {
          forgetIssue(issueId);
          setIssue(null);
          setRefreshError(null);
        }
        setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [issueId, issueGate, reloadAttempt]);

  const retryLoad = () => {
    setError(null);
    setRefreshError(null);
    setReloadAttempt((n) => n + 1);
  };

  // transcription runs in the background after ingest - poll while pending so
  // the transcript appears without a manual refresh
  useEffect(() => {
    const pending =
      issue?.audio?.transcriptStatus === "pending" ||
      issue?.video?.transcriptStatus === "pending" ||
      issue?.deliveries?.some((d) => d.status === "pending");
    if (!pending) return;
    let cancelled = false;
    const delay = Math.min(30_000, 3_000 * 2 ** pollRetry);
    const t = setTimeout(() => {
      const ticket = issueGate.next();
      api
        .getIssue(issueId)
        .then((next) => {
          // a triage still out would be undone by a read taken before it
          // landed; its answer re-arms this poll
          if (cancelled || triageInFlight.current || !issueGate.isCurrent(ticket)) return;
          setPollRetry(0);
          setRefreshError(null);
          setIssue(next);
        })
        .catch((e: unknown) => {
          // a read gone stale meanwhile says nothing about the current one
          if (cancelled || isAuthRedirect(e) || !issueGate.isCurrent(ticket)) return;
          setPollRetry((n) => n + 1);
        });
    }, delay);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [issue, issueId, issueGate, pollRetry]);

  // a feature request is reached from, and goes back to, Features
  const fromFeatures = issue?.kind === "feature";
  const back = (
    <div className="mb-3 flex items-center justify-between gap-3">
      {/* back to the very list it came from - the all-projects one, on its tab - when it came from one */}
      <Link
        to={queue ? queue.back : `/projects/${projectId}${fromFeatures ? "/features" : ""}`}
        state={queue && { tab: queue.tab, from: issueId }}
        className="flex w-fit items-center gap-1 text-xs text-muted hover:text-emphasis"
      >
        <ArrowLeft className="h-3.5 w-3.5" /> {fromFeatures && !queue ? "Features" : "Reports"}
      </Link>
      {queue && at && (
        <div className="flex items-center gap-0.5 text-muted">
          <span className="mr-1.5 text-xs">
            {at.index + 1} / {at.total}
          </span>
          <Step item={prev} queue={queue} label="Previous report" shortcut="K">
            <ChevronUp />
          </Step>
          <Step item={next} queue={queue} label="Next report" shortcut="J">
            <ChevronDown />
          </Step>
        </div>
      )}
    </div>
  );

  if (error && !issue) {
    return (
      <div className="p-4 sm:p-6">
        {back}
        <LoadError variant="section" message={error} onRetry={retryLoad} />
      </div>
    );
  }

  if (!issue) {
    return (
      <div className="p-4 sm:p-6">
        {back}
        <Loading />
      </div>
    );
  }

  const m = issue.metadata;
  const trimmedNote = issue.text?.trim() ?? "";
  const showNoteFigure = trimmedNote.length > 140 || /[\r\n]/.test(trimmedNote);
  // a short one-line note is read in full as the title, so it isn't clamped;
  // anything else in the title (a long note, a page title, a URL, a crash) is
  const noteIsTitle = trimmedNote !== "" && !showNoteFigure;
  // one transcript panel beside the media: a report has voice OR a recording
  const transcript = issue.audio?.transcriptStatus
    ? { label: "Voice transcript", text: issue.audio.transcript, status: issue.audio.transcriptStatus }
    : issue.video?.transcriptStatus
      ? { label: "Recording transcript", text: issue.video.transcript, status: issue.video.transcriptStatus }
      : null;
  // Link the page or screen only when its URL is a valid http(s) address:
  // deep links, custom schemes, relative paths, and unparseable values stay plain text.
  const pageHref = openableUrl(m);
  const pageText = isAppReport(m) ? m.title.trim() || m.url : pageLabel(m.url);
  const pageLink = pageHref ? (
    <a
      href={pageHref}
      target="_blank"
      rel="noreferrer"
      className="flex min-w-0 max-w-full items-center gap-1 text-emphasis underline underline-offset-4"
    >
      <span className="truncate">{pageText}</span>
      <ExternalLink className="h-3 w-3 shrink-0" />
    </a>
  ) : (
    pageText && <span className="min-w-0 max-w-full truncate text-emphasis">{pageText}</span>
  );
  return (
    <article className="mx-auto w-full max-w-6xl">
      <header className="px-4 pt-6 sm:px-6">
        {back}
        {refreshError && (
          <LoadError
            variant="inline"
            message={`Couldn't refresh report: ${refreshError}`}
            onRetry={retryLoad}
            className="mb-3"
          />
        )}
        <h1 className={cn("text-lg tracking-tight text-emphasis wrap-anywhere", !noteIsTitle && "line-clamp-2")}>
          {issueTitle(issue)}
        </h1>
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
          {issue.kind === "feature" && (
            <span className="flex items-center gap-1 text-emphasis">
              <Lightbulb className="h-3.5 w-3.5" aria-hidden />
              Feature request
              {issue.importance && ` · ${importanceLabel(issue.importance)}`}
            </span>
          )}
          <span>{new Date(issue.createdAt).toLocaleString()}</span>
          {pageLink}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          {triageOn ? (
            <TriageBar
              issue={issue}
              busy={triage.busy}
              error={triage.error}
              notifyReporter={notifyReporter}
              onNotifyReporterChange={setNotifyReporter}
              onChange={(patch) => void changeTriage(patch)}
              onQuick={quickTriage}
            />
          ) : (
            <div />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                let url = has("shares") ? cachedShareUrl(issue.id) : null;
                if (url) {
                  try {
                    const { share } = await api.getIssueShare(issue.id);
                    url = rememberShare(issue.id, share);
                  } catch {
                    toast.error("Couldn't check the guest link. Try again.");
                    return;
                  }
                }
                try {
                  await navigator.clipboard.writeText(formatAiHandoff(issue, url));
                  flashCopiedForAi();
                } catch {
                  toast.error("Couldn't copy to the clipboard");
                }
              }}
            >
              {copiedForAi ? (
                <>
                  <Check className="size-3.5" />
                  Copied
                </>
              ) : (
                <>
                  <Sparkles className="size-3.5" />
                  Copy for AI
                </>
              )}
            </Button>
            {has("shares") && <ShareLinkPopover key={issue.id} issueId={issue.id} />}
            {triageOn && teamAdmin && (
              <button
                type="button"
                disabled={triage.busy || deleting}
                onClick={() => {
                  setDeleteError(null);
                  setConfirmDelete(true);
                }}
                aria-label="Delete report"
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-error bg-error px-2.5 text-xs text-error focus-ring hover:bg-error-hover disabled:opacity-50"
              >
                <Trash2 className="size-3.5" aria-hidden />
                Delete
              </button>
            )}
          </div>
        </div>
        {issue.duplicateOf && (
          <div
            className="mt-4 flex items-center justify-between gap-3 rounded-xl bg-elevated px-3.5 py-2.5"
            aria-label="Merged report"
          >
            <div className="flex min-w-0 items-center gap-2 text-xs">
              <GitMerge className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
              <span className="shrink-0 text-muted">Merged into</span>
              <Link
                to={`/projects/${issue.projectId}/issues/${issue.duplicateOf}`}
                className="min-w-0 truncate text-emphasis underline underline-offset-4"
              >
                {issue.duplicateTarget?.title ?? "another report"}
              </Link>
              {issue.duplicateTarget && (
                <span className="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-background px-2 py-0.5 text-xs text-default">
                  <StatusDot status={issue.duplicateTarget.status} />
                  {statusLabel(issue.duplicateTarget.status)}
                </span>
              )}
            </div>
            {triageOn && (
              <button
                type="button"
                disabled={triage.busy}
                onClick={() => void unmergeCurrent()}
                className="shrink-0 text-xs text-muted hover:text-emphasis disabled:opacity-50"
              >
                Unmerge
              </button>
            )}
          </div>
        )}
        {issue.kind === "feature" && has("features") && (
          <IssueFeature
            issue={issue}
            projectId={projectId}
            onChange={(next) => updateIssue((prev) => ({ ...prev, featureId: next.featureId }))}
          />
        )}
        {has("integrations") && (
          <IssueDeliveries
            issueId={issue.id}
            projectId={projectId}
            deliveries={issue.deliveries ?? EMPTY_DELIVERIES}
            onChange={(deliveries) => updateIssue((prev) => ({ ...prev, deliveries }))}
            onDestinationsChange={setDestinations}
          />
        )}
      </header>

      <div className="mt-6 grid gap-8 p-4 pt-6 sm:p-6 lg:grid-cols-[minmax(0,1.75fr)_minmax(260px,1fr)]">
        <div className="min-w-0 space-y-6">
          {issue.session?.url && (
            <Figure label="Session replay" aside={issue.audio ? "with voice" : undefined}>
              <ErrorBoundary resetKey={issue.session.url} fallback={renderReplayFallback}>
                <SessionReplay
                  ref={replayRef}
                  url={issue.session.url}
                  audioUrl={issue.audio?.url}
                  vw={m.viewport.width}
                  vh={m.viewport.height}
                  // local storage serves files behind the session cookie
                  credentials="include"
                  onMeta={handleReplayMeta}
                  onTimeChange={handleReplayTime}
                  markers={replayMarkers}
                />
              </ErrorBoundary>
            </Figure>
          )}
          {issue.crash && <CrashBlock crash={issue.crash} />}
          {issue.video?.url && (
            <Figure label="Screen recording" aside={appEvents?.state === "ready" ? "taps marked" : undefined}>
              {appEvents?.state === "ready" ? (
                <VideoWithTaps url={issue.video.url} events={appEvents.events} viewport={m.viewport} />
              ) : (
                <video controls src={issue.video.url} className="w-full rounded-xl" />
              )}
            </Figure>
          )}
          {issue.crop?.url && (
            <Figure
              label="Highlighted region"
              aside={
                issue.region
                  ? `${issue.region.width}×${issue.region.height} · (${issue.region.x}, ${issue.region.y})`
                  : undefined
              }
            >
              <Shot label="Highlighted region" url={issue.crop.url} onZoom={setZoomUrl} />
            </Figure>
          )}
          {issue.screenshot?.url && (
            <Figure label={issue.session ? "Last frame" : "Full screenshot"}>
              <Shot
                label={issue.session ? "Last frame" : "Full screenshot"}
                url={issue.screenshot.url}
                onZoom={setZoomUrl}
              />
            </Figure>
          )}
          {/* single-line notes up to 140 chars already read in full as the header title */}
          {showNoteFigure && (
            <Figure label="Note">
              {/* a pasted URL or stack trace has nowhere to break; break it anyway */}
              <p className="whitespace-pre-wrap rounded-xl bg-elevated p-4 text-sm leading-relaxed text-default wrap-anywhere">
                {issue.text}
              </p>
            </Figure>
          )}
          {appEvents && <AppSteps loaded={appEvents} crash={issue.crash} />}
          {/* with a session, the voice plays inside the replay instead */}
          {issue.audio && !issue.session && (
            <Figure label="Voice note">
              <audio controls src={issue.audio.url} className="w-full">
                <track kind="captions" />
              </audio>
            </Figure>
          )}
        </div>

        <aside className="min-w-0">
          {triageOn && (
            <IssuePropertiesCard
              issue={issue}
              projectId={projectId}
              members={members}
              projectTags={projectTags}
              busy={triage.busy}
              collaborationOn={collaborationOn}
              canManageTags={teamAdmin}
              onTriage={(patch) => void changeTriage(withNotify(issue, notifyReporter, patch))}
              onProjectTagCreated={(tag) =>
                setProjectTags((prev) => [...prev, tag].sort((a, b) => a.name.localeCompare(b.name)))
              }
            />
          )}

          <SimilarReports
            key={`similar-${issue.id}`}
            issue={issue}
            // a feature request is grouped by attaching it to a feature, not by
            // look-alikes; what was merged into it still shows
            suggest={!(issue.kind === "feature" && has("features") && !issue.duplicateOf)}
            canMerge={triageOn}
            busy={triage.busy}
            onMergeInto={(target) => void mergeInto(target)}
            onActivityChange={loadActivity}
          />

          <IssueDiscussionPanel
            key={issue.id}
            issue={issue}
            comments={comments}
            events={events}
            members={members}
            currentUserId={currentUserId}
            teamAdmin={teamAdmin}
            collaborationOn={triageOn && collaborationOn}
            commentSyncProviders={commentSyncProviders}
            onCommentsChange={(next) => {
              setComments(next);
              const unresolved = next.filter((c) => !c.parentCommentId && !c.resolvedAt).length;
              updateIssue((prev) => ({ ...prev, unresolvedThreadCount: unresolved }));
            }}
          />

          <ReporterCard identity={m.identity} fields={m.fields} reviewLink={m.reviewLink} emails={issue.emails} />

          {/* status is only set when transcription ran; "done" implies text */}
          {transcript && (
            <div className="mb-6">
              <div className="flex items-center justify-between px-1 pb-2">
                <Eyebrow as="h2">{transcript.label}</Eyebrow>
                {transcript.text && <CopyButton text={transcript.text} />}
              </div>
              {transcript.text ? (
                <p className="max-h-80 overflow-y-auto overscroll-contain whitespace-pre-wrap wrap-anywhere rounded-xl bg-elevated p-4 text-sm leading-relaxed text-default">
                  {transcript.text}
                </p>
              ) : (
                <p className="px-1 text-xs text-muted">
                  {transcript.status === "pending" ? "Transcribing…" : "Transcription failed."}
                </p>
              )}
            </div>
          )}

          <IssueSentry issue={issue} />

          <Eyebrow as="h2" className="block px-1 pb-1">
            Environment
          </Eyebrow>
          {issue.imported && (
            <Meta
              label="Imported from"
              value={`${importSourceName(issue.imported.source)} · ${issue.imported.originalId}`}
            />
          )}
          {/* an imported report knows only what the tool it came from kept */}
          {environmentMeta(m).map((row) => (
            <Meta key={row.label} label={row.label} value={row.value} />
          ))}

          <IssueTrail
            metadata={m}
            reportedAt={issue.createdAt}
            replayStart={replayMeta?.startTime}
            replayTime={replayMeta ? replayTime : undefined}
            onSeek={replayMeta ? seekReplayTo : undefined}
          />
        </aside>
      </div>

      {zoomUrl && <Lightbox src={zoomUrl} onClose={() => setZoomUrl(null)} />}
      <ConfirmDeleteDialog
        open={confirmDelete}
        title="Delete this report?"
        description="This permanently removes the report, its comments and activity, and all attached media (screenshots, recordings, replays, voice notes, and logs). This cannot be undone."
        busy={deleting}
        error={deleteError}
        onCancel={() => {
          setConfirmDelete(false);
          setDeleteError(null);
        }}
        onConfirm={() => void deleteCurrent()}
      />
    </article>
  );
}
