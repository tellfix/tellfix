import { useEffect, useId, useRef } from "react";
import { useWidgetMessages } from "../lib/i18n/context.ts";
import { useDismissLayer } from "../lib/use-dismiss-layer.ts";

interface DiscardStripProps {
  /** Short question shown on the left of the strip. */
  message: string;
  /** Safe action that keeps the current draft and dismisses the strip. */
  keepLabel?: string;
  /** Destructive action that discards the draft. */
  discardLabel?: string;
  onKeep: () => void;
  onDiscard: () => void;
  /** Priority in the shared Escape dismiss stack. Higher than the enclosing panel. */
  dismissPriority?: number;
  /** Extra classes on the outer strip container. */
  className?: string;
}

/**
 * Inline confirmation strip rendered inside an active panel or above a toolbar
 * when closing would lose unsent user work. Focuses the safe action on mount so
 * Enter or Space never discards by accident, and layers Escape so a second
 * press cancels the prompt and returns to editing.
 */
export function DiscardStrip({
  message,
  keepLabel,
  discardLabel,
  onKeep,
  onDiscard,
  dismissPriority = 30,
  className = "mb-3",
}: DiscardStripProps) {
  const m = useWidgetMessages();
  const resolvedKeepLabel = keepLabel ?? m.keepEditing;
  const resolvedDiscardLabel = discardLabel ?? m.discard;
  const titleId = useId();
  const keepRef = useRef<HTMLButtonElement>(null);

  useDismissLayer(true, onKeep, dismissPriority);

  useEffect(() => {
    keepRef.current?.focus();
  }, []);

  return (
    <div
      role="alertdialog"
      aria-labelledby={titleId}
      onPointerDown={(e) => e.stopPropagation()}
      className={`${className} flex flex-wrap items-center justify-between gap-2 rounded-xl bg-error px-3 py-2`}
    >
      <span id={titleId} className="text-xs text-emphasis">
        {message}
      </span>
      <div className="flex shrink-0 items-center gap-1.5">
        <button
          ref={keepRef}
          type="button"
          autoFocus
          data-autofocus=""
          onClick={onKeep}
          className="inline-flex min-h-[24px] min-w-[24px] pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center justify-center rounded-lg border border-interactive bg-background px-2.5 py-1 text-xs font-bold text-emphasis focus-ring hover:bg-interactive-hover active:bg-interactive-hover"
        >
          {resolvedKeepLabel}
        </button>
        <button
          type="button"
          onClick={onDiscard}
          className="inline-flex min-h-[24px] min-w-[24px] pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center justify-center rounded-lg px-2.5 py-1 text-xs font-bold text-error focus-ring hover:bg-error-hover active:bg-error-hover"
        >
          {resolvedDiscardLabel}
        </button>
      </div>
    </div>
  );
}
