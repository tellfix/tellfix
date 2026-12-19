import { createBrowserRouter, Navigate, type RouteObject } from "react-router-dom";

import { ProjectLayout } from "./components/ProjectLayout";
import { GuestOnly, ProtectedRoute } from "./components/ProtectedRoute";
import { RequireModule } from "./components/RequireModule";
import { RootLayout, RouteError, RouteFallback } from "./components/RouteBoundary";

export const routes: RouteObject[] = [
  {
    element: <RootLayout />,
    HydrateFallback: RouteFallback,
    errorElement: <RouteError />,
    children: [
      {
        path: "/login",
        lazy: () =>
          import("./pages/Login").then(({ Login }) => ({
            Component() {
              return (
                <GuestOnly>
                  <Login />
                </GuestOnly>
              );
            },
          })),
      },
      {
        element: <ProtectedRoute />,
        children: [
          // Signed in but not necessarily paid. These must stay outside anything
          // that redirects on 402, or the paywall would have no exit.
          {
            element: <RequireModule module="billing" />,
            children: [
              {
                path: "/billing",
                lazy: () => import("./pages/Billing").then((m) => ({ Component: m.Billing })),
              },
              {
                path: "/billing/return",
                lazy: () => import("./pages/BillingReturn").then((m) => ({ Component: m.BillingReturn })),
              },
            ],
          },
          // Joining a Team never needs a plan of one's own.
          {
            element: <RequireModule module="teams" />,
            children: [
              {
                path: "/invite/:inviteId",
                lazy: () => import("./pages/Invite").then((m) => ({ Component: m.Invite })),
              },
              {
                path: "/teams/:teamId",
                lazy: () => import("./pages/Team").then((m) => ({ Component: m.StandaloneTeam })),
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
                lazy: () => import("./pages/CliLogin").then((m) => ({ Component: m.CliLogin })),
              },
              // An MCP client asking for access, sent here by /api/oauth/authorize.
              {
                path: "/connect",
                lazy: () => import("./pages/Connect").then((m) => ({ Component: m.Connect })),
              },
              {
                path: "/account/tokens",
                lazy: () => import("./pages/Tokens").then((m) => ({ Component: m.Tokens })),
              },
            ],
          },

          {
            path: "/",
            lazy: () => import("./pages/Home").then((m) => ({ Component: m.Home })),
          },
          {
            path: "/projects/:projectId",
            element: <ProjectLayout />,
            children: [
              {
                index: true,
                lazy: () => import("./pages/Reports").then((m) => ({ Component: m.Reports })),
              },
              {
                path: "issues/:issueId",
                lazy: () => import("./pages/Report").then((m) => ({ Component: m.Report })),
              },
              {
                element: <RequireModule module="features" />,
                children: [
                  {
                    path: "features",
                    lazy: () => import("./pages/Features").then((m) => ({ Component: m.Features })),
                  },
                  {
                    path: "features/:featureId",
                    lazy: () => import("./pages/Feature").then((m) => ({ Component: m.FeaturePage })),
                  },
                ],
              },
              {
                path: "settings",
                lazy: () => import("./pages/Settings").then((m) => ({ Component: m.Settings })),
              },
              {
                element: <RequireModule module="teams" />,
                children: [
                  {
                    path: "team",
                    lazy: () => import("./pages/Team").then((m) => ({ Component: m.Team })),
                  },
                ],
              },
            ],
          },
          // old deep links from before the inbox routes
          {
            path: "/issues/:id",
            lazy: () => import("./pages/LegacyIssue").then((m) => ({ Component: m.LegacyIssue })),
          },
        ],
      },
      { path: "*", element: <Navigate to="/" replace /> },
    ],
  },
];

export const router = createBrowserRouter(routes);
