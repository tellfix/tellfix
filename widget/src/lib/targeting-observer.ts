import { detectDeviceType, type WidgetTargetingDevice } from "@tellfix/core";

export interface TargetingEnvironment {
  pathname: string;
  device: WidgetTargetingDevice;
}

const SERVER_SNAPSHOT: TargetingEnvironment = { pathname: "/", device: "desktop" };

const listeners = new Set<() => void>();
let snapshot: TargetingEnvironment = readEnvironment();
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
  if (next.pathname === snapshot.pathname && next.device === snapshot.device) return;
  snapshot = next;
  for (const listener of listeners) listener();
}

function startWatching(): () => void {
  if (typeof window === "undefined") return () => {};
  snapshot = readEnvironment();

  const onUrlChange = () => notifyIfChanged();
  const onResize = () => notifyIfChanged();

  window.addEventListener("popstate", onUrlChange);
  window.addEventListener("hashchange", onUrlChange);
  window.addEventListener("resize", onResize);

  const hist = window.history;
  const origPushState = hist?.pushState;
  const origReplaceState = hist?.replaceState;

  if (hist && typeof origPushState === "function") {
    hist.pushState = function pushState(...args: Parameters<History["pushState"]>) {
      const result = origPushState.apply(this, args);
      notifyIfChanged();
      return result;
    };
  }
  if (hist && typeof origReplaceState === "function") {
    hist.replaceState = function replaceState(...args: Parameters<History["replaceState"]>) {
      const result = origReplaceState.apply(this, args);
      notifyIfChanged();
      return result;
    };
  }

  return () => {
    window.removeEventListener("popstate", onUrlChange);
    window.removeEventListener("hashchange", onUrlChange);
    window.removeEventListener("resize", onResize);
    if (hist && typeof origPushState === "function" && hist.pushState !== origPushState) {
      hist.pushState = origPushState;
    }
    if (hist && typeof origReplaceState === "function" && hist.replaceState !== origReplaceState) {
      hist.replaceState = origReplaceState;
    }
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
