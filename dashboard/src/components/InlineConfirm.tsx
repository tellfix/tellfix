import { useEffect, useRef, type ReactNode, type RefObject } from "react";

import { Button } from "./ui/button";

/** Inline confirmation strip for destructive actions inside compact surfaces.
 *  It takes the focus as it opens and gives it back as it goes, and Escape
 *  cancels it only from inside: a menu or field elsewhere keeps its own. */
export function InlineConfirm({
  message,
  confirmLabel,
  busyLabel,
  busy,
  blocked = false,
  error,
  onConfirm,
  onCancel,
  returnFocusRef,
}: {
  message: ReactNode;
  confirmLabel: string;
  busyLabel: string;
  /** The confirmed action is running. */
  busy: boolean;
  /** Something else is saving: confirming has to wait, cancelling does not. */
  blocked?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onCancel: () => void;
  /** Explicit trigger element to focus on close (e.g. for Safari where mouse clicks do not focus buttons). */
  returnFocusRef?: RefObject<HTMLElement | null>;
}) {
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const returnTarget = returnFocusRef?.current ?? previous;
    cancelRef.current?.focus();
    return () => {
      // Only a focus that went with the strip: by now someone may be typing elsewhere.
      if (document.activeElement === document.body && returnTarget?.isConnected) returnTarget.focus();
    };
  }, [returnFocusRef]);

  return (
    <div
      // Safari focuses no clicked button, but the nearest thing that takes focus:
      // this, so Escape still cancels.
      tabIndex={-1}
      className="space-y-3 rounded-lg bg-error px-3.5 py-3 focus-ring-none"
      role="alert"
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopPropagation();
        if (!busy) onCancel();
      }}
    >
      <p className="text-sm wrap-anywhere text-error">{message}</p>
      {error && <p className="text-xs wrap-anywhere text-error">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {/* Not `disabled`, which would drop the focus while it runs and leave it lost if it fails. */}
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-disabled={busy || blocked}
          className="border-error font-bold text-error hover:bg-error-hover hover:text-error active:bg-error-hover"
          onClick={() => {
            if (!busy && !blocked) onConfirm();
          }}
        >
          {busy ? busyLabel : confirmLabel}
        </Button>
        <Button
          ref={cancelRef}
          type="button"
          variant="ghost"
          size="sm"
          aria-disabled={busy}
          onClick={() => {
            if (!busy) onCancel();
          }}
        >
          Cancel
        </Button>
      </div>
    </div>
  );
}
