import { useCallback, useEffect, useRef, useState } from "react";

import { isAuthRedirect } from "./api";

export type ConsentState<T, Extra extends { kind: string } = never> =
  | { kind: "loading" }
  | { kind: "ready"; data: T }
  | { kind: "gone"; message: string }
  | { kind: "failed"; message: string }
  | Extra;

export interface ConsentLoaderOptions<T, Extra extends { kind: string } = never> {
  /** Async fetch invoked on mount, whenever `load` changes, and on `retry()`.
   *  Return `undefined` to remain in `loading` (e.g. when redirecting away). */
  load: (isCancelled: () => boolean) => Promise<T | undefined>;
  /** Returns true when an error means the item can no longer be used (e.g. 404 or 410). */
  isGone: (err: unknown) => boolean;
  /** Fallback message when a thrown error has no non-empty message. Defaults to "Something went wrong". */
  fallback?: string;
  /** Fallback message for `gone` errors when the thrown error has no non-empty message. Defaults to `fallback`. */
  goneFallback?: string;
  /** Optional mapper for domain-specific error states (e.g. `wrong_account`), evaluated before `isGone`. */
  mapError?: (err: unknown) => Extra | null | undefined;
}

export interface ConsentLoaderResult<T, Extra extends { kind: string } = never> {
  state: ConsentState<T, Extra>;
  retry: () => void;
  setReady: (data: T) => void;
  setGone: (message?: string) => void;
  setExtra: (extra: Extra) => void;
}

interface InternalState<T, Extra extends { kind: string }> {
  load: (isCancelled: () => boolean) => Promise<T | undefined>;
  attempt: number;
  value: ConsentState<T, Extra>;
}

const DEFAULT_FALLBACK = "Something went wrong";

export function errorMessage(err: unknown, fallback = DEFAULT_FALLBACK): string {
  const msg = err instanceof Error ? err.message.trim() : typeof err === "string" ? err.trim() : "";
  return msg || fallback;
}

/**
 * Loads a standalone consent resource with cancellation, auth-redirect
 * filtering, terminal `gone` / custom error classification, attempt-based
 * retries, and post-submit state transitions.
 */
export function useConsentLoader<T, Extra extends { kind: string } = never>({
  load,
  isGone,
  fallback = DEFAULT_FALLBACK,
  goneFallback,
  mapError,
}: ConsentLoaderOptions<T, Extra>): ConsentLoaderResult<T, Extra> {
  const [attempt, setAttempt] = useState(0);
  const [internal, setInternal] = useState<InternalState<T, Extra> | null>(null);

  const optionsRef = useRef({ isGone, fallback, goneFallback, mapError });
  useEffect(() => {
    optionsRef.current = { isGone, fallback, goneFallback, mapError };
  }, [isGone, fallback, goneFallback, mapError]);

  useEffect(() => {
    let cancelled = false;
    load(() => cancelled)
      .then((data) => {
        if (cancelled || data === undefined) return;
        setInternal({ load, attempt, value: { kind: "ready", data } });
      })
      .catch((err: unknown) => {
        if (cancelled || isAuthRedirect(err)) return;
        const opts = optionsRef.current;
        const mapped = opts.mapError?.(err);
        if (mapped) {
          setInternal({ load, attempt, value: mapped });
          return;
        }
        if (opts.isGone(err)) {
          setInternal({
            load,
            attempt,
            value: { kind: "gone", message: errorMessage(err, opts.goneFallback ?? opts.fallback) },
          });
          return;
        }
        setInternal({
          load,
          attempt,
          value: { kind: "failed", message: errorMessage(err, opts.fallback) },
        });
      });
    return () => {
      cancelled = true;
    };
  }, [load, attempt]);

  const retry = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  const setReady = useCallback(
    (data: T) => {
      setInternal({ load, attempt, value: { kind: "ready", data } });
    },
    [load, attempt],
  );

  const setGone = useCallback(
    (message = "") => {
      setInternal({ load, attempt, value: { kind: "gone", message } });
    },
    [load, attempt],
  );

  const setExtra = useCallback(
    (extra: Extra) => {
      setInternal({ load, attempt, value: extra });
    },
    [load, attempt],
  );

  const state: ConsentState<T, Extra> =
    internal && internal.load === load && internal.attempt === attempt ? internal.value : { kind: "loading" };

  return { state, retry, setReady, setGone, setExtra };
}
