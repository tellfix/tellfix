import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import type { BackendModule, BillingState, Project } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let enabledModules = new Set<BackendModule>();
const listProjectsMock = vi.fn<() => Promise<Project[]>>();
const getBillingStateMock = vi.fn<() => Promise<BillingState>>();

vi.mock("@hono/auth-js/react", () => ({
  useSession: () => ({ data: { user: { email: "alex@team.dev", name: "Alex" } } }),
}));

vi.mock("../lib/modules", () => ({
  useModules: () => ({
    has: (m: BackendModule) => enabledModules.has(m),
    loaded: true,
    modules: enabledModules,
  }),
}));

vi.mock("../lib/logout", () => ({
  logout: vi.fn(),
}));

vi.mock("../lib/api", () => ({
  api: {
    listProjects: () => listProjectsMock(),
    getBillingState: () => getBillingStateMock(),
  },
  isAuthRedirect: () => false,
}));

import { ProjectLayout } from "./ProjectLayout";
import { UserMenu } from "./UserMenu";
import { clearBootCache } from "../lib/boot-cache";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  enabledModules = new Set();
  listProjectsMock.mockReset();
  getBillingStateMock.mockReset();
  getBillingStateMock.mockResolvedValue({
    subscription: null,
    trial: null,
    exempt: false,
    coveredByTeam: false,
    hasAccess: false,
  });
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
      emailCapture: "off",
      nameCapture: false,
      sendReceiptEmail: false,
      sendResolutionEmail: false,
      replyToEmail: null,
      showFixedNotice: false,
      resolutionMessage: null,
      teamAlertEmails: [],
      issueCount: 0,
      featureRequestCount: 0,
    },
  ]);
});

const roots: Root[] = [];
afterEach(() => {
  // ProjectLayout keeps the project list it loaded for a few seconds
  clearBootCache();
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

describe("Billing navigation links", () => {
  it("shows Billing in UserMenu when billing module is enabled and hides it when disabled", async () => {
    const openMenu = async () => {
      const host = document.body.appendChild(document.createElement("div"));
      const root = createRoot(host);
      roots.push(root);
      await act(async () => {
        root.render(createElement(MemoryRouter, null, createElement(UserMenu)));
      });
      const trigger = host.querySelector('button[data-slot="dropdown-menu-trigger"]') as HTMLButtonElement | null;
      await act(async () => {
        trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
    };

    enabledModules = new Set(["billing", "tokens"]);
    await openMenu();
    expect(document.body.querySelector('a[href="/billing"]')?.textContent).toContain("Billing");

    act(() => roots.splice(0).forEach((r) => r.unmount()));
    document.body.innerHTML = "";

    enabledModules = new Set(["tokens"]);
    await openMenu();
    expect(document.body.querySelector('a[href="/billing"]')).toBeNull();
  });

  it("shows Billing in ProjectLayout mobile header when billing module is enabled and hides it when disabled", async () => {
    const mountLayout = async () => {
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
      return host;
    };

    enabledModules = new Set(["billing"]);
    const hostWithBilling = await mountLayout();
    const mobileHeaderWith = hostWithBilling.querySelector("header");
    expect(mobileHeaderWith?.querySelector('a[href="/billing"]')?.textContent).toBe("Billing");

    act(() => roots.splice(0).forEach((r) => r.unmount()));
    document.body.innerHTML = "";

    enabledModules = new Set(["teams"]);
    const hostWithoutBilling = await mountLayout();
    const mobileHeaderWithout = hostWithoutBilling.querySelector("header");
    expect(mobileHeaderWithout?.querySelector('a[href="/billing"]')).toBeNull();
  });

  it("shows a compact trial days-remaining link to /billing in the mobile header for active trials only", async () => {
    const mountLayout = async () => {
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
        await Promise.resolve();
      });
      return host;
    };

    enabledModules = new Set(["billing"]);
    getBillingStateMock.mockResolvedValue({
      subscription: null,
      trial: {
        status: "active",
        startedAt: "2026-12-10T00:00:00.000Z",
        endsAt: "2026-12-24T00:00:00.000Z",
        totalDays: 14,
        daysRemaining: 6,
      },
      exempt: false,
      coveredByTeam: false,
      hasAccess: true,
    });
    const host = await mountLayout();
    const billingLinks = Array.from(host.querySelectorAll('header a[href="/billing"]')).map((a) => a.textContent);
    expect(billingLinks).toContain("6 days left");

    act(() => roots.splice(0).forEach((r) => r.unmount()));
    document.body.innerHTML = "";

    // Exempt users do not see the trial link even if a trial record existed.
    getBillingStateMock.mockResolvedValue({
      subscription: null,
      trial: {
        status: "active",
        startedAt: "2026-12-10T00:00:00.000Z",
        endsAt: "2026-12-24T00:00:00.000Z",
        totalDays: 14,
        daysRemaining: 6,
      },
      exempt: true,
      coveredByTeam: false,
      hasAccess: true,
    });
    const exemptHost = await mountLayout();
    const exemptLinks = Array.from(exemptHost.querySelectorAll('header a[href="/billing"]')).map((a) => a.textContent);
    expect(exemptLinks).not.toContain("6 days left");
  });
});
