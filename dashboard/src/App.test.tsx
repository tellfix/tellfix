import { act, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, type RouteObject } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@tellfix/shared";

vi.mock("@hono/auth-js/react", () => ({
  useSession: () => ({ status: "authenticated", data: { user: { id: "u1", name: "Ada", email: "ada@example.com" } } }),
  signOut: vi.fn(async () => undefined),
  signIn: vi.fn(async () => undefined),
  authConfigManager: { setConfig: vi.fn() },
}));

import { appRoutes } from "./App";
import { TooltipProvider } from "./components/ui/tooltip";
import { clearBootCache } from "./lib/boot-cache";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const realLocation = window.location;

const PROJECT_1: Project = {
  id: "p1",
  name: "Acme Web",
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
  issueCount: 1,
  featureRequestCount: 0,
  team: { id: "t1", name: "Acme", role: "owner" },
  createdAt: "2026-07-01T00:00:00.000Z",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

/** Records every request path; answers the few the shell needs. */
function stubApi(): string[] {
  const requested: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = new URL(String(input), "http://localhost");
      requested.push(url.pathname);
      if (url.pathname === "/api/me") return jsonResponse({ id: "u1", modules: ["teams", "triage", "features"] });
      if (url.pathname === "/api/projects") return jsonResponse([PROJECT_1]);
      return jsonResponse([]);
    }),
  );
  return requested;
}

interface Leaf {
  path: string;
  route: RouteObject;
}

function leaves(routes: RouteObject[], prefix = ""): Leaf[] {
  return routes.flatMap((route) => {
    const path = !route.path
      ? prefix
      : route.path.startsWith("/")
        ? route.path
        : `${prefix.replace(/\/$/, "")}/${route.path}`;
    if (route.children?.length) return leaves(route.children, path);
    return [{ path: route.index ? `${path} (index)` : path, route }];
  });
}

/** The app's routes with each page's code swapped for `load`. */
function withPages(load: () => Promise<ComponentType>, routes: RouteObject[] = appRoutes): RouteObject[] {
  return routes.map((route) => {
    const copy = { ...route } as RouteObject;
    if (route.lazy) copy.lazy = () => load().then((Component) => ({ Component }));
    if (route.children) copy.children = withPages(load, route.children);
    return copy;
  });
}

async function flush(ticks = 6) {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function render(routes: RouteObject[], at: string) {
  const router = createMemoryRouter(routes, { initialEntries: [at] });
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(
      <TooltipProvider>
        <RouterProvider router={router} />
      </TooltipProvider>,
    );
  });
  await flush();
  return { host, router };
}

function stubReload() {
  const reload = vi.fn();
  Object.defineProperty(window, "location", {
    value: { href: "http://localhost/projects/p1", pathname: "/projects/p1", reload },
    writable: true,
    configurable: true,
  });
  return reload;
}

beforeEach(() => {
  clearBootCache();
  localStorage.clear();
  sessionStorage.clear();
});

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  clearBootCache();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.defineProperty(window, "location", { value: realLocation, writable: true, configurable: true });
  document.body.innerHTML = "";
});

describe("lazy page routes", () => {
  it("loads every page's code on demand, keeping the catch-all eager", () => {
    const all = leaves(appRoutes);
    const lazy = all.filter((l) => typeof l.route.lazy === "function");
    expect(lazy.map((l) => l.path)).toEqual([
      "/login (index)",
      "/install",
      "/install/ios",
      "/install/android",
      "/install/react-native",
      "/install/expo",
      "/install/flutter",
      "/share/:token",
      "/p/:slug/features",
      "/billing",
      "/billing/return",
      "/invite/:inviteId",
      "/join/:token",
      "/teams/:teamId",
      "/cli",
      "/connect",
      "/account/tokens",
      "/",
      "/projects/:projectId (index)",
      "/projects/:projectId/issues/:issueId",
      "/projects/:projectId/analytics",
      "/projects/:projectId/features",
      "/projects/:projectId/features/:featureId",
      "/projects/:projectId/settings",
      "/projects/:projectId/team",
      "/issues/:id",
    ]);
    for (const { route } of lazy) {
      expect(route.element).toBeUndefined();
      expect(route.Component).toBeUndefined();
    }
    expect(all.find((l) => l.path === "/*")?.route.element).toBeDefined();
  });

  it("links to the Flutter guide without requiring a session", async () => {
    const requested = stubApi();
    await import("./pages/Install");
    const { host, router } = await render(appRoutes, "/install");
    expect(host.querySelector('a[href="/install/flutter"]')).not.toBeNull();
    await act(async () => {
      await router.navigate("/install/flutter");
    });
    expect(host.textContent).toContain("TellfixScope");
    expect(host.textContent).toContain("TellfixMask");
    expect(host.textContent).toContain("RECORD_AUDIO");
    expect(requested).toEqual([]);
  });

  it.each(["react-native", "expo"])("offers a public %s guide for development builds", async (platform) => {
    const requested = stubApi();
    await import("./pages/Install");
    const { host, router } = await render(appRoutes, "/install");
    expect(host.querySelector(`a[href="/install/${platform}"]`)).not.toBeNull();
    await act(async () => {
      await router.navigate(`/install/${platform}`);
    });
    expect(host.textContent).toContain("Expo Go");
    expect(host.textContent).toContain("Tellfix.start");
    expect(host.textContent).toContain(platform === "expo" ? "voiceNotes" : "install-expo-modules");
    expect(requested).toEqual([]);
  });

  it("links to Android installation without requiring a project or session", async () => {
    const requested = stubApi();
    await import("./pages/Install");
    const { host, router } = await render(appRoutes, "/install");
    expect(host.querySelector('a[href="/install/android"]')).not.toBeNull();
    await act(async () => {
      await router.navigate("/install/android");
    });
    expect(host.textContent).toContain("Tellfix.start");
    expect(host.textContent).toContain("tellfix-compose");
    expect(host.textContent).toContain("RECORD_AUDIO");
    expect(requested).toEqual([]);
  });

  it("links to iOS installation without requiring a project or session", async () => {
    const requested = stubApi();
    await import("./pages/Install");
    const { host, router } = await render(appRoutes, "/install");
    expect(host.querySelector('a[href="/install/ios"]')).not.toBeNull();
    await act(async () => {
      await router.navigate("/install/ios");
    });
    expect(host.textContent).toContain("Tellfix.start");
    expect(host.textContent).toContain("NSMicrophoneUsageDescription");
    expect(requested).toEqual([]);
  });

  it("starts the page's data requests while its code is still on the way", async () => {
    const requested = stubApi();
    let arrive!: (page: ComponentType) => void;
    const code = new Promise<ComponentType>((resolve) => {
      arrive = resolve;
    });

    const { host } = await render(
      withPages(() => code),
      "/projects/p1/issues/i1",
    );

    // the first screen waits on the code, the requests don't
    expect(host.textContent).toContain("Loading…");
    expect(requested).toContain("/api/me");
    expect(requested).toContain("/api/projects");
    expect(requested).toContain("/api/issues/i1");

    await act(async () => {
      arrive(() => <p>Report page</p>);
      await code;
    });
    await flush();
    expect(host.textContent).toContain("Report page");
  });

  it("reloads once when a page's code is gone after a deploy", async () => {
    stubApi();
    const reload = stubReload();
    const { host } = await render(
      withPages(() =>
        Promise.reject(new TypeError("Failed to fetch dynamically imported module: /assets/Reports-abc.js")),
      ),
      "/projects/p1",
    );

    expect(reload).toHaveBeenCalled();
    expect(Number(sessionStorage.getItem("tellfix:chunk-reload"))).toBeGreaterThan(0);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Loading…");
  });

  it("shows the error screen with a reload when the reload didn't fix it", async () => {
    stubApi();
    const reload = stubReload();
    sessionStorage.setItem("tellfix:chunk-reload", String(Date.now()));
    const { host } = await render(
      withPages(() => Promise.reject(new Error("Unable to preload CSS for /assets/Report-abc.css"))),
      "/projects/p1",
    );

    expect(reload).not.toHaveBeenCalled();
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("A new version of Tellfix may be available.");
    // inside the project's own navigation, not a blank page
    expect(host.querySelector("main [role='alert']")).toBe(alert);

    const button = [...(alert?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Reload page");
    act(() => button?.click());
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
