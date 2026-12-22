import { captureErrors, captureTrail, type ErrorLog, type Trail } from "@tellfix/core";

// The page's errors, warnings and requests from before the extension's widget
// is on it, for the sites a person switched "Auto-capture logs" on for.
//
// The extension runs `startExtensionLog()` as such a page starts to load
// (extension/src/early-collector.ts). It is core's own log and trail, so what
// is kept, cut and redacted is what the widget keeps. The widget that a later
// click puts on the page (extension-entry.ts) is another bundle in the same
// JavaScript world, and finds the log on `window`.

/** Where the log is on `window`, as a symbol: the page's own globals, and a
 *  Tellfix widget of the page's own, never meet it. */
export const EXTENSION_LOG = "tellfix.extension.log";

export interface ExtensionLog {
  /** When it started listening (epoch ms). */
  since: number;
  errors: ErrorLog;
  trail: Trail;
  /** Stops listening and takes the log off the page, and what it kept with
   *  it. The background calls this when the person switches it off. */
  stop(): void;
}

/** Start the page's log, unless it has one. What the person clicks and types
 *  is left to the widget: they switched on logs. */
export function startExtensionLog(): void {
  const key = Symbol.for(EXTENSION_LOG);
  if (Reflect.has(window, key)) return;
  const errors = captureErrors();
  const trail = captureTrail({ actions: false });
  const log: ExtensionLog = {
    since: Date.now(),
    errors,
    trail,
    stop() {
      errors.stop();
      trail.stop();
      Reflect.deleteProperty(window, key);
    },
  };
  Reflect.set(window, key, log);
}

/** The log and trail for the extension's widget. The console and requests come
 *  from the page's log while there is one older than the widget, and from the
 *  widget's own otherwise: one or the other, so nothing is in a report twice.
 *  The page's log is looked up on every read, never kept, so switching it off
 *  leaves nothing of it here. */
export function widgetLogs(): { consoleErrors: ErrorLog; trail: Trail } {
  const errors = captureErrors();
  const trail = captureTrail();
  const mounted = Date.now();
  const earlier = () => {
    const log = Reflect.get(window, Symbol.for(EXTENSION_LOG)) as ExtensionLog | undefined;
    return log && log.since <= mounted ? log : undefined;
  };
  const hold = (until?: number) => {
    const own = trail.hold(until);
    const before = earlier()?.trail.hold(until);
    return () => ({ ...own(), ...before?.() });
  };
  return {
    consoleErrors: {
      snapshot: () => (earlier()?.errors ?? errors).snapshot(),
      stop: () => errors.stop(),
    },
    trail: { hold, snapshot: (until) => hold(until)(), stop: () => trail.stop() },
  };
}
