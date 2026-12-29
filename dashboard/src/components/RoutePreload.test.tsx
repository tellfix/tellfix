import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, MemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackendModule, BillingState, Project, ReceivedInvite } from "@tellfix/shared";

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

import { appRoutes } from "../App";
import { clearBootCache } from "../lib/boot-cache";
import { clearPreloadCache, type PageKey, pages } from "../lib/route-preload";
import { TrialCard } from "./TrialCard";
import { TooltipProvider } from "./ui/tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const originalConnectionDescriptor = Object.getOwnPropertyDescriptor(navigator, "connection");
const originalRequestIdleCallback = window.requestIdleCallback;
const originalCancelIdleCallback = window.cancelIdleCallback;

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
  portalEnabled: false,
  portalSlug: null,
  portalShowDeclined: false,
  portalAllowSubmissions: false,
  portalAllowComments: false,
  replyToEmail: null,
  showFixedNotice: false,
  resolutionMessage: null,
  teamAlertEmails: [],
  issueCount: 1,
  featureRequestCount: 2,
  team: { id: "t1", name: "Acme", role: "owner" },
  createdAt: "2026-07-01T00:00:00.000Z",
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

const TRIAL_BILLING: BillingState = {
  exempt: false,
  coveredByTeam: false,
  hasAccess: true,
  trial: {
    status: "active",
    startedAt: "2026-12-10T00:00:00.000Z",
    endsAt: "2026-12-24T00:00:00.000Z",
    totalDays: 14,
    daysRemaining: 7,
  },
  subscription: null,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function setConnection(value: { saveData?: boolean; effectiveType?: string } | undefined) {
  Object.defineProperty(navigator, "connection", {
    value,
    configurable: true,
    writable: true,
  });
}

function restoreConnection() {
  if (originalConnectionDescriptor) {
    Object.defineProperty(navigator, "connection", originalConnectionDescriptor);
  } else {
    Reflect.deleteProperty(navigator, "connection");
  }
}

async function flush(ticks = 6) {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

async function waitFor(check: () => boolean, maxAttempts = 80) {
  for (let i = 0; i < maxAttempts; i++) {
    if (check()) return;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
  }
}

function firePointerEnter(el: Element | null) {
  el?.dispatchEvent(new Event("pointerover", { bubbles: true }));
}

function fireFocus(el: HTMLElement | null) {
  el?.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
}

function stubIdleCallbacks() {
  const callbacks = new Map<number, IdleRequestCallback>();
  let nextId = 1;
  Object.defineProperty(window, "requestIdleCallback", {
    value: vi.fn((cb: IdleRequestCallback) => {
      const id = nextId++;
      callbacks.set(id, cb);
      return id;
    }),
    configurable: true,
    writable: true,
  });
  Object.defineProperty(window, "cancelIdleCallback", {
    value: vi.fn((id: number) => {
      callbacks.delete(id);
    }),
    configurable: true,
    writable: true,
  });
  return {
    runAll: () => {
      for (const [id, cb] of callbacks) {
        callbacks.delete(id);
        cb({ didTimeout: false, timeRemaining: () => 50 });
      }
    },
    pendingCount: () => callbacks.size,
  };
}

function spyAllPages() {
  const spies = {} as Record<PageKey, ReturnType<typeof vi.spyOn>>;
  for (const key of Object.keys(pages) as PageKey[]) {
    spies[key] = vi.spyOn(pages, key);
  }
  return spies;
}

function stubApi(modules: BackendModule[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL) => {
      const url = new URL(String(input), "http://localhost");
      if (url.pathname === "/api/me") return jsonResponse({ id: "u1", modules });
      if (url.pathname === "/api/sign-in-options") return jsonResponse({ email: "link", google: true });
      if (url.pathname === "/api/projects") return jsonResponse([PROJECT_1]);
      if (url.pathname === "/api/projects/p1/issues") return jsonResponse([]);
      if (url.pathname === "/api/billing/state") return jsonResponse(TRIAL_BILLING);
      if (url.pathname === "/api/invites/inv1") return jsonResponse(INVITE_1);
      if (url.pathname === "/api/shares/tok1") return jsonResponse({ error: "Not found" }, 404);
      return jsonResponse([]);
    }),
  );
}

async function mountApp(initialEntry: string) {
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

beforeEach(() => {
  clearBootCache();
  clearPreloadCache();
  localStorage.clear();
  setConnection(undefined);
  sessionState.status = "authenticated";
  sessionState.data = { user: { id: "u1", name: "Ada Lovelace", email: "ada@example.com" } };
});

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  clearBootCache();
  clearPreloadCache();
  restoreConnection();
  Object.defineProperty(window, "requestIdleCallback", {
    value: originalRequestIdleCallback,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(window, "cancelIdleCallback", {
    value: originalCancelIdleCallback,
    configurable: true,
    writable: true,
  });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("route idle and intent preloading", () => {
  it("triggers zero speculative idle preloads on public and narrow entry routes", async () => {
    const routes: Array<{ path: string; page: PageKey; authed: boolean }> = [
      { path: "/login", page: "Login", authed: false },
      { path: "/share/tok1", page: "SharedReport", authed: false },
      { path: "/p/acme/features", page: "PublicPortal", authed: false },
      { path: "/invite/inv1", page: "Invite", authed: true },
      { path: "/cli", page: "CliLogin", authed: true },
      { path: "/connect", page: "Connect", authed: true },
      { path: "/billing/return", page: "BillingReturn", authed: true },
    ];

    for (const entry of routes) {
      clearBootCache();
      clearPreloadCache();
      sessionState.status = entry.authed ? "authenticated" : "unauthenticated";
      sessionState.data = entry.authed ? { user: { id: "u1", name: "Ada", email: "ada@example.com" } } : null;
      const idle = stubIdleCallbacks();
      const spies = spyAllPages();
      stubApi(["teams", "triage", "features", "billing", "tokens"]);

      await mountApp(entry.path);
      expect(idle.pendingCount()).toBe(0);
      idle.runAll();

      for (const key of Object.keys(pages) as PageKey[]) {
        if (key === entry.page) {
          expect(spies[key]).toHaveBeenCalledTimes(1);
        } else {
          expect(spies[key]).not.toHaveBeenCalled();
        }
      }

      act(() => {
        for (const r of roots.splice(0)) r.unmount();
      });
      vi.restoreAllMocks();
    }
  });

  it("idle-preloads only the Reports pages and, with the module on, the Features pages inside ProjectLayout", async () => {
    const idle = stubIdleCallbacks();
    const spies = spyAllPages();
    stubApi(["teams", "triage", "features", "billing", "tokens"]);

    const { host } = await mountApp("/projects/p1");
    await waitFor(() => host.querySelector("aside nav") !== null);
    expect(idle.pendingCount()).toBe(1);
    // Before idle fires, only the active Reports route has been requested.
    expect(spies.Reports).toHaveBeenCalledTimes(1);
    expect(spies.Report).not.toHaveBeenCalled();
    expect(spies.Features).not.toHaveBeenCalled();

    idle.runAll();

    // Reports was called once by the route lazy loader and once by preloadPage (cached thereafter).
    expect(spies.Reports).toHaveBeenCalledTimes(2);
    expect(spies.Report).toHaveBeenCalledTimes(1);
    expect(spies.Features).toHaveBeenCalledTimes(1);
    expect(spies.Feature).toHaveBeenCalledTimes(1);

    // Secondary and public routes remain unloaded during idle.
    for (const excluded of [
      "Settings",
      "Team",
      "Billing",
      "Tokens",
      "Login",
      "SharedReport",
      "Invite",
      "CliLogin",
      "Connect",
      "BillingReturn",
      "PublicPortal",
      "Home",
      "LegacyIssue",
    ] as PageKey[]) {
      expect(spies[excluded]).not.toHaveBeenCalled();
    }
  });

  it("omits Features from idle preloading when the features module is disabled", async () => {
    const idle = stubIdleCallbacks();
    const spies = spyAllPages();
    stubApi(["teams", "triage", "billing", "tokens"]);

    const { host } = await mountApp("/projects/p1");
    await waitFor(() => host.querySelector("aside nav") !== null);
    idle.runAll();

    expect(spies.Report).toHaveBeenCalledTimes(1);
    expect(spies.Features).not.toHaveBeenCalled();
    expect(spies.Feature).not.toHaveBeenCalled();
    expect(spies.Settings).not.toHaveBeenCalled();
  });

  it("preloads Settings, Team, Billing, and Tokens once on hover or focus across navigation surfaces", async () => {
    const idle = stubIdleCallbacks();
    const spies = spyAllPages();
    stubApi(["teams", "triage", "features", "billing", "tokens"]);

    const { host } = await mountApp("/projects/p1");
    await waitFor(() => host.querySelector("aside nav") !== null);
    idle.runAll();

    // Desktop NavItem: Settings (pointerenter + focus deduplicated to 1 load)
    const desktopSettings = host.querySelector<HTMLAnchorElement>('aside nav a[href="/projects/p1/settings"]');
    expect(desktopSettings).not.toBeNull();
    act(() => {
      firePointerEnter(desktopSettings);
      fireFocus(desktopSettings);
    });
    expect(spies.Settings).toHaveBeenCalledTimes(1);

    // MobileTab: Team (focus) and Billing (pointerenter)
    const mobileTeam = host.querySelector<HTMLAnchorElement>('header nav a[href="/projects/p1/team"]');
    const mobileBilling = host.querySelector<HTMLAnchorElement>('header nav a[href="/billing"]');
    expect(mobileTeam).not.toBeNull();
    expect(mobileBilling).not.toBeNull();
    act(() => {
      fireFocus(mobileTeam);
      firePointerEnter(mobileBilling);
    });
    expect(spies.Team).toHaveBeenCalledTimes(1);
    expect(spies.Billing).toHaveBeenCalledTimes(1);

    // UserMenu: open dropdown and hover/focus API tokens
    const trigger = host.querySelector<HTMLButtonElement>('aside button[data-slot="dropdown-menu-trigger"]');
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const tokensLink = document.body.querySelector<HTMLAnchorElement>(
      '[data-slot="dropdown-menu-content"] a[href="/account/tokens"]',
    );
    expect(tokensLink).not.toBeNull();
    act(() => {
      firePointerEnter(tokensLink);
      fireFocus(tokensLink);
    });
    expect(spies.Tokens).toHaveBeenCalledTimes(1);
  });

  it("preloads Billing on TrialCard link hover or focus", async () => {
    const billingSpy = vi.spyOn(pages, "Billing").mockResolvedValue({} as Awaited<ReturnType<typeof pages.Billing>>);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <TrialCard
            trial={{
              status: "active",
              startedAt: "2026-12-10T00:00:00.000Z",
              endsAt: "2026-12-24T00:00:00.000Z",
              totalDays: 14,
              daysRemaining: 7,
            }}
          />
        </MemoryRouter>,
      );
    });

    const link = host.querySelector<HTMLAnchorElement>('a[href="/billing"]');
    expect(link).not.toBeNull();
    act(() => {
      fireFocus(link);
      firePointerEnter(link);
    });
    expect(billingSpy).toHaveBeenCalledTimes(1);
  });

  it("suppresses idle and intent preloads under saveData/2g while click navigation still renders the route", async () => {
    setConnection({ saveData: true, effectiveType: "2g" });
    const idle = stubIdleCallbacks();
    const spies = spyAllPages();
    stubApi(["teams", "triage", "features", "billing", "tokens"]);

    const { host, router } = await mountApp("/projects/p1");
    await waitFor(() => host.querySelector("aside nav") !== null);
    expect(idle.pendingCount()).toBe(0);
    idle.runAll();

    expect(spies.Report).not.toHaveBeenCalled();
    expect(spies.Features).not.toHaveBeenCalled();

    const settingsLink = host.querySelector<HTMLAnchorElement>('aside nav a[href="/projects/p1/settings"]');
    expect(settingsLink).not.toBeNull();
    act(() => {
      firePointerEnter(settingsLink);
      fireFocus(settingsLink);
    });
    expect(spies.Settings).not.toHaveBeenCalled();

    // Clicking the link still loads and renders Settings normally.
    await act(async () => {
      settingsLink?.click();
    });
    await waitFor(() => router.state.location.pathname === "/projects/p1/settings");

    expect(router.state.location.pathname).toBe("/projects/p1/settings");
    expect(spies.Settings).toHaveBeenCalledTimes(1);
  });
});
