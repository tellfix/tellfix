import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider, type RouteObject, useNavigation } from "react-router-dom";
import type { BackendModule, Project } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listProjectsMock = vi.fn<() => Promise<Project[]>>();

vi.mock("@hono/auth-js/react", () => ({
  authConfigManager: { setConfig: vi.fn() },
  useSession: () => ({ status: "authenticated", data: { user: { email: "alex@team.dev", name: "Alex" } } }),
}));

vi.mock("./lib/modules", () => {
  const all = new Set<BackendModule>(["billing", "teams", "tokens", "features", "triage", "integrations"]);
  return {
    EVERY_MODULE: [...all],
    ModulesContext: { Provider: ({ children }: { children: React.ReactNode }) => children },
    modulesFrom: () => all,
    useModules: () => ({ has: (m: BackendModule) => all.has(m), loaded: true, modules: all }),
  };
});

vi.mock("./lib/api", () => ({
  api: {
    getMe: () => Promise.resolve({}),
    listProjects: () => listProjectsMock(),
  },
  isAuthRedirect: () => false,
}));

vi.mock("./lib/logout", () => ({
  logout: vi.fn(),
}));

import { routes } from "./App";
import { ProjectLayout } from "./components/ProjectLayout";
import { RouteLoadingContext } from "./lib/route-loading";
import { useProject } from "./lib/useProject";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

beforeEach(() => {
  listProjectsMock.mockReset();
  listProjectsMock.mockResolvedValue([
    {
      id: "proj_1",
      name: "Tellfix",
      key: "pk_live_1",
      allowedOrigins: [],
      allowedApps: [],
      team: { id: "team_1", name: "Core", role: "owner" },
      createdAt: "2026-01-01T00:00:00Z",
      aiKey: false,
      issueCount: 2,
      featureRequestCount: 0,
    },
  ]);
});

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function collectLeafRoutes(nodes: RouteObject[], prefix = ""): Array<{ fullPath: string; route: RouteObject }> {
  return nodes.flatMap((node) => {
    const segment = node.path ?? "";
    const fullPath = segment.startsWith("/")
      ? segment
      : segment
        ? `${prefix.replace(/\/$/, "")}/${segment}`
        : prefix || (node.index ? `${prefix} (index)` : "");
    if (node.children?.length) {
      return collectLeafRoutes(node.children, segment ? fullPath : prefix);
    }
    return [{ fullPath: node.index ? `${prefix} (index)` : fullPath, route: node }];
  });
}

describe("App lazy routing", () => {
  it("defines all 15 page routes lazily and preserves the wildcard fallback", () => {
    const leaves = collectLeafRoutes(routes);
    const lazyPaths = leaves.filter((l) => typeof l.route.lazy === "function").map((l) => l.fullPath);

    expect(lazyPaths).toEqual([
      "/login",
      "/billing",
      "/billing/return",
      "/invite/:inviteId",
      "/teams/:teamId",
      "/cli",
      "/connect",
      "/account/tokens",
      "/",
      "/projects/:projectId (index)",
      "/projects/:projectId/issues/:issueId",
      "/projects/:projectId/features",
      "/projects/:projectId/features/:featureId",
      "/projects/:projectId/settings",
      "/projects/:projectId/team",
      "/issues/:id",
    ]);

    const wildcard = leaves.find((l) => l.fullPath === "/*");
    expect(wildcard?.route.element).toBeDefined();
    expect(routes[0]?.HydrateFallback).toBeDefined();
    expect(routes[0]?.errorElement).toBeDefined();
  });

  it("renders the motion-free HydrateFallback while an initial lazy route is loading", async () => {
    let resolveRoute!: (value: { Component: () => React.ReactElement }) => void;
    const pending = new Promise<{ Component: () => React.ReactElement }>((resolve) => {
      resolveRoute = resolve;
    });

    const testRouter = createMemoryRouter(
      [
        {
          HydrateFallback: routes[0]!.HydrateFallback,
          errorElement: routes[0]!.errorElement,
          children: [{ path: "/login", lazy: () => pending }],
        },
      ],
      { initialEntries: ["/login"] },
    );

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(createElement(RouterProvider, { router: testRouter }));
    });

    const loading = host.querySelector('[data-slot="loading"][role="status"]');
    expect(loading?.textContent).toBe("Loading…");

    await act(async () => {
      resolveRoute({ Component: () => createElement("div", { id: "loaded" }, "Login Ready") });
      await pending;
    });

    expect(host.querySelector("#loaded")?.textContent).toBe("Login Ready");
  });

  it("catches dynamic import failures in RouteError and renders a reload action", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const testRouter = createMemoryRouter(
        [
          {
            HydrateFallback: routes[0]!.HydrateFallback,
            errorElement: routes[0]!.errorElement,
            children: [
              {
                path: "/projects/proj_1/settings",
                lazy: () => Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/Settings-abc.js")),
              },
            ],
          },
        ],
        { initialEntries: ["/projects/proj_1/settings"] },
      );

      const host = document.body.appendChild(document.createElement("div"));
      const root = createRoot(host);
      roots.push(root);

      await act(async () => {
        root.render(createElement(RouterProvider, { router: testRouter }));
      });

      const alert = host.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain("new version of Tellfix");
      expect(alert?.querySelector("button")?.textContent).toBe("Reload");
    } finally {
      consoleError.mockRestore();
    }
  });

  it("keeps ProjectLayout mounted and shows Loading in main while navigating to a slow lazy child route", async () => {
    let resolveSettings!: (value: { Component: () => React.ReactElement }) => void;
    const pendingSettings = new Promise<{ Component: () => React.ReactElement }>((resolve) => {
      resolveSettings = resolve;
    });

    function TestRoot() {
      const navigation = useNavigation();
      return createElement(
        RouteLoadingContext.Provider,
        { value: navigation.state === "loading" },
        createElement(ProjectLayout),
      );
    }

    function ProjectTitle() {
      const { project } = useProject();
      return createElement("div", { id: "settings-loaded" }, `Settings for ${project?.name}`);
    }

    const testRouter = createMemoryRouter(
      [
        {
          path: "/projects/:projectId",
          element: createElement(TestRoot),
          children: [
            { index: true, element: createElement("div", { id: "reports-view" }, "Reports") },
            { path: "settings", lazy: () => pendingSettings },
          ],
        },
      ],
      { initialEntries: ["/projects/proj_1"] },
    );

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(createElement(RouterProvider, { router: testRouter }));
    });

    expect(host.querySelector("#reports-view")?.textContent).toBe("Reports");
    const sidebarBefore = host.querySelector("aside");
    expect(sidebarBefore).not.toBeNull();

    // Start navigating to the slow lazy Settings route
    let navPromise!: Promise<void>;
    await act(async () => {
      navPromise = testRouter.navigate("/projects/proj_1/settings");
    });

    // Sidebar stays mounted while main renders Loading
    expect(host.querySelector("aside")).toBe(sidebarBefore);
    expect(host.querySelector('main [data-slot="loading"][role="status"]')?.textContent).toBe("Loading…");

    // Resolve the lazy chunk and verify outlet context passes through
    await act(async () => {
      resolveSettings({ Component: ProjectTitle });
      await pendingSettings;
      await navPromise;
    });

    expect(host.querySelector("aside")).toBe(sidebarBefore);
    expect(host.querySelector("#settings-loaded")?.textContent).toBe("Settings for Tellfix");
  });
});
