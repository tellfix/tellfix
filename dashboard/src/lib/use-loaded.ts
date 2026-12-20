import { useEffect, useState } from "react";

import { isAuthRedirect } from "./api";

/**
 * The value `load` resolves to, fetched again whenever `load` changes (so wrap
 * it in useCallback or useMemo); null while loading or when `load` is null.
 */
export function useLoaded<T>(load: (() => Promise<T>) | null): { data: T | null; error: string | null } {
  const [result, setResult] = useState<{ load: () => Promise<T>; data: T | null; error: string | null } | null>(
    null,
  );
  useEffect(() => {
    if (!load) return;
    let cancelled = false;
    load().then(
      (data) => {
        if (!cancelled) setResult({ load, data, error: null });
      },
      (e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) setResult({ load, data: null, error: e.message });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [load]);
  return result && result.load === load ? result : { data: null, error: null };
}
