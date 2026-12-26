import { useEffect, useId, useRef, type ReactNode } from "react";
import { AlertCircle, Trash2 } from "lucide-react";

import type { ConfirmTone } from "./confirm-context";
import { Button } from "./ui/button";
import { StatusBanner } from "./ui/status-banner";

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  busyLabel?: string;
  cancelLabel?: string;
  tone?: ConfirmTone;
  icon?: ReactNode;
  busy: boolean;
  error?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Accessible confirmation modal for destructive and security-sensitive actions.
 * Blocks background shortcuts via `role="dialog"` + `aria-modal="true"`,
 * defaults focus to Cancel, traps Tab focus, blocks Escape while busy, and
 * restores focus to the trigger element on close.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = "Confirm",
  busyLabel = "Working…",
  cancelLabel = "Cancel",
  tone = "destructive",
  icon,
  busy,
  error,
  onCancel,
  onConfirm,
}: ConfirmDialogProps) {
  const titleId = useId();
  const descId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const onCancelRef = useRef(onCancel);
  const busyRef = useRef(busy);

  useEffect(() => {
    onCancelRef.current = onCancel;
    busyRef.current = busy;
  }, [onCancel, busy]);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    cancelRef.current?.focus();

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
      window.removeEventListener("keydown", onKey, true);
      document.body.style.overflow = "";
      if (previous && previous.isConnected) previous.focus();
    };
  }, [open]);

  if (!open) return null;

  const isDestructive = tone === "destructive";
  const resolvedIcon =
    icon === undefined ? isDestructive ? <Trash2 className="size-4" /> : <AlertCircle className="size-4" /> : icon;

  return (
    <div
      data-confirm-dialog="true"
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
        className="w-full max-w-md rounded-xl bg-elevated p-5 shadow-3xl"
      >
        <div className="flex items-start gap-3">
          {resolvedIcon !== null && (
            <span
              aria-hidden
              className={
                isDestructive
                  ? "grid size-8 shrink-0 place-items-center rounded-lg bg-error text-error"
                  : "grid size-8 shrink-0 place-items-center rounded-lg bg-interactive-hover text-emphasis"
              }
            >
              {resolvedIcon}
            </span>
          )}
          <div className="min-w-0 space-y-1.5">
            <h2 id={titleId} className="text-sm font-bold wrap-anywhere text-emphasis">
              {title}
            </h2>
            <p id={descId} className="text-xs leading-relaxed wrap-anywhere text-default">
              {description}
            </p>
            {error && <StatusBanner className="pt-1 text-xs">{error}</StatusBanner>}
          </div>
        </div>
        <div className="mt-5 flex items-center justify-end gap-2">
          <Button ref={cancelRef} type="button" size="sm" variant="secondary" disabled={busy} onClick={onCancel}>
            {cancelLabel}
          </Button>
          {isDestructive ? (
            <button
              type="button"
              disabled={busy}
              onClick={onConfirm}
              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-md border border-error bg-error px-3 text-sm text-error focus-ring enabled:hover:bg-error-hover disabled:pointer-events-none disabled:border-default disabled:bg-elevated disabled:text-muted"
            >
              {busy ? busyLabel : confirmLabel}
            </button>
          ) : (
            <Button type="button" size="sm" variant="default" disabled={busy} onClick={onConfirm}>
              {busy ? busyLabel : confirmLabel}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
