import type { BackendModule } from "@tellfix/shared";
import { useSession } from "@hono/auth-js/react";
import { useEffect, useMemo, useState } from "react";
import { Navigate, Outlet, useLocation } from "react-router-dom";

import { accountIdFrom, identify } from "../lib/analytics";
import { api, isAuthRedirect } from "../lib/api";
import { EVERY_MODULE, MeContext, ModulesContext, modulesFrom } from "../lib/modules";
import { signedInLoginTarget } from "../lib/sign-in";
import { Loading as LoadingText } from "./ui/loading";

function Loading() {
  return (
    <div className="grid min-h-dvh place-items-center bg-background">
      <LoadingText />
    </div>
  );
}

export function ProtectedRoute() {
  const { status } = useSession();
  const location = useLocation();

  if (status === "loading") return <Loading />;
  if (status === "unauthenticated") {
    // Carry where they were headed. Login turns this into the OAuth
    // callbackUrl, so a deep link survives the sign-in round trip instead of
    // everyone landing on the dashboard root with their intent discarded.
    return <Navigate to="/login" state={{ from: location }} replace />;
  }
  return <WithModules />;
}

/** /login for someone already signed in: on to where they were headed (or
 *  home) instead of a sign-in form they don't need - unless it is showing an
 *  Auth.js error (see `signedInLoginTarget`). */
export function GuestOnly({ children }: { children: React.ReactNode }) {
  const { status } = useSession();
  const location = useLocation();
  if (status === "loading") return <Loading />;
  if (status === "authenticated") {
    const from = (location.state as { from?: { pathname: string; search: string } } | null)?.from;
    const to = signedInLoginTarget(location.search, from);
    if (to !== null) return <Navigate to={to} replace />;
  }
  return children;
}

/** Asks the backend once which optional parts it has, before any page shows
 *  (or hides) them. If it can't say, everything is shown, as before. */
function WithModules() {
  const [loaded, setLoaded] = useState<{ modules: ReadonlySet<BackendModule>; userId: string | null } | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Never rejects: the catch below turns every failure into a result.
    void api
      .getMe()
      .then((me) => {
        const accountId = accountIdFrom(me);
        if (accountId) identify(accountId);
        return { modules: modulesFrom(me), userId: accountId };
      })
      // A dead session is on its way to /login: keep the spinner up rather
      // than render the page for the moment before the browser leaves.
      // Any other failure is not an old backend: assume everything, so a page
      // like /cli doesn't send its person away over one bad answer.
      .catch((e: unknown) => (isAuthRedirect(e) ? null : { modules: new Set(EVERY_MODULE), userId: null }))
      .then((found) => {
        if (!cancelled && found) setLoaded(found);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const userId = loaded?.userId ?? null;
  const meValue = useMemo(() => ({ userId }), [userId]);

  if (!loaded) return <Loading />;
  return (
    <ModulesContext.Provider value={loaded.modules}>
      <MeContext.Provider value={meValue}>
        <Outlet />
      </MeContext.Provider>
    </ModulesContext.Provider>
  );
}
