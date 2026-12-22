type Handler = (error: Error, fatal?: boolean) => void;
type ErrorUtils = { getGlobalHandler(): Handler; setGlobalHandler(handler: Handler): void };

function text(value: unknown) {
  if (value instanceof Error) return value.stack || value.message;
  if (typeof value !== "object" || value === null) return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    // Circular, or a BigInt inside.
    return String(value);
  }
}

// The native log ring is shared with explicit logs and already caps reports at 20.
export function captureErrors(log: (message: string) => void) {
  const utils = (globalThis as typeof globalThis & { ErrorUtils?: ErrorUtils }).ErrorUtils;
  const previous = utils?.getGlobalHandler();
  const original = console.error;
  let active = true;
  // React Native's own handler prints the error it is given with console.error.
  let handling = false;
  function record(args: unknown[]) {
    if (!active || handling) return;
    try {
      log(args.map(text).join(" "));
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
    handling = true;
    try {
      previous?.(exception, fatal);
    } finally {
      handling = false;
    }
  }
  console.error = error;
  if (previous) utils?.setGlobalHandler(handler);
  return () => {
    active = false;
    if (console.error === error) console.error = original;
    if (previous && utils?.getGlobalHandler() === handler) utils.setGlobalHandler(previous);
  };
}
