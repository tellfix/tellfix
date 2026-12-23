import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import type { BackendModule, Project } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let enabledModules = new Set<BackendModule>(["tokens", "billing"]);
let mockUser: { email?: string; name?: string } | undefined = { email: "maya@acme.dev", name: "Maya Lin" };
let mockSupportUrl: string | null = "https://tellfix.app/support";
const listProjectsMock = vi.fn<() => Promise<Project[]>>();
const logoutMock = vi.fn<() => Promise<void>>();

vi.mock("../lib/support", () => ({
  get SUPPORT_URL() {
    return mockSupportUrl;
  },
}));

vi.mock("@hono/auth-js/react", () => ({
  useSession: () => ({ data: mockUser ? { user: mockUser } : null }),
}));

vi.mock("../lib/modules", () => ({
  useModules: () => ({
    has: (m: BackendModule) => enabledModules.has(m),
    loaded: true,
    modules: enabledModules,
  }),
}));

vi.mock("../lib/logout", () => ({
  logout: () => logoutMock(),
}));

vi.mock("../lib/api", () => ({
  api: {
    listProjects: () => listProjectsMock(),
    // ProjectLayout's trial card: never answers here.
    getBillingState: () => new Promise(() => {}),
  },
  isAuthRedirect: () => false,
}));

import { ProjectLayout } from "./ProjectLayout";
import { UserMenu } from "./UserMenu";
import { clearBootCache } from "../lib/boot-cache";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

beforeEach(() => {
  enabledModules = new Set(["tokens", "billing"]);
  mockUser = { email: "maya@acme.dev", name: "Maya Lin" };
  mockSupportUrl = "https://tellfix.app/support";
  logoutMock.mockReset();
  listProjectsMock.mockReset();
  listProjectsMock.mockResolvedValue([
    {
      id: "proj_1",
      name: "Acme Store",
      key: "pk_live_1",
      allowedOrigins: [],
      allowedApps: [],
      team: { id: "team_1", name: "Core", role: "owner" },
      createdAt: "2026-01-01T00:00:00Z",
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
      issueCount: 12,
      featureRequestCount: 0,
    },
  ]);
});

afterEach(() => {
  // ProjectLayout keeps the project list it loaded for a few seconds
  clearBootCache();
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

async function openTrigger(trigger: HTMLButtonElement | null) {
  expect(trigger).not.toBeNull();
  await act(async () => {
    trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

describe("UserMenu", () => {
  it("renders a compact avatar trigger that opens below with identity, API tokens, and Log out", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(UserMenu, { compact: true })));
    });

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Account menu"]');
    expect(trigger?.textContent).toBe("M");
    expect(trigger?.textContent).not.toContain("Maya Lin");
    // the initial has no fill of its own, so the trigger's hover fill shows
    expect(trigger?.querySelector("span")?.className.split(" ")).toContain("bg-transparent");
    expect(trigger?.className).toContain("hover:bg-interactive-hover");

    await openTrigger(trigger);

    const content = document.body.querySelector('[data-slot="dropdown-menu-content"]');
    expect(content?.getAttribute("data-side")).toBe("bottom");
    expect(content?.textContent).toContain("Maya Lin");
    expect(content?.textContent).toContain("maya@acme.dev");
    expect(content?.querySelector('a[href="/account/tokens"]')?.textContent).toContain("API tokens");

    const items = [...document.body.querySelectorAll('[role="menuitem"]')];
    expect(items.some((el) => el.textContent?.includes("Log out"))).toBe(true);
  });

  it("keeps the desktop sidebar variant opening to the right with Log out", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(UserMenu)));
    });

    const trigger = host.querySelector<HTMLButtonElement>('button[data-slot="dropdown-menu-trigger"]');
    expect(trigger?.getAttribute("aria-label")).toBeNull();
    expect(trigger?.textContent).toContain("Maya Lin");
    expect(trigger?.textContent).toContain("Account menu");

    await openTrigger(trigger);

    const content = document.body.querySelector('[data-slot="dropdown-menu-content"]');
    expect(content?.getAttribute("data-side")).toBe("right");
    const items = [...document.body.querySelectorAll('[role="menuitem"]')];
    expect(items.some((el) => el.textContent?.includes("Log out"))).toBe(true);
  });

  it("replaces the bare mobile sign-out button in ProjectLayout with the compact UserMenu", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ["/projects/proj_1"] },
          createElement(
            Routes,
            null,
            createElement(
              Route,
              { path: "/projects/:projectId", element: createElement(ProjectLayout) },
              createElement(Route, { index: true, element: createElement("div", null, "Reports") }),
            ),
          ),
        ),
      );
    });

    const header = host.querySelector("header");
    expect(header).not.toBeNull();
    expect(header?.querySelector('button[aria-label="Sign out"]')).toBeNull();

    const trigger = header?.querySelector<HTMLButtonElement>('button[aria-label="Account menu"]') ?? null;
    await openTrigger(trigger);

    const content = document.body.querySelector('[data-slot="dropdown-menu-content"]');
    expect(content?.getAttribute("data-side")).toBe("bottom");
    expect(content?.textContent).toContain("Maya Lin");
    expect(content?.querySelector('a[href="/account/tokens"]')?.textContent).toContain("API tokens");
    expect(content?.textContent).toContain("Log out");
  });

  it("derives the desktop trigger name from visible user text and falls back to Account menu when no name exists", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(UserMenu)));
    });

    const trigger = host.querySelector<HTMLButtonElement>('button[data-slot="dropdown-menu-trigger"]');
    expect(trigger?.getAttribute("aria-label")).toBeNull();
    const accessibleText = [...(trigger?.children ?? [])]
      .filter((el) => el.getAttribute("aria-hidden") !== "true")
      .map((el) => el.textContent ?? "")
      .join(" ")
      .trim();
    expect(accessibleText).toMatch(/^Maya Lin/);
    expect(accessibleText).toContain("Account menu");
    expect(trigger?.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");

    mockUser = {};
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(UserMenu)));
    });
    expect(trigger?.getAttribute("aria-label")).toBe("Account menu");
  });

  it("renders external support links in UserMenu and ProjectLayout when SUPPORT_URL is set", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ["/projects/proj_1"] },
          createElement(
            Routes,
            null,
            createElement(
              Route,
              { path: "/projects/:projectId", element: createElement(ProjectLayout) },
              createElement(Route, { index: true, element: createElement("div", null, "Reports") }),
            ),
          ),
        ),
      );
    });

    const sidebarSupport = host.querySelector<HTMLAnchorElement>('aside a[href="https://tellfix.app/support"]');
    expect(sidebarSupport?.textContent).toContain("Help & support");
    expect(sidebarSupport?.getAttribute("target")).toBe("_blank");

    const mobileSupport = host.querySelector<HTMLAnchorElement>('header a[href="https://tellfix.app/support"]');
    expect(mobileSupport?.textContent?.trim()).toBe("Support");
    expect(mobileSupport?.getAttribute("target")).toBe("_blank");

    const trigger = host.querySelector<HTMLButtonElement>('aside button[data-slot="dropdown-menu-trigger"]');
    await openTrigger(trigger);

    const content = document.body.querySelector('[data-slot="dropdown-menu-content"]');
    const menuSupport = content?.querySelector<HTMLAnchorElement>('a[href="https://tellfix.app/support"]');
    expect(menuSupport?.textContent).toContain("Help & support");
    expect(menuSupport?.getAttribute("target")).toBe("_blank");
  });

  it("omits support links in UserMenu and ProjectLayout when SUPPORT_URL is null", async () => {
    mockSupportUrl = null;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ["/projects/proj_1"] },
          createElement(
            Routes,
            null,
            createElement(
              Route,
              { path: "/projects/:projectId", element: createElement(ProjectLayout) },
              createElement(Route, { index: true, element: createElement("div", null, "Reports") }),
            ),
          ),
        ),
      );
    });

    expect(host.querySelector('aside a[target="_blank"]')).toBeNull();
    expect(host.querySelector('header a[target="_blank"]')).toBeNull();

    const trigger = host.querySelector<HTMLButtonElement>('aside button[data-slot="dropdown-menu-trigger"]');
    await openTrigger(trigger);

    const content = document.body.querySelector('[data-slot="dropdown-menu-content"]');
    expect(content?.querySelector('a[target="_blank"]')).toBeNull();
  });
});
