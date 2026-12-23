import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Search } from "lucide-react";
import type { IssueListItem, IssueStatus, SimilarIssue } from "@tellfix/shared";

import { api, isAuthRedirect } from "../lib/api";
import { issueTitle } from "../lib/issue";
import { reasonsLabel } from "../lib/similar";
import { statusLabel } from "../lib/triage";
import { cn } from "../lib/utils";
import { StatusDot } from "./TriageControls";
import { Button } from "./ui/button";
import { StatusBanner } from "./ui/status-banner";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

const OPEN_STATUSES: readonly IssueStatus[] = ["new", "open", "in_progress"];
const SEARCH_DEBOUNCE_MS = 150;
const SEARCH_LIMIT = 20;

export interface MergeReportDialogProps {
  open: boolean;
  projectId: string;
  /** Source report IDs being merged; excluded from selectable targets. */
  excludeIds: readonly string[];
  /** Heuristic similar candidates shown first when the search query is empty. */
  similarIssues?: readonly SimilarIssue[];
  /** Number of source reports being merged (defaults to excludeIds.length || 1). */
  sourceCount?: number;
  busy: boolean;
  /** Inline server error shown when a merge or unlinked close fails. */
  error?: string | null;
  onCancel: () => void;
  onMerge: (target: IssueListItem) => void;
  onCloseWithoutLinking?: () => void;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

interface CandidateRow {
  issue: IssueListItem;
  reasons?: readonly SimilarIssue["reasons"][number][];
}

function CandidateRowItem({
  row,
  active,
  busy,
  onSelect,
}: {
  row: CandidateRow;
  active: boolean;
  busy: boolean;
  onSelect: (id: string) => void;
}) {
  const item = row.issue;
  const title = issueTitle(item);
  return (
    <li>
      <button
        type="button"
        disabled={busy}
        aria-pressed={active}
        onClick={() => onSelect(item.id)}
        className={cn(
          "flex w-full flex-col gap-1 rounded-lg px-3 py-2.5 text-left focus-ring focus-ring-inset hover:bg-interactive-hover disabled:pointer-events-none disabled:opacity-50",
          active && "bg-interactive-hover",
        )}
      >
        <span className="block w-full truncate text-sm text-emphasis" title={title}>
          {title}
        </span>
        <span className="flex flex-wrap items-center gap-3 text-xs text-muted">
          <span className="inline-flex items-center gap-1.5">
            <StatusDot status={item.status} />
            {statusLabel(item.status)}
          </span>
          {item.mergedCount !== undefined && item.mergedCount > 0 && (
            <span className="tabular-nums">{item.mergedCount} merged</span>
          )}
          {row.reasons && row.reasons.length > 0 && <span>{reasonsLabel(row.reasons)}</span>}
        </span>
      </button>
    </li>
  );
}

function MergeReportDialogContent({
  projectId,
  excludeIds,
  similarIssues,
  sourceCount,
  busy,
  error,
  onCancel,
  onMerge,
  onCloseWithoutLinking,
}: Omit<MergeReportDialogProps, "open">) {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const onCancelRef = useRef(onCancel);
  const busyRef = useRef(busy);

  const [query, setQuery] = useState("");
  const [results, setResults] = useState<IssueListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  const count = sourceCount ?? Math.max(1, excludeIds.length);
  const excludeSet = useMemo(() => new Set(excludeIds), [excludeIds]);

  useEffect(() => {
    onCancelRef.current = onCancel;
    busyRef.current = busy;
  }, [onCancel, busy]);

  // Accessible focus management, focus trap, Escape handling, and scroll lock
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    searchRef.current?.focus();
    // Radix DropdownMenu may attempt to return focus to its trigger on close;
    // re-assert focus inside the dialog on the next frame if it escaped.
    const raf = window.requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      if (dialog && !dialog.contains(document.activeElement)) {
        searchRef.current?.focus();
      }
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (busyRef.current) return;
        onCancelRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE));
      if (focusables.length === 0) {
        e.preventDefault();
        dialog.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) return;
      const active = document.activeElement;
      if (e.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last || !dialog.contains(active)) {
        e.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKey, true);
    document.body.style.overflow = "hidden";
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = "";
      if (previous && previous.isConnected && !previous.closest("[inert]")) previous.focus();
    };
  }, []);

  // Query GET /api/projects/:id/issues with q and view=summary
  useEffect(() => {
    if (!projectId) return;
    const controller = new AbortController();
    const trimmed = query.trim();

    const run = () => {
      setLoading(true);
      setSearchError(null);
      void api
        .listIssuesPage(projectId, {
          q: trimmed || undefined,
          status: trimmed ? undefined : OPEN_STATUSES,
          view: "summary",
          limit: SEARCH_LIMIT,
          signal: controller.signal,
        })
        .then(
          (page) => {
            if (controller.signal.aborted) return;
            setResults(page.issues);
            setLoading(false);
          },
          (err: unknown) => {
            if (controller.signal.aborted || isAbortError(err) || isAuthRedirect(err)) return;
            setSearchError(err instanceof Error ? err.message : String(err));
            setLoading(false);
          },
        );
    };

    if (!trimmed) {
      run();
      return () => controller.abort();
    }

    const timer = window.setTimeout(run, SEARCH_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [projectId, query, retryTick]);

  const trimmedQuery = query.trim();

  const similarRows = useMemo<CandidateRow[]>(() => {
    if (trimmedQuery || !similarIssues?.length) return [];
    return similarIssues
      .filter((item) => !excludeSet.has(item.issue.id))
      .map((item) => ({ issue: item.issue, reasons: item.reasons }));
  }, [trimmedQuery, similarIssues, excludeSet]);

  const similarIdSet = useMemo(() => new Set(similarRows.map((row) => row.issue.id)), [similarRows]);

  const projectRows = useMemo<CandidateRow[]>(
    () =>
      results.filter((item) => !excludeSet.has(item.id) && !similarIdSet.has(item.id)).map((item) => ({ issue: item })),
    [results, excludeSet, similarIdSet],
  );

  const allRows = useMemo(() => [...similarRows, ...projectRows], [similarRows, projectRows]);

  const selectedTarget = useMemo(
    () => (selectedId ? (allRows.find((row) => row.issue.id === selectedId)?.issue ?? null) : null),
    [allRows, selectedId],
  );

  const retrySearch = useCallback(() => {
    setRetryTick((n) => n + 1);
  }, []);

  return (
    <div
      data-merge-dialog="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 p-4"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descId}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        className="flex w-full max-w-lg flex-col gap-4 rounded-xl bg-elevated p-5 shadow-3xl"
      >
        <div>
          <h2 id={titleId} className="text-lg font-bold text-emphasis">
            Merge into report
          </h2>
          <p id={descId} className="mt-1 text-sm text-muted">
            {count === 1
              ? "Close this report as a duplicate and link it to a canonical report."
              : `Close ${count} reports as duplicates and link them to a canonical report.`}
          </p>
        </div>

        <label className="flex items-center gap-2 rounded-lg border border-interactive bg-background px-3 py-2 text-muted focus-ring-within">
          <Search className="size-4 shrink-0" aria-hidden />
          <input
            ref={searchRef}
            type="search"
            value={query}
            disabled={busy}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && selectedTarget && !busy) {
                e.preventDefault();
                onMerge(selectedTarget);
              }
            }}
            placeholder="Search reports…"
            aria-label="Search reports"
            className="w-full min-w-0 bg-transparent text-sm text-emphasis focus-ring-none placeholder:text-muted"
          />
        </label>

        <div className="max-h-64 overflow-y-auto">
          {similarRows.length > 0 && (
            <div>
              {projectRows.length > 0 && <p className="px-3 pb-1 text-xs text-muted">Similar reports</p>}
              <ul className="space-y-1">
                {similarRows.map((row) => (
                  <CandidateRowItem
                    key={row.issue.id}
                    row={row}
                    active={selectedTarget?.id === row.issue.id}
                    busy={busy}
                    onSelect={setSelectedId}
                  />
                ))}
              </ul>
            </div>
          )}

          {projectRows.length > 0 && (
            <div className={similarRows.length > 0 ? "mt-3" : undefined}>
              {similarRows.length > 0 && <p className="px-3 pb-1 text-xs text-muted">Recent open reports</p>}
              <ul className="space-y-1">
                {projectRows.map((row) => (
                  <CandidateRowItem
                    key={row.issue.id}
                    row={row}
                    active={selectedTarget?.id === row.issue.id}
                    busy={busy}
                    onSelect={setSelectedId}
                  />
                ))}
              </ul>
            </div>
          )}

          {loading && allRows.length === 0 && (
            <p className="px-3 py-4 text-xs text-muted" role="status">
              Searching reports…
            </p>
          )}

          {!loading && searchError && allRows.length === 0 && (
            <div className="flex items-center justify-between gap-3 px-1 py-2 text-xs">
              <StatusBanner as="span">{searchError}</StatusBanner>
              <Button type="button" size="sm" variant="ghost" onClick={retrySearch}>
                Retry
              </Button>
            </div>
          )}

          {!loading && !searchError && allRows.length === 0 && (
            <p className="px-3 py-4 text-xs text-muted">
              {trimmedQuery ? `No reports match "${trimmedQuery}".` : "No other open reports in this project."}
            </p>
          )}
        </div>

        {searchError && allRows.length > 0 && (
          <div className="flex items-center justify-between gap-3 text-xs">
            <StatusBanner as="span">{searchError}</StatusBanner>
            <Button type="button" size="sm" variant="ghost" onClick={retrySearch}>
              Retry
            </Button>
          </div>
        )}

        {error && <StatusBanner className="text-xs">{error}</StatusBanner>}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          {onCloseWithoutLinking && (
            <button
              type="button"
              disabled={busy}
              onClick={onCloseWithoutLinking}
              className="rounded-md px-2 py-1 text-xs text-muted focus-ring hover:bg-interactive-hover hover:text-emphasis disabled:pointer-events-none disabled:opacity-50"
            >
              Close without linking
            </button>
          )}
          <div className="ml-auto flex items-center gap-2">
            <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              variant="default"
              disabled={busy || !selectedTarget}
              onClick={() => {
                if (selectedTarget) onMerge(selectedTarget);
              }}
            >
              {busy ? "Merging…" : count > 1 ? `Merge ${count} reports` : "Merge report"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Searchable modal picker for selecting a canonical target report when closing
 * one or more reports as duplicates. Follows ConfirmDialog accessibility rules:
 * `role="dialog"` + `aria-modal="true"`, focuses the search box on open, traps
 * Tab focus, blocks Escape/backdrop while busy, and restores focus on close.
 */
export function MergeReportDialog({ open, ...props }: MergeReportDialogProps) {
  if (!open) return null;
  return <MergeReportDialogContent key={props.projectId} {...props} />;
}
