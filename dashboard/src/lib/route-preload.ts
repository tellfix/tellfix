interface NetworkInformationLike {
  saveData?: boolean;
  effectiveType?: string;
}

type NavigatorWithConnection = Navigator & {
  connection?: NetworkInformationLike;
};

/** Each page is its own chunk, fetched when a route first needs it. Only the
 *  page component is lazy: the loaders stay on the routes themselves, so the
 *  router starts their requests at the same moment it starts fetching the
 *  page's code, not after. (The function form of `lazy`, not the object form:
 *  the router clears an object's entries once loaded, and those objects are
 *  shared by every router made from these routes.) */
export const pages = {
  Analytics: () => import("../pages/Analytics"),
  Billing: () => import("../pages/Billing"),
  BillingReturn: () => import("../pages/BillingReturn"),
  CliLogin: () => import("../pages/CliLogin"),
  Connect: () => import("../pages/Connect"),
  Feature: () => import("../pages/Feature"),
  Features: () => import("../pages/Features"),
  Home: () => import("../pages/Home"),
  Install: () => import("../pages/Install"),
  Invite: () => import("../pages/Invite"),
  LegacyIssue: () => import("../pages/LegacyIssue"),
  Login: () => import("../pages/Login"),
  PublicPortal: () => import("../pages/PublicPortal"),
  Report: () => import("../pages/Report"),
  Reports: () => import("../pages/Reports"),
  Settings: () => import("../pages/Settings"),
  SharedReport: () => import("../pages/SharedReport"),
  Team: () => import("../pages/Team"),
  Tokens: () => import("../pages/Tokens"),
};

export type PageKey = keyof typeof pages;

const preloaded = new Map<PageKey, Promise<void>>();

/** Returns false when the user has enabled data-saver mode or is on a very slow
 *  mobile connection, so speculative idle and intent preloads are skipped. */
export function shouldPreload(): boolean {
  const connection = (globalThis.navigator as NavigatorWithConnection | undefined)?.connection;
  if (!connection) return true;
  if (connection.saveData) return false;
  if (connection.effectiveType === "2g" || connection.effectiveType === "slow-2g") return false;
  return true;
}

/** Loads a single lazy route chunk at most once and caches its promise.
 *  Transient network errors are swallowed so background preloads never cause
 *  unhandled rejections, leaving real load failures to the route errorElement. */
export function preloadPage(key: PageKey): Promise<void> {
  if (!shouldPreload()) return Promise.resolve();
  const cached = preloaded.get(key);
  if (cached) return cached;
  const pending = pages[key]().then(
    () => undefined,
    () => undefined,
  );
  preloaded.set(key, pending);
  return pending;
}

/** Schedules preloading of the given route keys during browser idle time
 *  (falling back to a 1000ms timer when requestIdleCallback is unavailable).
 *  Returns a cleanup function that cancels pending work. */
export function scheduleIdlePreload(keys: readonly PageKey[]): () => void {
  if (keys.length === 0 || !shouldPreload()) return () => {};
  const run = () => {
    for (const key of keys) {
      void preloadPage(key);
    }
  };
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(run);
    return () => {
      if (typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(id);
      }
    };
  }
  const id = window.setTimeout(run, 1000);
  return () => {
    window.clearTimeout(id);
  };
}

/** Fetches every page's code ahead of need (used in test setup so test ticks
 *  go to requests under test rather than importing lazy page modules). */
export async function preloadPages(): Promise<void> {
  await Promise.all(Object.values(pages).map((load) => load().catch(() => {})));
}

/** Clears the cached preload promises (for unit tests). */
export function clearPreloadCache(): void {
  preloaded.clear();
}
