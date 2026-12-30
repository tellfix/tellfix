import { detectDeviceType, type WidgetTargetingDevice } from "@tellfix/core";

export interface TargetingEnvironment {
  pathname: string;
  device: WidgetTargetingDevice;
}

const SERVER_SNAPSHOT: TargetingEnvironment = { pathname: "/", device: "desktop" };

const listeners = new Set<() => void>();
let snapshot: TargetingEnvironment = readEnvironment();
/** What the listeners last heard. Apart from `snapshot`, which any read brings
 *  up to date, so a read between a change and its event can't swallow it. */
let notified: TargetingEnvironment = snapshot;
let stopWatching: (() => void) | null = null;

function readEnvironment(): TargetingEnvironment {
  if (typeof window === "undefined") return SERVER_SNAPSHOT;
  return {
    pathname: window.location?.pathname ?? "/",
    device: detectDeviceType(window.innerWidth),
  };
}

function notifyIfChanged(): void {
  const next = readEnvironment();
  if (next.pathname === notified.pathname && next.device === notified.device) return;
  notified = next;
  for (const listener of listeners) listener();
}

function startWatching(): () => void {
  if (typeof window === "undefined") return () => {};
  notified = readEnvironment();
  const undo: Array<() => void> = [];

  for (const event of ["popstate", "hashchange", "resize"] as const) {
    window.addEventListener(event, notifyIfChanged);
    undo.push(() => window.removeEventListener(event, notifyIfChanged));
  }

  for (const method of ["pushState", "replaceState"] as const) {
    const original = window.history[method];
    const patched: History["pushState"] = function (this: History, ...args) {
      original.apply(this, args);
      // Once the host's call is over: Next.js navigates inside an insertion
      // effect, where React refuses the update a listener would make.
      queueMicrotask(notifyIfChanged);
    };
    try {
      window.history[method] = patched;
      undo.push(() => {
        // A router or analytics script may have wrapped ours since: putting the
        // original back would drop theirs.
        if (window.history[method] === patched) window.history[method] = original;
      });
    } catch {
      // host froze history
    }
  }

  return () => {
    for (const step of undo) step();
  };
}

/** Subscribe to SPA URL path changes (`pushState`, `replaceState`, `popstate`,
 *  `hashchange`) and viewport device-breakpoint crosses (`resize`). */
export function subscribeTargetingEnvironment(listener: () => void): () => void {
  if (listeners.size === 0) {
    stopWatching = startWatching();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stopWatching?.();
      stopWatching = null;
    }
  };
}

/** Current cached `{ pathname, device }` snapshot for `useSyncExternalStore`. */
export function getTargetingEnvironment(): TargetingEnvironment {
  if (typeof window === "undefined") return SERVER_SNAPSHOT;
  const next = readEnvironment();
  if (next.pathname !== snapshot.pathname || next.device !== snapshot.device) {
    snapshot = next;
  }
  return snapshot;
}

export function serverTargetingEnvironment(): TargetingEnvironment {
  return SERVER_SNAPSHOT;
}
