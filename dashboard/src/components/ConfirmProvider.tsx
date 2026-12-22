import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { isAuthRedirect } from "../lib/api";
import { ConfirmContext, type ConfirmFn, type ConfirmOptions } from "./confirm-context";
import { ConfirmDialog } from "./ConfirmDialog";

interface PendingConfirmation {
  options: ConfirmOptions;
  resolve: (confirmed: boolean) => void;
}

/**
 * Mounts a single shared `ConfirmDialog` for the dashboard and exposes an
 * imperative `useConfirm()` hook with async execution, busy-state locking, and
 * inline error reporting. A question belongs to the page that asked it: when
 * `place` (the address) changes, it closes unanswered.
 */
export function ConfirmProvider({ children, place }: { children: ReactNode; place?: string }) {
  const [pending, setPending] = useState<PendingConfirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pendingRef = useRef<PendingConfirmation | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);

  useEffect(
    () => () => {
      const current = pendingRef.current;
      if (!current) return;
      // An action already running finishes, but no longer holds the next page.
      pendingRef.current = null;
      busyRef.current = false;
      setPending(null);
      setBusy(false);
      setError(null);
      current.resolve(false);
    },
    [place],
  );

  const confirm = useCallback<ConfirmFn>((options) => {
    if (busyRef.current) return Promise.resolve(false);
    if (pendingRef.current) {
      pendingRef.current.resolve(false);
      pendingRef.current = null;
    }
    return new Promise<boolean>((resolve) => {
      const next: PendingConfirmation = { options, resolve };
      pendingRef.current = next;
      setError(null);
      setPending(next);
    });
  }, []);

  const handleCancel = useCallback(() => {
    if (busyRef.current) return;
    const current = pendingRef.current;
    pendingRef.current = null;
    setPending(null);
    setError(null);
    current?.resolve(false);
  }, []);

  const handleConfirm = useCallback(() => {
    const current = pendingRef.current;
    if (!current || busyRef.current) return;
    const action = current.options.onConfirm;
    if (!action) {
      pendingRef.current = null;
      setPending(null);
      setError(null);
      current.resolve(true);
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const onError = (err: unknown) => {
      if (pendingRef.current !== current) return;
      busyRef.current = false;
      setBusy(false);
      if (isAuthRedirect(err)) {
        pendingRef.current = null;
        setPending(null);
        setError(null);
        current.resolve(false);
        return;
      }
      setError(err instanceof Error ? err.message : String(err));
    };
    let result: Promise<void> | void;
    try {
      result = action();
    } catch (err) {
      onError(err);
      return;
    }
    void Promise.resolve(result).then(() => {
      if (pendingRef.current !== current) return;
      busyRef.current = false;
      setBusy(false);
      pendingRef.current = null;
      setPending(null);
      setError(null);
      current.resolve(true);
    }, onError);
  }, []);

  return (
    <ConfirmContext value={confirm}>
      {children}
      <ConfirmDialog
        open={pending !== null}
        title={pending?.options.title ?? ""}
        description={pending?.options.description ?? ""}
        confirmLabel={pending?.options.confirmLabel}
        busyLabel={pending?.options.busyLabel}
        cancelLabel={pending?.options.cancelLabel}
        tone={pending?.options.tone}
        icon={pending?.options.icon}
        busy={busy}
        error={error}
        onCancel={handleCancel}
        onConfirm={handleConfirm}
      />
    </ConfirmContext>
  );
}
