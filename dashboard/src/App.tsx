import {
  createBrowserRouter,
  Navigate,
  type RouteObject,
  type ShouldRevalidateFunction,
} from "react-router";

import { RouteErrorFallback } from "./components/ErrorBoundary";
import { ProjectLayout } from "./components/ProjectLayout";
import { GuestOnly, ProtectedRoute } from "./components/ProtectedRoute";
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
import { ALL_PROJECTS } from "./lib/useProject";
import { Billing } from "./pages/Billing";
import { BillingReturn } from "./pages/BillingReturn";
import { CliLogin } from "./pages/CliLogin";
import { Connect } from "./pages/Connect";
import { FeaturePage } from "./pages/Feature";
import { Features } from "./pages/Features";
import { Home } from "./pages/Home";
import { Invite } from "./pages/Invite";
import { LegacyIssue } from "./pages/LegacyIssue";
import { Login } from "./pages/Login";
import { Report } from "./pages/Report";
import { Reports } from "./pages/Reports";
import { Settings } from "./pages/Settings";
import { StandaloneTeam, Team } from "./pages/Team";
import { Tokens } from "./pages/Tokens";

/** Only re-run a boot prefetch loader when the pathname changes so same-path
 *  state replacements (like Reports noting the opened row before Link clicks)
 *  commit synchronously instead of being aborted by the following navigation. */
const onPathnameChange: ShouldRevalidateFunction = ({ currentUrl, nextUrl }) =>
  currentUrl.pathname !== nextUrl.pathname;

export const appRoutes: RouteObject[] = [
  {
    path: "/login",
    element: (
      <GuestOnly>
        <Login />
      </GuestOnly>
    ),
    errorElement: <RouteErrorFallback />,
  },
  {
    element: <ProtectedRoute />,
    errorElement: <RouteErrorFallback />,
    // The loaders below only start requests and answer at once, so the first
    // render waits a tick at most: nothing to show for it.
    HydrateFallback: () => null,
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
          { path: "/billing", element: <Billing /> },
          { path: "/billing/return", element: <BillingReturn /> },
        ],
      },
      // Joining a Team never needs a plan of one's own.
      {
        element: <RequireModule module="teams" />,
        children: [
          { path: "/invite/:inviteId", element: <Invite /> },
          { path: "/teams/:teamId", element: <StandaloneTeam /> },
        ],
      },
      // Logging the CLI in, or connecting an MCP client, is how someone gets
      // to their Account from a terminal or an AI app, a lapsed plan
      // included, so it sits outside the paywall too.
      {
        element: <RequireModule module="tokens" />,
        children: [
          { path: "/cli", element: <CliLogin /> },
          // An MCP client asking for access, sent here by /api/oauth/authorize.
          { path: "/connect", element: <Connect /> },
          { path: "/account/tokens", element: <Tokens /> },
        ],
      },

      {
        path: "/",
        element: <Home />,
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
            errorElement: <RouteErrorFallback variant="section" />,
            children: [
              {
                index: true,
                element: <Reports />,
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
                element: <Report />,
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
                  { path: "features", element: <Features /> },
                  { path: "features/:featureId", element: <FeaturePage /> },
                ],
              },
              { path: "settings", element: <Settings /> },
              {
                element: <RequireModule module="teams" />,
                children: [{ path: "team", element: <Team /> }],
              },
            ],
          },
        ],
      },
      // old deep links from before the inbox routes
      { path: "/issues/:id", element: <LegacyIssue /> },
    ],
  },
  { path: "*", element: <Navigate to="/" replace /> },
];

export function createAppRouter() {
  return createBrowserRouter(appRoutes);
}
