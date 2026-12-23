import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { Copy } from "lucide-react";
import { toast } from "sonner";
import type { Issue, IssueListItem, IssueTriagePatch, SimilarIssue } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { issueTitle } from "../lib/issue";
import { forgetIssueLists } from "../lib/boot-cache";
import { forgetIssue } from "../lib/issue-cache";
import { reasonsLabel } from "../lib/similar";
import { undoPatch } from "../lib/triage";
import { Eyebrow } from "./Eyebrow";
import { MergeReportDialog } from "./MergeReportDialog";
import { Button } from "./ui/button";
import { StatusBanner } from "./ui/status-banner";

const path = (issue: Pick<Issue, "id" | "projectId">) => `/projects/${issue.projectId}/issues/${issue.id}`;

/** Drops what is cached of two reports a merge (or its undo) changed, and of
 *  the lists they are on, so the next screen to show them reads them again. */
function forgetMerge(id: string, targetId: string): void {
  forgetIssue(id);
  forgetIssue(targetId);
  forgetIssueLists();
}

/**
 * Open reports that look like the same problem (a suggestion, never acted on
 * by itself) and reports already merged into this one. Lives in the right
 * sidebar so loading never shifts the media pane. With `suggest` off only the
 * merged ones show.
 */
export function SimilarReports({
  issue,
  suggest = true,
  canMerge,
  busy,
  onMergeInto,
  onOpenMergePicker,
  onSimilarChange,
  onActivityChange,
}: {
  issue: Issue;
  /** Look for open reports like this one; off, only the merged ones show. */
  suggest?: boolean;
  canMerge: boolean;
  busy: boolean;
  /** Merge this report into `target`: the pane's own triage change. */
  onMergeInto: (target: IssueListItem) => void;
  /** Opens the shared target report picker modal when provided by the parent pane. */
  onOpenMergePicker?: () => void;
  /** Reports loaded heuristic similar candidates to the parent pane. */
  onSimilarChange?: (items: SimilarIssue[]) => void;
  /** Refresh the parent report's activity log after a child merge or unmerge. */
  onActivityChange?: () => void;
}) {
  const [similar, setSimilar] = useState<SimilarIssue[]>([]);
  const [merged, setMerged] = useState<Issue[]>([]);
  const [merging, setMerging] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);
  const [localPickerOpen, setLocalPickerOpen] = useState(false);
  const onSimilarChangeRef = useRef(onSimilarChange);
  useEffect(() => {
    onSimilarChangeRef.current = onSimilarChange;
  }, [onSimilarChange]);
  useEffect(() => {
    onSimilarChangeRef.current?.(similar);
  }, [similar]);
  const { id, projectId } = issue;

  const reload = useCallback(() => {
    setLoadError(null);
    setReloadTick((n) => n + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const similarRead = suggest ? api.getSimilarIssues(id) : Promise.resolve([]);
    void Promise.allSettled([similarRead, api.listMergedIssues(projectId, id)]).then(([similarRes, mergedRes]) => {
      if (cancelled) return;
      let err: string | null = null;
      if (similarRes.status === "fulfilled") {
        setSimilar(similarRes.value);
        onSimilarChangeRef.current?.(similarRes.value);
      } else if (!isAuthRedirect(similarRes.reason)) {
        err = (similarRes.reason as Error)?.message || "Couldn't load similar reports.";
      }
      if (mergedRes.status === "fulfilled") {
        setMerged(mergedRes.value);
      } else if (!isAuthRedirect(mergedRes.reason)) {
        err ??= (mergedRes.reason as Error)?.message || "Couldn't load merged reports.";
      }
      setLoadError(err);
    });
    return () => {
      cancelled = true;
    };
  }, [id, projectId, suggest, reloadTick]);

  async function mergeHere(item: SimilarIssue) {
    const other = item.issue;
    const patch: IssueTriagePatch = { duplicateOf: id };
    const before = {
      status: other.status,
      priority: other.priority,
      closeReason: other.closeReason,
      duplicateOf: other.duplicateOf,
    };
    const title = issueTitle(other);
    setMerging(true);
    setActionError(null);
    try {
      const saved = await api.triageIssue(other.id, patch);
      forgetMerge(other.id, id);
      setSimilar((list) => list.filter((s) => s.issue.id !== other.id));
      // the server merges into the end of a chain: list it here only if it is here
      if (saved.duplicateOf === id) setMerged((list) => [saved, ...list.filter((m) => m.id !== saved.id)]);
      onActivityChange?.();
      toast(saved.duplicateOf === id ? "Merged into this report" : "Merged", {
        description: title,
        action: {
          label: "Undo",
          onClick: () => {
            void api.triageIssue(other.id, undoPatch(before, patch)).then(
              () => {
                forgetMerge(other.id, id);
                setMerged((list) => list.filter((m) => m.id !== other.id));
                setSimilar((list) => (list.some((s) => s.issue.id === other.id) ? list : [item, ...list]));
                onActivityChange?.();
              },
              (e: unknown) => {
                if (!isAuthRedirect(e)) toast.error("Couldn't undo", { description: (e as Error).message });
              },
            );
          },
        },
      });
    } catch (e) {
      if (!isAuthRedirect(e)) setActionError((e as Error).message);
    } finally {
      setMerging(false);
    }
  }

  async function unmergeChild(other: Issue) {
    const patch: IssueTriagePatch = { status: "open" };
    const before = {
      status: other.status,
      priority: other.priority,
      closeReason: other.closeReason,
      duplicateOf: other.duplicateOf,
    };
    const title = issueTitle(other);
    setMerging(true);
    setActionError(null);
    try {
      await api.triageIssue(other.id, patch);
      forgetMerge(other.id, id);
      setMerged((list) => list.filter((m) => m.id !== other.id));
      if (suggest) {
        void api
          .getSimilarIssues(id)
          .then(setSimilar)
          .catch(() => undefined);
      }
      onActivityChange?.();
      toast("Unmerged report", {
        description: title,
        action: {
          label: "Undo",
          onClick: () => {
            void api.triageIssue(other.id, undoPatch(before, patch)).then(
              (saved) => {
                forgetMerge(other.id, id);
                setSimilar((list) => list.filter((s) => s.issue.id !== other.id));
                setMerged((list) => [saved, ...list.filter((m) => m.id !== saved.id)]);
                onActivityChange?.();
              },
              (e: unknown) => {
                if (!isAuthRedirect(e)) toast.error("Couldn't undo", { description: (e as Error).message });
              },
            );
          },
        },
      });
    } catch (e) {
      if (!isAuthRedirect(e)) setActionError((e as Error).message);
    } finally {
      setMerging(false);
    }
  }

  const canPickDuplicate = suggest && canMerge && !issue.duplicateOf;
  if (similar.length === 0 && merged.length === 0 && !loadError && !canPickDuplicate) return null;
  const disabled = busy || merging;
  const hasContentAbove = similar.length > 0 || merged.length > 0 || Boolean(loadError);
  return (
    <section className="mb-6 rounded-xl bg-elevated p-4" aria-label="Similar reports">
      {!hasContentAbove && canPickDuplicate && (
        <div>
          <Eyebrow className="block pb-2">Duplicates</Eyebrow>
          <p className="mb-3 text-xs text-muted">
            Link this report to an existing canonical report to consolidate triage.
          </p>
        </div>
      )}
      {similar.length > 0 && (
        <div>
          <Eyebrow className="flex items-center gap-1.5 pb-3">
            <Copy className="h-3 w-3" aria-hidden />
            {similar.length} similar {similar.length === 1 ? "report" : "reports"}
          </Eyebrow>
          <ul className="space-y-4">
            {similar.map((item) => {
              const { issue: other, score, reasons } = item;
              return (
                <li key={other.id}>
                  <Link
                    to={path(other)}
                    title={issueTitle(other)}
                    className="block truncate text-sm text-emphasis hover:underline"
                  >
                    {issueTitle(other)}
                  </Link>
                  <p className="mt-0.5 text-xs text-muted" title={`${Math.round(score * 100)}% alike`}>
                    {reasonsLabel(reasons)}
                  </p>
                  {/* a merged report collects no duplicates of its own: the server would
                      put them on the report it was merged into */}
                  {canMerge && !issue.duplicateOf && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Button size="sm" variant="secondary" disabled={disabled} onClick={() => void mergeHere(item)}>
                        Merge here
                      </Button>
                      <Button size="sm" variant="outline" disabled={disabled} onClick={() => onMergeInto(other)}>
                        Merge into it
                      </Button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {merged.length > 0 && (
        <div className={similar.length > 0 ? "mt-5" : undefined}>
          <Eyebrow className="block pb-2">Merged here · {merged.length}</Eyebrow>
          <ul className="space-y-2">
            {merged.map((other) => (
              <li key={other.id} className="flex items-center justify-between gap-2 text-xs">
                <Link
                  to={path(other)}
                  title={issueTitle(other)}
                  className="min-w-0 flex-1 truncate text-default hover:text-emphasis hover:underline"
                >
                  {issueTitle(other)}
                </Link>
                {canMerge && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => void unmergeChild(other)}
                    className="shrink-0 rounded-sm text-xs text-muted focus-ring hover:text-emphasis disabled:opacity-50"
                  >
                    Unmerge
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {loadError && (
        <div
          className={
            similar.length > 0 || merged.length > 0
              ? "mt-4 flex items-center justify-between gap-3 text-xs"
              : "flex items-center justify-between gap-3 text-xs"
          }
        >
          <StatusBanner as="span">{loadError}</StatusBanner>
          <Button size="sm" variant="ghost" onClick={reload}>
            Retry
          </Button>
        </div>
      )}

      {actionError && <StatusBanner className="pt-2 text-xs">{actionError}</StatusBanner>}

      {canPickDuplicate && (
        <div className={hasContentAbove ? "mt-4" : undefined}>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={disabled}
            onClick={() => {
              if (onOpenMergePicker) onOpenMergePicker();
              else setLocalPickerOpen(true);
            }}
            className="w-full"
          >
            Merge into another report
          </Button>
        </div>
      )}

      {!onOpenMergePicker && (
        <MergeReportDialog
          open={localPickerOpen}
          projectId={projectId}
          excludeIds={[id]}
          similarIssues={similar}
          busy={disabled}
          onCancel={() => setLocalPickerOpen(false)}
          onMerge={(target) => {
            setLocalPickerOpen(false);
            onMergeInto(target);
          }}
        />
      )}
    </section>
  );
}
