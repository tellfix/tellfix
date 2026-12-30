import { useLayoutEffect, useRef, useState } from "react";
import { Download, Trash2 } from "lucide-react";
import type { IssueTriagePatch, ProjectTag, TeamMember } from "@tellfix/shared";

import { cn } from "../lib/utils";
import { AssigneeMenu, BulkTagMenu, PriorityMenu, StatusMenu } from "./TriageControls";
import { StatusBanner } from "./ui/status-banner";

/**
 * Shown while rows are ticked: one change for all of them.
 *
 * It floats over the bottom of the content column rather than sitting above
 * the list, so ticking a row never pushes the rows down under the pointer. It
 * stays mounted and is there or not at once, with no motion; closed, it is
 * hidden and inert, so nothing in it can be reached, and focus that was in it
 * goes back to the list. On narrow viewports it wraps cleanly onto two rows;
 * on wider screens it stays a single line.
 */
export function BulkBar({
  count,
  total,
  busy,
  error,
  members,
  tags,
  onApply,
  onPickDuplicate,
  onExport,
  exporting = false,
  exportDisabled = false,
  onDelete,
  onSelectAll,
  onClear,
  returnFocus,
}: {
  /** Ticked rows in view. Zero closes the bar. */
  count: number;
  /** Visible rows in the current view, for Select all / Deselect all. */
  total?: number;
  busy: boolean;
  error: string | null;
  members?: readonly TeamMember[];
  tags?: readonly ProjectTag[];
  onApply: (patch: IssueTriagePatch) => void;
  /** Opens the canonical target picker when closing selected reports as Duplicate. */
  onPickDuplicate?: () => void;
  /** Export only the selected reports as CSV. */
  onExport?: () => void;
  exporting?: boolean;
  /** Disable export clicks without changing the button label (e.g. while another export runs). */
  exportDisabled?: boolean;
  /** Permanent bulk deletion for team admins and owners. */
  onDelete?: () => void;
  onSelectAll?: () => void;
  onClear: () => void;
  /** Where focus goes if it was on the bar when the bar closed. */
  returnFocus: () => HTMLElement | null | undefined;
}) {
  const open = count > 0;
  // Hidden, it still says what it said, not "0 selected".
  const [shown, setShown] = useState(count);
  if (open && count !== shown) setShown(count);
  const allSelected = total !== undefined && total > 0 && count >= total;

  // Inert drops focus to <body>; a keyboard user who pressed Clear carries on
  // from the list instead of from the top of the page.
  const bar = useRef<HTMLDivElement>(null);
  const focusWasIn = useRef(false);
  useLayoutEffect(() => {
    if (open) return;
    if (focusWasIn.current || bar.current?.contains(document.activeElement)) returnFocus()?.focus();
    focusWasIn.current = false;
  }, [open, returnFocus]);

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[calc(1rem+env(safe-area-inset-bottom))] z-20 flex justify-center px-4 sm:bottom-[calc(1.5rem+env(safe-area-inset-bottom))] lg:left-60">
      <div
        ref={bar}
        // Going inert can blur it before the effect looks, so note focus on the
        // way in, and forget it only when focus moves on to something else.
        onFocus={() => (focusWasIn.current = true)}
        onBlur={(e) => {
          if (e.relatedTarget && !bar.current?.contains(e.relatedTarget)) focusWasIn.current = false;
        }}
        role="toolbar"
        aria-label="Change the selected reports"
        data-state={open ? "open" : "closed"}
        inert={!open}
        className={cn(
          "flex w-full max-w-full flex-wrap items-center gap-2 rounded-xl bg-elevated px-3 py-2 shadow-3xl sm:w-auto sm:flex-nowrap",
          // there or not, with nothing in between
          open ? "pointer-events-auto" : "invisible",
        )}
      >
        <span className="order-1 shrink-0 whitespace-nowrap text-xs text-emphasis">
          <span className="tabular-nums">{shown}</span> selected
        </span>
        {onSelectAll && total !== undefined && total > 0 && (
          <button
            type="button"
            onClick={allSelected ? onClear : onSelectAll}
            disabled={busy}
            className="order-1 shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-xs text-muted focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-emphasis disabled:cursor-not-allowed disabled:text-muted disabled:opacity-60"
          >
            {allSelected ? "Deselect all" : "Select all"}
          </button>
        )}
        <div className="order-3 flex w-full flex-wrap items-center gap-2 sm:order-2 sm:w-auto sm:flex-nowrap">
          <StatusMenu
            label="Set status"
            onChange={onApply}
            onPickDuplicate={onPickDuplicate}
            disabled={busy || !open}
            shortcut="s"
          />
          <PriorityMenu label="Set priority" onChange={onApply} disabled={busy || !open} shortcut="p" />
          {members && members.length > 0 && (
            <AssigneeMenu label="Assign" members={members} onChange={onApply} disabled={busy || !open} shortcut="u" />
          )}
          {tags && tags.length > 0 && (
            <BulkTagMenu label="Tags" tags={tags} onChange={onApply} disabled={busy || !open} />
          )}
          {onExport && (
            <button
              type="button"
              onClick={exporting || exportDisabled ? undefined : onExport}
              disabled={busy || !open}
              // not `disabled`, which would drop the focus of whoever pressed it
              aria-disabled={exporting || exportDisabled}
              className="flex h-7 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-xs text-emphasis focus-ring enabled:hover:bg-interactive-hover disabled:cursor-not-allowed disabled:text-muted aria-disabled:cursor-not-allowed aria-disabled:text-muted aria-disabled:hover:bg-transparent"
            >
              <Download aria-hidden className="size-3.5 shrink-0" />
              {exporting ? (
                "Exporting…"
              ) : (
                <span>
                  Export <span className="tabular-nums">{shown}</span> selected
                </span>
              )}
            </button>
          )}
          {onDelete && (
            <button
              type="button"
              onClick={onDelete}
              disabled={busy || !open}
              className="flex h-7 items-center gap-1.5 rounded-md border border-error bg-error px-2 text-xs text-error focus-ring enabled:hover:bg-error-hover disabled:cursor-not-allowed disabled:border-default disabled:bg-elevated disabled:text-muted"
            >
              <Trash2 aria-hidden className="size-3.5 shrink-0" />
              Delete
            </button>
          )}
        </div>
        {error && (
          <StatusBanner
            as="span"
            title={error}
            className="order-4 min-w-0 basis-full text-xs wrap-anywhere sm:order-3 sm:basis-auto sm:truncate"
          >
            {error}
          </StatusBanner>
        )}
        <button
          type="button"
          onClick={onClear}
          disabled={busy}
          className="order-2 ml-auto shrink-0 whitespace-nowrap rounded-md px-2 py-1 text-xs text-muted focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-emphasis disabled:cursor-not-allowed disabled:text-muted disabled:opacity-60 sm:order-4"
        >
          Clear
        </button>
      </div>
    </div>
  );
}
