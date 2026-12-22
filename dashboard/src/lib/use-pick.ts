import { useEffect, useEffectEvent, useState } from "react";

import { ApiError, isAuthRedirect } from "./api";

// A destination picker's options (ClickUp's lists, Trello's boards), loaded
// as the picks above it change, saying when the tool turned the token down.

export interface Picked<T> {
  data: T | null;
  error: string | null;
  /** The tool no longer takes the connection's token. */
  rejected: boolean;
}

/** What `load` resolves to, fetched again whenever it changes (wrap it in
 *  useCallback), and only `when` there is something to fetch. */
export function usePick<T>(load: () => Promise<T>, when = true): Picked<T> {
  const [result, setResult] = useState<(Picked<T> & { load: () => Promise<T> }) | null>(null);
  useEffect(() => {
    if (!when) return;
    let cancelled = false;
    load().then(
      (data) => {
        if (!cancelled) setResult({ load, data, error: null, rejected: false });
      },
      (e: Error) => {
        if (cancelled || isAuthRedirect(e)) return;
        const rejected = e instanceof ApiError && e.body.code === "needs_reauth";
        setResult({ load, data: null, error: e.message, rejected });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [load, when]);
  return when && result && result.load === load ? result : { data: null, error: null, rejected: false };
}

/** Notify the card once when any picker reports the connection's token was rejected. */
export function usePickRejection(picks: readonly Picked<unknown>[], onRejected: () => void): void {
  const notify = useEffectEvent(onRejected);
  const rejected = picks.some((pick) => pick.rejected);
  useEffect(() => {
    if (rejected) notify();
  }, [rejected]);
}
