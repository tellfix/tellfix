import { useContext, useLayoutEffect, useRef, type RefObject } from "react";
import { deepActiveElement } from "./modal-focus.ts";
import { FormHiddenContext } from "./use-dismiss-layer.ts";

interface CaptureRetryFocusOptions {
  capturePending?: boolean;
  captureFailed?: boolean;
  screenshotUrl?: string;
  onRetryCapture?: () => void;
  fallbackRef: RefObject<HTMLElement | null>;
}

function isFocusDropped(active: HTMLElement | null, pending: HTMLElement | null): boolean {
  return !active || active === document.body || active === document.documentElement || active === pending;
}

/**
 * Keeps keyboard focus anchored in the screenshot slot when the user retries a
 * failed capture:
 * - While `capturePending` is true, holds focus on `pendingRef` (`tabIndex={-1}`)
 *   so focus never drops to `document.body` (which would send the next Tab to Close).
 * - When capture settles without the user having moved focus elsewhere, moves
 *   focus to `Retry capture` on repeated failure or `Edit markup` (or `fallbackRef`)
 *   on success.
 * - If retry hides the form (e.g. reopening MarkupOverlay for a blurred shot),
 *   yields focus to that overlay.
 */
export function useCaptureRetryFocus({
  capturePending,
  captureFailed,
  screenshotUrl,
  onRetryCapture,
  fallbackRef,
}: CaptureRetryFocusOptions) {
  const pendingRef = useRef<HTMLDivElement>(null);
  const lastPendingElRef = useRef<HTMLDivElement | null>(null);
  const retryButtonRef = useRef<HTMLButtonElement>(null);
  const editMarkupRef = useRef<HTMLButtonElement>(null);
  const retryingRef = useRef(false);
  const hidden = useContext(FormHiddenContext);

  const handleRetryCapture = onRetryCapture
    ? () => {
        retryingRef.current = true;
        onRetryCapture();
      }
    : undefined;

  useLayoutEffect(() => {
    if (!retryingRef.current) return;
    if (hidden) {
      retryingRef.current = false;
      lastPendingElRef.current = null;
      return;
    }
    const active = deepActiveElement();
    if (capturePending) {
      lastPendingElRef.current = pendingRef.current;
      if (isFocusDropped(active, pendingRef.current)) {
        pendingRef.current?.focus();
      }
      return;
    }
    const lastPending = lastPendingElRef.current;
    retryingRef.current = false;
    lastPendingElRef.current = null;
    if (!isFocusDropped(active, pendingRef.current) && active !== lastPending) return;
    if (captureFailed) {
      retryButtonRef.current?.focus();
    } else if (screenshotUrl) {
      (editMarkupRef.current ?? fallbackRef.current)?.focus();
    }
  }, [capturePending, captureFailed, screenshotUrl, hidden, fallbackRef]);

  return {
    pendingRef,
    retryButtonRef,
    editMarkupRef,
    handleRetryCapture,
  };
}
