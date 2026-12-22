import { createBrowserRouter, Navigate, Outlet, type RouteObject, type ShouldRevalidateFunction } from "react-router";

import { RouteErrorFallback } from "./components/ErrorBoundary";
import { RootLayout } from "./components/PageTitleLayout";
import { ProjectLayout } from "./components/ProjectLayout";
import { GuestOnly, PageLoading, ProtectedRoute } from "./components/ProtectedRoute";
import { RequireModule } from "./components/RequireModule";
import {
  defaultIssueKind,
  defaultIssueStatuses,
  prefetchBootIssue,
  prefetchInvites,
  prefetchIssuesPage,
  prefetchMe,
  prefetchProjects,
} from "./lib/boot-cache";
import { parseReportsParams } from "./lib/reports-params";
import type { RouteHandle } from "./lib/page-title";
import { ALL_PROJECTS } from "./lib/useProject";

const title = (t: string): RouteHandle => ({ title: t });

/** Each page is its own chunk, fetched when a route first needs it. Only the
 *  page component is lazy: the loaders below stay on the routes themselves,
 *  so the router starts their requests at the same moment it starts fetching
 *  the page's code, not after. (The function form of `lazy`, not the object
 *  form: the router clears an object's entries once loaded, and those objects
 *  are shared by every router made from these routes.) */
const pages = {
  Billing: () => import("./pages/Billing"),
  BillingReturn: () => import("./pages/BillingReturn"),
  CliLogin: () => import("./pages/CliLogin"),
  Connect: () => import("./pages/Connect"),
  Feature: () => import("./pages/Feature"),
  Features: () => import("./pages/Features"),
  Home: () => import("./pages/Home"),
  Install: () => import("./pages/Install"),
  Invite: () => import("./pages/Invite"),
  LegacyIssue: () => import("./pages/LegacyIssue"),
  Login: () => import("./pages/Login"),
  PublicPortal: () => import("./pages/PublicPortal"),
  Report: () => import("./pages/Report"),
  Reports: () => import("./pages/Reports"),
  Settings: () => import("./pages/Settings"),
  SharedReport: () => import("./pages/SharedReport"),
  Team: () => import("./pages/Team"),
  Tokens: () => import("./pages/Tokens"),
};

/** Fetches every page's code ahead of need, so moving between pages later
 *  doesn't wait on the network. A failure here is left for the route that
 *  needs the page to report. */
export async function preloadPages(): Promise<void> {
  await Promise.all(Object.values(pages).map((load) => load().catch(() => {})));
}

/** Only re-run a boot prefetch loader when the pathname changes so same-path
 *  state replacements (like Reports noting the opened row before Link clicks)
 *  commit synchronously instead of being aborted by the following navigation. */
const onPathnameChange: ShouldRevalidateFunction = ({ currentUrl, nextUrl }) =>
  currentUrl.pathname !== nextUrl.pathname;

export const appRoutes: RouteObject[] = [
  {
    element: <RootLayout />,
    errorElement: <RouteErrorFallback />,
    children: [
      {
        path: "/login",
        element: (
          <GuestOnly>
            <Outlet />
          </GuestOnly>
        ),
        errorElement: <RouteErrorFallback />,
        HydrateFallback: PageLoading,
        children: [
          {
            index: true,
            handle: title("Sign in"),
            lazy: () => pages.Login().then((m) => ({ Component: m.Login })),
          },
        ],
      },
      {
        path: "/install",
        handle: title("Install Tellfix"),
        HydrateFallback: PageLoading,
        lazy: () => pages.Install().then((m) => ({ Component: m.Install })),
      },
      {
        path: "/install/ios",
        handle: title("Install Tellfix for iOS"),
        HydrateFallback: PageLoading,
        lazy: () => pages.Install().then((m) => ({ Component: m.InstallIOS })),
      },
      {
        path: "/install/android",
        handle: title("Install Tellfix for Android"),
        HydrateFallback: PageLoading,
        lazy: () => pages.Install().then((m) => ({ Component: m.InstallAndroid })),
      },
      {
        path: "/install/react-native",
        handle: title("Install Tellfix for React Native"),
        HydrateFallback: PageLoading,
        lazy: () => pages.Install().then((m) => ({ Component: m.InstallReactNative })),
      },
      {
        path: "/install/expo",
        handle: title("Install Tellfix for Expo"),
        HydrateFallback: PageLoading,
        lazy: () => pages.Install().then((m) => ({ Component: m.InstallExpo })),
      },
      {
        path: "/install/flutter",
        handle: title("Install Tellfix for Flutter"),
        HydrateFallback: PageLoading,
        lazy: () => pages.Install().then((m) => ({ Component: m.InstallFlutter })),
      },
      // A guest's view of one shared report: no session, so outside ProtectedRoute.
      {
        path: "/share/:token",
        handle: title("Shared report"),
        errorElement: <RouteErrorFallback />,
        HydrateFallback: PageLoading,
        lazy: () => pages.SharedReport().then((m) => ({ Component: m.SharedReport })),
      },
      // Public voting portal and roadmap for a project: no session, so outside ProtectedRoute.
      {
        path: "/p/:slug/features",
        handle: title("Roadmap"),
        errorElement: <RouteErrorFallback />,
        HydrateFallback: PageLoading,
        lazy: () => pages.PublicPortal().then((m) => ({ Component: m.PublicPortal })),
      },
      {
        element: <ProtectedRoute />,
        errorElement: <RouteErrorFallback />,
        // Shown until the first page's code has arrived. The loaders below only
        // start requests and answer at once, so they don't hold it up.
        HydrateFallback: PageLoading,
        loader: () => {
          prefetchMe();
          return null;
        },
        shouldRevalidate: () => false,
        children: [
          // Signed in but not necessarily paid. These must stay outside anything
          // that redirects on 402, or the paywall would have no exit.
          {
            element: <RequireModule module="billing" />,
            children: [
              {
                path: "/billing",
                handle: title("Billing"),
                lazy: () => pages.Billing().then((m) => ({ Component: m.Billing })),
              },
              {
                path: "/billing/return",
                handle: title("Billing confirmation"),
                lazy: () => pages.BillingReturn().then((m) => ({ Component: m.BillingReturn })),
              },
            ],
          },
          // Joining a Team never needs a plan of one's own.
          {
            element: <RequireModule module="teams" />,
            children: [
              {
                path: "/invite/:inviteId",
                handle: title("Team invite"),
                lazy: () => pages.Invite().then((m) => ({ Component: m.Invite })),
              },
              {
                path: "/join/:token",
                handle: title("Join team"),
                lazy: () => pages.Invite().then((m) => ({ Component: m.JoinTeam })),
              },
              {
                path: "/teams/:teamId",
                handle: title("Team"),
                lazy: () => pages.Team().then((m) => ({ Component: m.StandaloneTeam })),
              },
            ],
          },
          // Logging the CLI in, or connecting an MCP client, is how someone gets
          // to their Account from a terminal or an AI app, a lapsed plan
          // included, so it sits outside the paywall too.
          {
            element: <RequireModule module="tokens" />,
            children: [
              {
                path: "/cli",
                handle: title("CLI login"),
                lazy: () => pages.CliLogin().then((m) => ({ Component: m.CliLogin })),
              },
              // An MCP client asking for access, sent here by /api/oauth/authorize.
              {
                path: "/connect",
                handle: title("Connect app"),
                lazy: () => pages.Connect().then((m) => ({ Component: m.Connect })),
              },
              {
                path: "/account/tokens",
                handle: title("API tokens"),
                lazy: () => pages.Tokens().then((m) => ({ Component: m.Tokens })),
              },
            ],
          },

          {
            path: "/",
            handle: title("Projects"),
            lazy: () => pages.Home().then((m) => ({ Component: m.Home })),
            loader: () => {
              prefetchInvites();
              return null;
            },
            shouldRevalidate: onPathnameChange,
          },
          {
            path: "/projects/:projectId",
            // errorElement, not an ErrorBoundary around the element: the router's
            // boundary resets when the location changes, so a crash on one
            // project doesn't stay up after moving to another.
            element: <ProjectLayout />,
            errorElement: <RouteErrorFallback />,
            loader: () => {
              prefetchProjects();
              return null;
            },
            shouldRevalidate: () => false,
            children: [
              {
                // also where a page whose code failed to load says so, inside
                // the project's navigation
                errorElement: <RouteErrorFallback variant="section" />,
                children: [
                  {
                    index: true,
                    handle: title("Reports"),
                    lazy: () => pages.Reports().then((m) => ({ Component: m.Reports })),
                    loader: ({ params, request }) => {
                      if (params.projectId && params.projectId !== ALL_PROJECTS) {
                        const parsed = parseReportsParams(new URL(request.url).searchParams);
                        prefetchIssuesPage(params.projectId, {
                          kind: defaultIssueKind(),
                          status: defaultIssueStatuses(parsed.tab),
                          q: parsed.q.trim() || undefined,
                        });
                      }
                      return null;
                    },
                    shouldRevalidate: onPathnameChange,
                  },
                  {
                    path: "issues/:issueId",
                    handle: title("Report"),
                    lazy: () => pages.Report().then((m) => ({ Component: m.Report })),
                    loader: ({ params }) => {
                      if (params.issueId && params.projectId !== ALL_PROJECTS) {
                        prefetchBootIssue(params.issueId);
                      }
                      return null;
                    },
                    shouldRevalidate: onPathnameChange,
                  },
                  {
                    element: <RequireModule module="features" />,
                    children: [
                      {
                        path: "features",
                        handle: title("Features"),
                        lazy: () => pages.Features().then((m) => ({ Component: m.Features })),
                      },
                      {
                        path: "features/:featureId",
                        handle: title("Feature"),
                        lazy: () => pages.Feature().then((m) => ({ Component: m.FeaturePage })),
                      },
                    ],
                  },
                  {
                    path: "settings",
                    handle: title("Settings"),
                    lazy: () => pages.Settings().then((m) => ({ Component: m.Settings })),
                  },
                  {
                    element: <RequireModule module="teams" />,
                    children: [
                      {
                        path: "team",
                        handle: title("Team"),
                        lazy: () => pages.Team().then((m) => ({ Component: m.Team })),
                      },
                    ],
                  },
                ],
              },
            ],
          },
          // old deep links from before the inbox routes
          {
            path: "/issues/:id",
            handle: title("Report"),
            lazy: () => pages.LegacyIssue().then((m) => ({ Component: m.LegacyIssue })),
          },
        ],
      },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
];

export function createAppRouter() {
  return createBrowserRouter(appRoutes);
}
