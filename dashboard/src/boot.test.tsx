import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue, Project, ReceivedInvite, Team } from "@tellfix/shared";

const sessionState = vi.hoisted(() => ({
  status: "authenticated" as "loading" | "authenticated" | "unauthenticated",
  data: { user: { id: "u1", name: "Ada Lovelace", email: "ada@example.com" } } as unknown,
}));

vi.mock("@hono/auth-js/react", () => ({
  useSession: () => sessionState,
  signOut: vi.fn(async () => undefined),
  signIn: vi.fn(async () => undefined),
  authConfigManager: { setConfig: vi.fn() },
}));

import { appRoutes, preloadPages } from "./App";
import { TooltipProvider } from "./components/ui/tooltip";
import * as bootCache from "./lib/boot-cache";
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

const ISSUE_1: Issue = {
  id: "i1",
  projectId: "p1",
  createdAt: "2026-12-16T10:00:00.000Z",
  status: "new",
  priority: "high",
  kind: "bug",
  text: "Checkout button disabled after coupon",
  metadata: {
    url: "https://acme.example.com/checkout",
    title: "Checkout",
    viewport: { width: 1280, height: 720 },
    devicePixelRatio: 2,
    userAgent: "Chrome",
    language: "en-US",
    timezone: "UTC",
    consoleErrors: [],
    identity: { name: "Ada Lovelace", email: "ada@example.com" },
    fields: [],
  },
};

const INVITE_1: ReceivedInvite = {
  id: "inv1",
  teamId: "t2",
  teamName: "Invited Team",
  email: "ada@example.com",
  role: "member",
  invitedBy: "Grace Hopper",
  expiresAt: "2027-01-01T00:00:00.000Z",
};

const TEAM_1: Team = {
  id: "t1",
  name: "Acme",
  role: "owner",
  createdAt: "2026-07-01T00:00:00.000Z",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function stubLocation(pathname: string): { href: string; pathname: string } {
  const loc = { href: `http://localhost${pathname}`, pathname };
  Object.defineProperty(window, "location", { value: loc, writable: true, configurable: true });
  return loc;
}

async function flush(ticks = 6) {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function bootAt(initialEntry: string) {
  const router = createMemoryRouter(appRoutes, { initialEntries: [initialEntry] });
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

// Pages are lazy chunks: have them all in hand, so a test's few ticks go to
// the requests under test rather than to importing page modules.
beforeAll(() => preloadPages());

beforeEach(() => {
  clearBootCache();
  localStorage.clear();
  sessionState.status = "authenticated";
  sessionState.data = { user: { id: "u1", name: "Ada Lovelace", email: "ada@example.com" } };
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

describe("dashboard boot parallelization", () => {
  it("redirects unauthenticated deep links to /login with state.from intact and no hard window.location redirect", async () => {
    const loc = stubLocation("/projects/p1");
    sessionState.status = "unauthenticated";
    sessionState.data = null;

    const requested: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input), "http://localhost");
        requested.push(url.pathname);
        if (url.pathname === "/api/sign-in-options") {
          return jsonResponse({ email: "link", google: true });
        }
        return jsonResponse({ error: "Unauthorized" }, 401);
      }),
    );

    const { router } = await bootAt("/projects/p1?tab=open");

    expect(loc.href).toBe("http://localhost/projects/p1");
    expect(router.state.location.pathname).toBe("/login");
    expect(router.state.location.state).toMatchObject({
      from: { pathname: "/projects/p1", search: "?tab=open" },
    });
    // Speculative prefetches fired without tripping hard window.location redirects
    expect(requested).toContain("/api/me");
    expect(requested).toContain("/api/projects");
  });

  it("shows PendingInvites for unpaid invited users on / without calling /api/projects or redirecting to /billing", async () => {
    const loc = stubLocation("/");
    const requested: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input), "http://localhost");
        requested.push(url.pathname);
        if (url.pathname === "/api/me") {
          return jsonResponse({ id: "u1", modules: ["teams", "triage", "features", "billing"] });
        }
        if (url.pathname === "/api/invites") {
          return jsonResponse([INVITE_1]);
        }
        if (url.pathname === "/api/projects" || url.pathname === "/api/teams") {
          return jsonResponse({ error: "Subscription required" }, 402);
        }
        return jsonResponse([]);
      }),
    );

    const { host } = await bootAt("/");

    expect(host.textContent).toContain("Invited Team");
    expect(requested).toContain("/api/invites");
    expect(requested).not.toContain("/api/projects");
    expect(requested).not.toContain("/api/teams");
    expect(loc.href).toBe("http://localhost/");
  });

  it("hides gated routes and ignores speculative 404 prefetch responses when teams and triage modules are disabled", async () => {
    const requested: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input), "http://localhost");
        requested.push(url.pathname);
        if (url.pathname === "/api/me") {
          return jsonResponse({ id: "u1", modules: ["features"] });
        }
        if (url.pathname === "/api/invites") {
          return jsonResponse({ error: "Not found" }, 404);
        }
        if (url.pathname === "/api/projects") {
          return jsonResponse([PROJECT_1]);
        }
        if (url.pathname === "/api/projects/p1/issues") {
          return jsonResponse([ISSUE_1]);
        }
        return jsonResponse([]);
      }),
    );

    const { host, router } = await bootAt("/");

    expect(router.state.location.pathname).toBe("/projects/p1");
    expect(host.textContent).toContain("Checkout button disabled after coupon");
    // Team nav item and triage tabs are hidden when teams & triage modules are disabled
    expect(host.querySelector('a[href="/projects/p1/team"]')).toBeNull();
    expect(requested).not.toContain("/api/teams");
    // Only the initial speculative /api/invites 404 occurred; Home skipped calling it again
    expect(requested.filter((p) => p === "/api/invites")).toHaveLength(1);
  });

  it("issues exactly one GET /api/projects when / redirects into ProjectLayout (regression)", async () => {
    const requested: string[] = [];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input), "http://localhost");
        requested.push(url.pathname);
        if (url.pathname === "/api/me") {
          return jsonResponse({ id: "u1", modules: ["teams", "triage", "features", "billing"] });
        }
        if (url.pathname === "/api/invites") return jsonResponse([]);
        if (url.pathname === "/api/projects") return jsonResponse([PROJECT_1]);
        if (url.pathname === "/api/teams") return jsonResponse([TEAM_1]);
        if (url.pathname === "/api/projects/p1/issues") return jsonResponse([ISSUE_1]);
        return jsonResponse([]);
      }),
    );

    const { host, router } = await bootAt("/");

    expect(router.state.location.pathname).toBe("/projects/p1");
    expect(host.textContent).toContain("Checkout button disabled after coupon");
    expect(requested.filter((p) => p === "/api/projects")).toHaveLength(1);
    expect(requested.filter((p) => p === "/api/me")).toHaveLength(1);
    expect(requested.filter((p) => p === "/api/projects/p1/issues")).toHaveLength(1);
  });

  it("shows the projects when the prefetch lands between ProjectLayout's first render and its effect", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input), "http://localhost");
        if (url.pathname === "/api/me") {
          return jsonResponse({ id: "u1", modules: ["teams", "triage", "features"] });
        }
        if (url.pathname === "/api/projects") return jsonResponse([PROJECT_1]);
        if (url.pathname === "/api/projects/p1/issues") return jsonResponse([ISSUE_1]);
        return jsonResponse([]);
      }),
    );
    // The first render reads the cache before the list is in; by the time
    // its effect runs, it is.
    const real = bootCache.cachedProjects;
    let calls = 0;
    vi.spyOn(bootCache, "cachedProjects").mockImplementation((now?: number) => {
      calls += 1;
      return calls === 1 ? null : real(now);
    });

    const { host } = await bootAt("/projects/p1");

    expect(calls).toBeGreaterThan(0);
    expect(host.textContent).toContain("Checkout button disabled after coupon");
  });

  it("displays ProjectLayout error UI when /api/projects returns 500", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input), "http://localhost");
        if (url.pathname === "/api/me") {
          return jsonResponse({ id: "u1", modules: ["teams", "triage", "features"] });
        }
        if (url.pathname === "/api/projects") {
          return jsonResponse({ error: "Projects backend unavailable" }, 500);
        }
        return jsonResponse([]);
      }),
    );

    const { host } = await bootAt("/projects/p1");

    expect(host.textContent).toContain("Projects backend unavailable");
    expect(host.textContent).toContain("Back to projects");
  });

  it("displays Reports error UI when /api/projects/:id/issues returns 500", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input), "http://localhost");
        if (url.pathname === "/api/me") {
          return jsonResponse({ id: "u1", modules: ["teams", "triage", "features"] });
        }
        if (url.pathname === "/api/projects") return jsonResponse([PROJECT_1]);
        if (url.pathname === "/api/projects/p1/issues") {
          return jsonResponse({ error: "Reports query failed" }, 500);
        }
        return jsonResponse([]);
      }),
    );

    const { host } = await bootAt("/projects/p1");

    expect(host.textContent).toContain("Reports query failed");
  });

  it("never prefetches paywalled endpoints on public or non-paywalled routes", async () => {
    const nonPaywalledRoutes = [
      "/login",
      "/billing",
      "/billing/return",
      "/invite/inv1",
      "/teams/t1",
      "/cli",
      "/connect",
      "/account/tokens",
    ];

    for (const path of nonPaywalledRoutes) {
      clearBootCache();
      const requested: string[] = [];
      sessionState.status = path === "/login" ? "unauthenticated" : "authenticated";

      vi.stubGlobal(
        "fetch",
        vi.fn(async (input: string | URL) => {
          const url = new URL(String(input), "http://localhost");
          requested.push(url.pathname);
          if (url.pathname === "/api/me") {
            return jsonResponse({ id: "u1", modules: ["teams", "billing", "tokens"] });
          }
          if (url.pathname === "/api/sign-in-options") {
            return jsonResponse({ email: "link", google: true });
          }
          if (url.pathname === "/api/invites/inv1") {
            return jsonResponse(INVITE_1);
          }
          return jsonResponse([]);
        }),
      );

      const { router } = await bootAt(path);
      expect(router).toBeDefined();
      expect(requested.some((p) => p.startsWith("/api/projects") || p.startsWith("/api/issues"))).toBe(false);

      act(() => {
        for (const r of roots.splice(0)) r.unmount();
      });
    }
  });

  it("preserves Reports history state on row click so browser Back returns to the opened row", async () => {
    const issue2: Issue = { ...ISSUE_1, id: "i2", text: "Second report in list" };
    const issueListRequests: string[] = [];
    vi.stubGlobal("CSS", { escape: (s: string) => s });
    if (!HTMLElement.prototype.scrollIntoView) {
      Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
        value: () => undefined,
        configurable: true,
        writable: true,
      });
    }
    vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => undefined);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input), "http://localhost");
        if (url.pathname === "/api/me") {
          return jsonResponse({ id: "u1", modules: ["teams", "triage", "features"] });
        }
        if (url.pathname === "/api/projects") return jsonResponse([PROJECT_1]);
        if (url.pathname === "/api/projects/p1/issues") {
          if (!url.searchParams.has("duplicateOf")) issueListRequests.push(url.pathname);
          return jsonResponse(url.searchParams.has("duplicateOf") ? [] : [ISSUE_1, issue2]);
        }
        if (url.pathname === "/api/issues/i2") return jsonResponse(issue2);
        if (url.pathname === "/api/issues/i2/events") return jsonResponse([]);
        return jsonResponse([]);
      }),
    );

    const { host, router } = await bootAt("/projects/p1");
    expect(issueListRequests).toHaveLength(1);

    const secondLink = host.querySelector<HTMLAnchorElement>('li[data-issue="i2"] a[data-row]');
    expect(secondLink).not.toBeNull();

    await act(async () => {
      secondLink?.click();
    });
    await flush();

    expect(router.state.location.pathname).toBe("/projects/p1/issues/i2");
    // Clicking a row must not re-trigger the Reports loader while leaving the page.
    expect(issueListRequests).toHaveLength(1);

    await act(async () => {
      await router.navigate(-1);
    });
    await flush();

    expect(router.state.location.pathname).toBe("/projects/p1");
    expect(router.state.location.state).toEqual({ tab: "inbox", from: "i2" });
    const returnedLink = host.querySelector<HTMLAnchorElement>('li[data-issue="i2"] a[data-row]');
    expect(document.activeElement).toBe(returnedLink);
  });
});
