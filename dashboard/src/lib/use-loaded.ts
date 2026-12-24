import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";

import { isAuthRedirect } from "./api";
import { requestGate } from "./latest";

export interface LoadedResource<T> {
  data: T | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
  setData: Dispatch<SetStateAction<T | null>>;
}

interface LoadedState<T> {
  load: () => Promise<T>;
  data: T | null;
  loading: boolean;
  error: string | null;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  return "Request failed";
}

/**
 * Loads an async resource whenever `load` changes (wrap `load` in useCallback
 * or useMemo; pass null to stay idle). Tracks `data`, `loading`, `error`,
 * `reload`, and local `setData` updates while discarding stale responses with
 * `requestGate` and ignoring auth redirects.
 */
export function useLoaded<T>(load: (() => Promise<T>) | null): LoadedResource<T> {
  const [gate] = useState(requestGate);
  const [state, setState] = useState<LoadedState<T> | null>(null);

  const run = useCallback(
    (fn: () => Promise<T>, ticket: number) => {
      fn().then(
        (data) => {
          if (gate.isCurrent(ticket)) {
            setState({ load: fn, data, loading: false, error: null });
          }
        },
        (err: unknown) => {
          if (!gate.isCurrent(ticket) || isAuthRedirect(err)) return;
          const message = errorMessage(err);
          setState((prev) => ({
            load: fn,
            data: prev && prev.load === fn ? prev.data : null,
            loading: false,
            error: message,
          }));
        },
      );
    },
    [gate],
  );

  useEffect(() => {
    if (!load) {
      gate.invalidate();
      return;
    }
    const ticket = gate.next();
    run(load, ticket);
    return () => gate.invalidate();
  }, [load, gate, run]);

  const reload = useCallback(() => {
    if (!load) return;
    const ticket = gate.next();
    setState((prev) => ({
      load,
      data: prev && prev.load === load ? prev.data : null,
      loading: true,
      error: null,
    }));
    run(load, ticket);
  }, [load, gate, run]);

  const setData = useCallback<Dispatch<SetStateAction<T | null>>>(
    (next) => {
      if (!load) return;
      gate.invalidate();
      setState((prev) => {
        const current = prev && prev.load === load ? prev.data : null;
        const value = typeof next === "function" ? (next as (prev: T | null) => T | null)(current) : next;
        return {
          load,
          data: value,
          loading: false,
          error: null,
        };
      });
    },
    [load, gate],
  );

  if (!load) {
    return { data: null, loading: false, error: null, reload, setData };
  }
  if (state && state.load === load) {
    return { data: state.data, loading: state.loading, error: state.error, reload, setData };
  }
  return { data: null, loading: true, error: null, reload, setData };
}
