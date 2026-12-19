const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Run `task` once a day in a long-running process (the Node server), the
 * first time `firstDelayMs` after boot so it never holds up startup. Runs never
 * overlap: one still going when the next is due makes that one skip. A failure
 * is logged and the next day tries again. The timers don't keep the process
 * alive. Returns a function that stops it.
 */
export function runDaily(
  name: string,
  task: () => Promise<unknown>,
  { firstDelayMs = 60_000, everyMs = DAY_MS }: { firstDelayMs?: number; everyMs?: number } = {},
): () => void {
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await task();
    } catch (err) {
      console.error(`[${name}] failed:`, err);
    } finally {
      running = false;
    }
  };
  const first = setTimeout(() => void run(), firstDelayMs);
  const every = setInterval(() => void run(), everyMs);
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
