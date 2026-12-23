import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { Outlet, useLocation, useMatches } from "react-router";

import { ConfirmProvider } from "./ConfirmProvider";
import { formatPageTitle, PageTitleContext, routeTitleFromMatches, type PageTitleController } from "../lib/page-title";

/** Coordinates route-level `handle.title` metadata with page-level `usePageTitle` overrides. */
export function PageTitleProvider({ children }: { children: ReactNode }) {
  const matches = useMatches();
  const routeTitle = routeTitleFromMatches(matches);
  const routeTitleRef = useRef<string | null>(routeTitle);
  const overrideRef = useRef<string | null>(null);

  const controller = useMemo<PageTitleController>(() => {
    const sync = () => {
      document.title = overrideRef.current ?? formatPageTitle(routeTitleRef.current);
    };
    return {
      setOverride(title: string) {
        overrideRef.current = title;
        sync();
      },
      clearOverride(title: string) {
        if (overrideRef.current === title) {
          overrideRef.current = null;
          sync();
        }
      },
    };
  }, []);

  useEffect(() => {
    routeTitleRef.current = routeTitle;
    document.title = overrideRef.current ?? formatPageTitle(routeTitle);
  }, [routeTitle]);

  return <PageTitleContext value={controller}>{children}</PageTitleContext>;
}

/** Root route layout that keeps `document.title` synchronized with the active route. */
export function RootLayout() {
  const { pathname, search } = useLocation();
  return (
    <PageTitleProvider>
      <ConfirmProvider place={pathname + search}>
        <Outlet />
      </ConfirmProvider>
    </PageTitleProvider>
  );
}
