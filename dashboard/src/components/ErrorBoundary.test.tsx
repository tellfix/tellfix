import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, useParams } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@tellfix/shared";

import { api } from "../lib/api";
import { ALL_MODULES, ModulesContext } from "../lib/modules";
import { ErrorBoundary, RouteErrorFallback } from "./ErrorBoundary";
import { ProjectLayout } from "./ProjectLayout";
import { clearBootCache } from "../lib/boot-cache";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockSupportUrl: string | null = "https://tellfix.app/support";

vi.mock("../lib/support", () => ({
  get SUPPORT_URL() {
    return mockSupportUrl;
  },
}));

vi.mock("@hono/auth-js/react", () => ({
  authConfigManager: { setConfig: () => {} },
  signOut: vi.fn(),
  useSession: () => ({
    data: { user: { name: "Alex Rivera", email: "alex@acme.io" } },
    status: "authenticated",
  }),
}));

const TEST_MODULES = new Set(ALL_MODULES);
const roots: Root[] = [];

afterEach(() => {
  mockSupportUrl = "https://tellfix.app/support";
  // ProjectLayout keeps the project list it loaded for a few seconds
  clearBootCache();
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function Crasher({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw new Error("Render boom");
  return <p>Healthy content</p>;
}

function makeProject(): Project {
  return {
    id: "p1",
    name: "Web App",
    key: "pk_p1",
    allowedOrigins: [],
    allowedApps: [],
    aiKey: false,
    emailCapture: "off",
    nameCapture: false,
    sendReceiptEmail: false,
    sendResolutionEmail: false,
    replyToEmail: null,
    showFixedNotice: false,
    resolutionMessage: null,
    teamAlertEmails: [],
    portalEnabled: false,
    portalSlug: null,
    portalShowDeclined: false,
    portalAllowSubmissions: false,
    portalAllowComments: false,
    team: { id: "t1", name: "Core", role: "owner" },
    createdAt: "2026-07-01T00:00:00.000Z",
  };
}

function HealthySettings() {
  return <p>Settings loaded</p>;
}

describe("ErrorBoundary and RouteErrorFallback", () => {
  it("catches root render errors and recovers when Try again is clicked", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    let fail = true;
    function ToggleCrash() {
      return <Crasher shouldThrow={fail} />;
    }

    act(() => {
      root.render(
        <ErrorBoundary>
          <ToggleCrash />
        </ErrorBoundary>,
      );
    });

    const alert = host.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Something went wrong");
    expect(alert?.textContent).toContain("Render boom");

    const buttons = [...host.querySelectorAll("button")];
    const retry = buttons.find((b) => b.textContent?.trim() === "Try again");
    const reload = buttons.find((b) => b.textContent?.trim() === "Reload page");
    expect(retry).toBeDefined();
    expect(reload).toBeDefined();

    expect(host.querySelectorAll('a[href="/"]')).toHaveLength(1);
    const homeLink = host.querySelector<HTMLAnchorElement>('a[href="/"]');
    expect(homeLink?.textContent?.trim()).toBe("Go to projects");
    const supportLink = host.querySelector<HTMLAnchorElement>('a[href="https://tellfix.app/support"]');
    expect(supportLink?.textContent?.trim()).toBe("Contact support");
    expect(supportLink?.getAttribute("target")).toBe("_blank");

    fail = false;
    act(() => {
      retry?.click();
    });

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Healthy content");
  });

  it("renders RouteErrorFallback inside ProjectLayout while keeping the sidebar functional", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(api, "listProjects").mockResolvedValue([makeProject()]);

    let fail = true;
    function CrashingReports() {
      return <Crasher shouldThrow={fail} />;
    }

    const router = createMemoryRouter(
      [
        {
          path: "/projects/:projectId",
          element: <ProjectLayout />,
          errorElement: <RouteErrorFallback />,
          children: [
            {
              errorElement: <RouteErrorFallback variant="section" />,
              children: [
                { index: true, element: <CrashingReports /> },
                { path: "settings", element: <HealthySettings /> },
              ],
            },
          ],
        },
      ],
      { initialEntries: ["/projects/p1"] },
    );

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(
        <ModulesContext value={TEST_MODULES}>
          <RouterProvider router={router} />
        </ModulesContext>,
      );
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Nested errorElement renders the alert while the ProjectLayout sidebar stays mounted.
    const alert = host.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Render boom");
    const aside = host.querySelector("aside");
    expect(aside).not.toBeNull();
    const settingsLink = [...(aside?.querySelectorAll("a") ?? [])].find(
      (a) => a.getAttribute("href") === "/projects/p1/settings",
    );
    expect(settingsLink).toBeDefined();

    // Navigating via the sidebar recovers immediately to a healthy sibling route.
    await act(async () => {
      settingsLink?.click();
    });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Settings loaded");

    // Going back to the crashing route and clicking Try again recovers once fixed.
    await act(async () => {
      await router.navigate("/projects/p1");
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Render boom");

    fail = false;
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Try again");
    await act(async () => {
      retry?.click();
    });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Healthy content");
  });

  it("clears a layout-level route error when moving to another project", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    function CrashOnA() {
      return <Crasher shouldThrow={useParams().projectId === "A"} />;
    }
    const router = createMemoryRouter(
      [{ path: "/projects/:projectId", element: <CrashOnA />, errorElement: <RouteErrorFallback /> }],
      { initialEntries: ["/projects/A"] },
    );
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    await act(async () => {
      root.render(<RouterProvider router={router} />);
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Render boom");

    await act(async () => {
      await router.navigate("/projects/B");
    });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Healthy content");
  });

  it("keeps the location's state and hash when Try again reloads the route", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let fail = true;
    function CrashingReport() {
      return <Crasher shouldThrow={fail} />;
    }
    const queue = { items: [{ id: "i1", projectId: "p1" }] };
    const router = createMemoryRouter(
      [
        {
          path: "/projects/:projectId/issues/:issueId",
          element: <CrashingReport />,
          errorElement: <RouteErrorFallback />,
        },
      ],
      {
        initialEntries: [
          { pathname: "/projects/p1/issues/i1", search: "?tab=done", hash: "#replay", state: { queue } },
        ],
      },
    );
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    await act(async () => {
      root.render(<RouterProvider router={router} />);
    });

    fail = false;
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Try again");
    await act(async () => {
      retry?.click();
    });
    expect(host.textContent).toContain("Healthy content");
    expect(router.state.location.search).toBe("?tab=done");
    expect(router.state.location.hash).toBe("#replay");
    expect(router.state.location.state).toEqual({ queue });
  });

  it("hides the support link when VITE_SUPPORT_URL is unset while keeping the home link", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mockSupportUrl = null;
    const router = createMemoryRouter(
      [{ path: "/projects/:projectId", element: <Crasher shouldThrow />, errorElement: <RouteErrorFallback /> }],
      { initialEntries: ["/projects/p1"] },
    );

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    await act(async () => {
      root.render(<RouterProvider router={router} />);
    });

    expect(host.querySelector('a[href="/"]')?.textContent?.trim()).toBe("Go to projects");
    expect(host.querySelector('a[target="_blank"]')).toBeNull();
  });

  it("navigates to projects when Go to projects is clicked in RouteErrorFallback", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const router = createMemoryRouter(
      [
        { path: "/", element: <p>Projects home</p> },
        {
          path: "/projects/:projectId",
          element: <Crasher shouldThrow />,
          errorElement: <RouteErrorFallback />,
        },
      ],
      { initialEntries: ["/projects/p1"] },
    );
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(<RouterProvider router={router} />);
    });

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Render boom");
    const projectsLinks = host.querySelectorAll<HTMLAnchorElement>('a[href="/"]');
    expect(projectsLinks).toHaveLength(1);
    expect(projectsLinks[0]?.textContent?.trim()).toBe("Go to projects");

    await act(async () => {
      projectsLinks[0]?.click();
    });

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Projects home");
  });

  it("offers a single way home when a chunk still fails after reloading", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    function ChunkFailure(): never {
      throw new Error("Failed to fetch dynamically imported module");
    }
    const router = createMemoryRouter(
      [{ path: "/projects/:projectId", element: <ChunkFailure />, errorElement: <RouteErrorFallback /> }],
      { initialEntries: ["/projects/p1"] },
    );
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    sessionStorage.setItem("tellfix:chunk-reload", String(Date.now()));
    try {
      await act(async () => {
        root.render(<RouterProvider router={router} />);
      });
      const links = host.querySelectorAll('a[href="/"]');
      expect(links).toHaveLength(1);
      expect(links[0]?.textContent?.trim()).toBe("Go to projects");
    } finally {
      sessionStorage.removeItem("tellfix:chunk-reload");
    }
  });
});
