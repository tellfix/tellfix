type Handler = (error: Error, fatal?: boolean) => void;
type ErrorUtils = { getGlobalHandler(): Handler; setGlobalHandler(handler: Handler): void };

// The native log ring is shared with explicit logs and already caps reports at 20.
export function captureErrors(log: (message: string) => void) {
  const utils = (globalThis as typeof globalThis & { ErrorUtils?: ErrorUtils }).ErrorUtils;
  const previous = utils?.getGlobalHandler();
  const original = console.error;
  let active = true;
  function record(args: unknown[]) {
    if (!active) return;
    try {
      log(args.map((arg) => (arg instanceof Error ? arg.stack || arg.message : String(arg))).join(" "));
    } catch {
      // Even a throwing toString must leave the host's error path intact.
    }
  }
  function error(...args: unknown[]) {
    record(args);
    original.apply(console, args);
  }
  function handler(exception: Error, fatal?: boolean) {
    record([exception]);
    previous?.(exception, fatal);
  }
  console.error = error;
  if (previous) utils?.setGlobalHandler(handler);
  return () => {
    active = false;
    if (console.error === error) console.error = original;
    if (previous && utils?.getGlobalHandler() === handler) utils.setGlobalHandler(previous);
  };
}
