/**
 * Run `job` every `intervalMs` (default a minute) in a long-running process,
 * never two runs at once: a run that takes longer than the interval makes the
 * next tick skip. The timer doesn't keep the process alive by itself. Returns
 * a function that stops it.
 */
export function everyMinute(job: () => Promise<unknown>, intervalMs = 60_000): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    job()
      .catch((err: unknown) => console.error("[timer] scheduled job failed:", err))
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}
