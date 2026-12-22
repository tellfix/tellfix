/** How long the UI may take to arrive before opening it counts as failed. */
export const UI_LOAD_TIMEOUT_MS = 10_000;

class TimedOutError extends Error {
  override name = "TimedOutError";
}

/** `loading`, or a failure once `ms` have passed. A module that arrives later
 *  is still in the browser's cache for the next attempt. */
function inTime<T>(loading: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new TimedOutError("Timed out loading the widget UI")), ms);
    loading.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}

/** Share a speculative import with React.lazy when the visitor opens the widget. */
export function preloadable<T>(importModule: () => Promise<T>, timeoutMs = UI_LOAD_TIMEOUT_MS) {
  let pending: Promise<T> | undefined;
  function load() {
    return (pending ??= inTime(importModule(), timeoutMs).catch((error) => {
      pending = undefined;
      throw error;
    }));
  }
  return {
    preload() {
      void load().catch(() => {});
    },
    // React.lazy caches a rejection. If opening overlaps a speculative
    // request, give the click its own attempt when that request fails. Not
    // when it hangs: the click has waited long enough by then.
    load: () =>
      pending
        ? pending.catch((error: unknown) => {
            if (error instanceof TimedOutError) throw error;
            return load();
          })
        : load(),
    /** Forget any in-flight or settled import so a fresh React.lazy retries cleanly. */
    reset() {
      pending = undefined;
    },
  };
}
