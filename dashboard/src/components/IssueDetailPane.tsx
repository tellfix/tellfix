import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { ArrowLeft, Check, ChevronDown, ChevronUp, ExternalLink, GitMerge, Inbox, Lightbulb, RotateCcw, ZoomIn } from "lucide-react";
import { toast } from "sonner";
import type { DuplicateTarget, Issue, IssueEvent, IssueTriagePatch } from "@tellfix/shared";
import { SessionReplay } from "@tellfix/replay";

import { api, isAuthRedirect } from "../lib/api";
import { cachedIssue, forgetIssue, prefetchIssue } from "../lib/issue-cache";
import { notForShortcuts, shortcutKey } from "../lib/keys";
import { environmentMeta, importanceLabel, importSourceName, isAppReport, issueTitle, openableUrl, pageLabel } from "../lib/issue";
import { requestGate } from "../lib/latest";
import { afterTriage, issuePath, position, readQueue, type Queue, type QueueItem } from "../lib/queue";
import { applyTriage, closeReasonLabel, describeEvent, revertTriage, statusLabel, TRIAGE_TABS, undoPatch } from "../lib/triage";
import { timeAgo } from "../lib/utils";
import { useModules } from "../lib/modules";
import { useAppEvents } from "../lib/use-app-events";
import { CopyButton } from "./CopyButton";
import { Eyebrow } from "./Eyebrow";
import { IssueDeliveries } from "./IssueDeliveries";
import { IssueFeature } from "./IssueFeature";
import { AppSteps, CrashBlock, VideoWithTaps } from "./IssueAppEvents";
import { IssueTrail } from "./IssueTrail";
import { ReporterCard } from "./IssueReporter";
import { IssueSentry } from "./IssueSentry";
import { SimilarReports } from "./SimilarReports";
import { Lightbox } from "./Lightbox";
import { PriorityMenu, StatusDot, StatusMenu } from "./TriageControls";
import { Button } from "./ui/button";
import { Loading } from "./ui/loading";
import { Tip } from "./ui/tooltip";

function Figure({
  label,
  aside,
  children,
}: {
  label: string;
  aside?: string;
  children: React.ReactNode;
}) {
  return (
    <figure>
      <div className="flex items-baseline justify-between px-1 pb-2">
        <Eyebrow>{label}</Eyebrow>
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

/** Status, priority and the one obvious next step, with its shortcut. */
function TriageBar({
  issue,
  busy,
  error,
  onChange,
  onQuick,
}: {
  issue: Issue;
  busy: boolean;
  error: string | null;
  onChange: (patch: IssueTriagePatch) => void;
  /** Accept and Resolve: the triage decisions, which move on to the next report. */
  onQuick: (patch: IssueTriagePatch) => void;
}) {
  const done = issue.status === "resolved" || issue.status === "closed";
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <StatusMenu status={issue.status} closeReason={issue.closeReason ?? undefined} onChange={onChange} disabled={busy} shortcut="s" />
      <PriorityMenu priority={issue.priority} onChange={onChange} disabled={busy} shortcut="p" />
      {issue.status === "closed" && issue.closeReason && (
        <span className="text-xs text-muted">{closeReasonLabel(issue.closeReason)}</span>
      )}
      {issue.status === "new" && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => onQuick({ status: "open" })}>
          <Inbox /> Accept <kbd className="text-xs text-muted">A</kbd>
        </Button>
      )}
      {!done && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => onQuick({ status: "resolved" })}>
          <Check /> Resolve <kbd className="text-xs text-muted">E</kbd>
        </Button>
      )}
      {done && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onChange({ status: "open" })}>
          <RotateCcw /> Reopen
        </Button>
      )}
      {error && <span className="text-xs text-error">{error}</span>}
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
        aria-keyshortcuts={shortcut}
        className={`${box} hover:bg-interactive-hover hover:text-emphasis`}
      >
        {children}
      </Link>
    </Tip>
  );
}

function Activity({ issue, events }: { issue: Issue; events: IssueEvent[] }) {
  return (
    <div className="mb-6">
      <Eyebrow className="block px-1 pb-2">Activity</Eyebrow>
      <ol className="space-y-2 px-1 text-xs">
        <li className="flex items-baseline justify-between gap-3">
          <span className="text-default">Reported</span>
          <span className="shrink-0 text-xs text-muted">{timeAgo(issue.createdAt)}</span>
        </li>
        {events.map((e) => (
          <li key={e.id} className="flex items-baseline justify-between gap-3">
            <span className="text-default">{describeEvent(e)}</span>
            <span className="shrink-0 text-xs text-muted">{timeAgo(e.createdAt)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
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

export function IssueDetailPane({ issueId, projectId }: { issueId: string; projectId: string }) {
  // a report fetched ahead, as the one before or after, paints at once
  const [issue, setIssue] = useState<Issue | null>(() => cachedIssue(issueId) ?? null);
  const [error, setError] = useState<string | null>(null);
  const [zoomUrl, setZoomUrl] = useState<string | null>(null);
  const [events, setEvents] = useState<IssueEvent[]>([]);
  const [triage, setTriage] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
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
  const triageOn = has("triage");
  // An app's steps: loaded once per report, not again each time a poll
  // brings a fresh link to the same file.
  const appEvents = useAppEvents(issue?.events);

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
                        forgetIssue(here.id);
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
      toast("Merged into report", {
        description: targetTitle,
        action: {
          label: "Undo",
          onClick: () => {
            void changeTriage(undo);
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
    const ok = await changeTriage(patch);
    if (!ok) return;
    toast("Unmerged report", {
      description: prevTargetTitle,
      action: {
        label: "Undo",
        onClick: () => {
          void changeTriage(undoPatch(before, patch));
        },
      },
    });
  }, [issue, triage.busy, changeTriage]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (notForShortcuts(e) || leaving.current) return;
      const key = shortcutKey(e);
      // j/k step through the list, as in a mail client; no animation, as for any key
      const step = key === "j" ? next : key === "k" ? prev : undefined;
      if (step && queue) {
        leaving.current = true;
        navigate(issuePath(step), { state: { queue } });
        return;
      }
      // a backend without triage has no API for these
      if (!issue || !triageOn) return;
      if (key === "a" && issue.status === "new") quickTriage({ status: "open" });
      if (key === "e" && issue.status !== "resolved" && issue.status !== "closed") {
        quickTriage({ status: "resolved" });
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [issue, triageOn, quickTriage, next, prev, queue, navigate]);

  // Fetched fresh even when the cache painted it: it may have changed since.
  // Gated like the poll, so a change made here in the meantime isn't undone.
  useEffect(() => {
    let cancelled = false;
    const ticket = issueGate.next();
    api
      .getIssue(issueId)
      .then((loaded) => {
        if (!cancelled && issueGate.isCurrent(ticket)) setIssue(loaded);
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setError(e.message);
      });
    return () => {
      cancelled = true;
    };
  }, [issueId, issueGate]);

  // transcription runs in the background after ingest - poll while pending so
  // the transcript appears without a manual refresh
  useEffect(() => {
    const pending =
      issue?.audio?.transcriptStatus === "pending" ||
      issue?.video?.transcriptStatus === "pending" ||
      issue?.deliveries?.some((d) => d.status === "pending");
    if (!pending) return;
    let cancelled = false;
    const t = setTimeout(() => {
      const ticket = issueGate.next();
      api
        .getIssue(issueId)
        .then((next) => {
          // a triage still out would be undone by a read taken before it
          // landed; its answer re-arms this poll
          if (cancelled || triageInFlight.current || !issueGate.isCurrent(ticket)) return;
          setIssue(next);
        })
        .catch(() => {
          /* keep showing the stale issue; the next poll retries */
        });
    }, 3000);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [issue, issueId, issueGate]);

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

  if (error) {
    return (
      <div className="p-4 sm:p-6">
        {back}
        <p className="text-sm text-error">{error}</p>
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
  // one transcript panel beside the media: a report has voice OR a recording
  const transcript = issue.audio?.transcriptStatus
    ? { label: "Voice transcript", text: issue.audio.transcript, status: issue.audio.transcriptStatus }
    : issue.video?.transcriptStatus
      ? { label: "Recording transcript", text: issue.video.transcript, status: issue.video.transcriptStatus }
      : null;
  // A web report links its page. One from an app names its screen, and links
  // it only when the app gave a web address: a deep link opens nothing here.
  const pageHref = isAppReport(m) ? openableUrl(m) : m.url;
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
        <h2 className="line-clamp-2 text-lg tracking-tight text-emphasis wrap-anywhere">
          {issueTitle(issue)}
        </h2>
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
        {triageOn && (
          <TriageBar
            issue={issue}
            busy={triage.busy}
            error={triage.error}
            onChange={(patch) => void changeTriage(patch)}
            onQuick={quickTriage}
          />
        )}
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
            deliveries={issue.deliveries ?? []}
            onChange={(deliveries) => updateIssue((prev) => ({ ...prev, deliveries }))}
          />
        )}
      </header>

      <div className="mt-6 grid gap-8 p-4 pt-6 sm:p-6 lg:grid-cols-[minmax(0,1.75fr)_minmax(260px,1fr)]">
        <div className="min-w-0 space-y-6">
          {issue.session?.url && (
            <Figure label="Session replay" aside={issue.audio ? "with voice" : undefined}>
              <SessionReplay
                url={issue.session.url}
                audioUrl={issue.audio?.url}
                vw={m.viewport.width}
                vh={m.viewport.height}
                // local storage serves files behind the session cookie
                credentials="include"
              />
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
          {/* short notes already read in full as the header title */}
          {issue.text && issue.text.trim().length > 140 && (
            <Figure label="Note">
              {/* a pasted URL or stack trace has nowhere to break; break it anyway */}
              <p className="rounded-xl bg-elevated p-4 text-sm leading-relaxed text-default wrap-anywhere">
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
          {!(issue.kind === "feature" && has("features") && !issue.duplicateOf) && (
            <SimilarReports
              key={issue.id}
              issue={issue}
              canMerge={triageOn}
              busy={triage.busy}
              onMergeInto={(target) => void mergeInto(target)}
              onActivityChange={loadActivity}
            />
          )}
          <ReporterCard identity={m.identity} fields={m.fields} reviewLink={m.reviewLink} />

          {/* status is only set when transcription ran; "done" implies text */}
          {transcript && (
            <div className="mb-6">
              <div className="flex items-center justify-between px-1 pb-2">
                <Eyebrow>{transcript.label}</Eyebrow>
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

          <Activity issue={issue} events={events} />

          <Eyebrow className="block px-1 pb-1">Environment</Eyebrow>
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

          <IssueTrail metadata={m} />
        </aside>
      </div>

      {zoomUrl && <Lightbox src={zoomUrl} onClose={() => setZoomUrl(null)} />}
    </article>
  );
}
