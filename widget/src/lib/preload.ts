/** Share a speculative import with React.lazy when the visitor opens the widget. */
export function preloadable<T>(importModule: () => Promise<T>) {
  let pending: Promise<T> | undefined;
  function load() {
    return (pending ??= importModule().catch((error) => {
      pending = undefined;
      throw error;
    }));
  }
  return {
    preload() {
      void load().catch(() => {});
    },
    // React.lazy caches a rejection. If opening overlaps a speculative
    // request, give the click its own attempt when that request fails.
    load: () => (pending ? pending.catch(load) : load()),
    /** Forget any in-flight or settled import so a fresh React.lazy retries cleanly. */
    reset() {
      pending = undefined;
    },
  };
}
