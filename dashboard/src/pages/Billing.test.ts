import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import type { BillingState } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sessionMock = { data: { user: { email: "dev@tellfix.io", name: "Dev User" } } };
const logoutMock = vi.fn().mockResolvedValue(undefined);
const getBillingStateMock = vi.fn<() => Promise<BillingState>>();
const startCheckoutMock = vi.fn();
const openBillingPortalMock = vi.fn<() => Promise<{ portalUrl: string }>>();

vi.mock("@hono/auth-js/react", () => ({
  useSession: () => sessionMock,
}));

vi.mock("../lib/logout", () => ({
  logout: logoutMock,
}));

vi.mock("../lib/analytics", () => ({
  track: vi.fn(),
}));

vi.mock("../lib/api", () => ({
  api: {
    getBillingState: getBillingStateMock,
    startCheckout: startCheckoutMock,
    openBillingPortal: openBillingPortalMock,
  },
  isAuthRedirect: () => false,
}));

const { Billing } = await import("./Billing");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

beforeEach(() => {
  logoutMock.mockClear();
  getBillingStateMock.mockReset();
  startCheckoutMock.mockReset();
  openBillingPortalMock.mockReset();
});

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  sessionStorage.clear();
});

async function renderBilling(initialEntry = "/billing") {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [initialEntry] }, createElement(Billing)));
    await Promise.resolve();
  });
  return host;
}

function findLogOutButton(host: HTMLElement): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Log out");
}

function hasProjectsLink(host: HTMLElement): boolean {
  return Array.from(host.querySelectorAll("header a")).some(
    (a) => a.textContent?.trim() === "Projects" && a.getAttribute("href") === "/",
  );
}

function hasWordmarkLink(host: HTMLElement): boolean {
  return Array.from(host.querySelectorAll("header a")).some(
    (a) => a.textContent?.trim() === "tellfix" && a.getAttribute("href") === "/",
  );
}

describe("Billing page", () => {
  it("shows single-plan pitch copy for new subscribers without unbilled overage pricing", async () => {
    getBillingStateMock.mockResolvedValue({
      subscription: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: false,
    });
    const host = await renderBilling();

    expect(host.textContent).toContain("dev@tellfix.io");
    expect(host.querySelector("header")?.textContent).toContain("tellfix");
    expect(hasWordmarkLink(host)).toBe(false);
    expect(hasProjectsLink(host)).toBe(false);
    const logOutBtn = findLogOutButton(host);
    expect(logOutBtn).toBeDefined();
    expect(host.textContent).toContain("Choose a plan");
    expect(host.textContent).toContain("Unlimited projects, seats and pageviews included.");
    expect(host.textContent).toContain("We never drop your users");
    expect(host.textContent).not.toContain("on both plans");
    expect(host.textContent).not.toContain("$0.05");
    expect(host.textContent).not.toContain("per extra ticket");
    expect(host.textContent).not.toContain("Update payment method");

    await act(async () => {
      logOutBtn?.click();
      await Promise.resolve();
    });
    expect(logoutMock).toHaveBeenCalledTimes(1);
  });

  it("shows account header with email and Log out while loading without Projects link", async () => {
    getBillingStateMock.mockImplementation(() => new Promise(() => {}));
    const host = await renderBilling();

    expect(host.textContent).toContain("dev@tellfix.io");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Loading");
    expect(hasWordmarkLink(host)).toBe(false);
    expect(hasProjectsLink(host)).toBe(false);
    const logOutBtn = findLogOutButton(host);
    expect(logOutBtn).toBeDefined();
    await act(async () => {
      logOutBtn?.click();
      await Promise.resolve();
    });
    expect(logoutMock).toHaveBeenCalledTimes(1);
  });

  it("shows account header with email and Log out when loading billing state fails", async () => {
    getBillingStateMock.mockRejectedValue(new Error("Network down"));
    const host = await renderBilling();

    expect(host.textContent).toContain("dev@tellfix.io");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Network down");
    expect(hasWordmarkLink(host)).toBe(false);
    expect(hasProjectsLink(host)).toBe(false);
    const logOutBtn = findLogOutButton(host);
    expect(logOutBtn).toBeDefined();
    await act(async () => {
      logOutBtn?.click();
      await Promise.resolve();
    });
    expect(logoutMock).toHaveBeenCalledTimes(1);
  });

  it("shows account header with email and Log out during auto-checkout without Projects link", async () => {
    getBillingStateMock.mockResolvedValue({
      subscription: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: false,
    });
    startCheckoutMock.mockImplementation(() => new Promise(() => {}));
    const host = await renderBilling("/billing?plan=pro&period=annual");

    expect(host.textContent).toContain("dev@tellfix.io");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Taking you to checkout for Pro");
    expect(hasWordmarkLink(host)).toBe(false);
    expect(hasProjectsLink(host)).toBe(false);
    expect(findLogOutButton(host)).toBeDefined();
  });

  it("shows plain-language payment-failed copy and portal action for on_hold subscriptions", async () => {
    getBillingStateMock.mockResolvedValue({
      subscription: {
        plan: "pro",
        period: "annual",
        status: "on_hold",
        ticketsPerPeriod: 1_000,
        ticketsUsed: 0,
        currentPeriodStart: "2026-12-01T00:00:00.000Z",
        currentPeriodEnd: null,
        hasAccess: false,
      },
      exempt: false,
      coveredByTeam: false,
      hasAccess: false,
    });
    openBillingPortalMock.mockResolvedValue({ portalUrl: "https://test.dodopayments.com/portal/sess_on_hold" });
    const host = await renderBilling();

    expect(host.textContent).toContain("dev@tellfix.io");
    expect(hasWordmarkLink(host)).toBe(false);
    expect(hasProjectsLink(host)).toBe(false);
    const logOutBtn = findLogOutButton(host);
    expect(logOutBtn).toBeDefined();
    expect(host.textContent).toContain("Your payment didn't go through");
    expect(host.textContent).toContain("Your last payment did not go through.");
    expect(host.textContent).toContain("Update your payment method");
    expect(host.textContent).toContain("your projects and history are untouched");
    expect(host.textContent).not.toContain("on_hold");
    expect(host.textContent).not.toContain("continue using");
    expect(host.textContent).not.toContain("$0.05");
    expect(host.textContent).not.toContain("per extra ticket");

    const portalBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Update payment method"),
    );
    expect(portalBtn).toBeDefined();
    await act(async () => {
      portalBtn?.click();
      await Promise.resolve();
    });
    expect(openBillingPortalMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      logOutBtn?.click();
      await Promise.resolve();
    });
    expect(logoutMock).toHaveBeenCalledTimes(1);
  });

  it("shows account header with email and Log out for cancelled lapsed subscriptions without Projects link", async () => {
    getBillingStateMock.mockResolvedValue({
      subscription: {
        plan: "pro",
        period: "monthly",
        status: "cancelled",
        ticketsPerPeriod: 1_000,
        ticketsUsed: 0,
        currentPeriodStart: "2026-11-01T00:00:00.000Z",
        currentPeriodEnd: "2026-12-01T00:00:00.000Z",
        hasAccess: false,
      },
      exempt: false,
      coveredByTeam: false,
      hasAccess: false,
    });
    const host = await renderBilling();

    expect(host.textContent).toContain("dev@tellfix.io");
    expect(hasWordmarkLink(host)).toBe(false);
    expect(hasProjectsLink(host)).toBe(false);
    expect(findLogOutButton(host)).toBeDefined();
  });

  it("shows Complimentary access without comped jargon for exempt accounts", async () => {
    getBillingStateMock.mockResolvedValue({ subscription: null, exempt: true, coveredByTeam: false, hasAccess: true });
    const host = await renderBilling();

    expect(host.textContent).toContain("dev@tellfix.io");
    expect(hasWordmarkLink(host)).toBe(true);
    expect(hasProjectsLink(host)).toBe(true);
    expect(findLogOutButton(host)).toBeDefined();
    expect(host.textContent).toContain("Complimentary access");
    expect(host.textContent?.toLowerCase()).not.toContain("comped");
  });

  it("renders active monthly plan, usage count over allowance without unbilled dollar amount, and portal button", async () => {
    getBillingStateMock.mockResolvedValue({
      exempt: false,
      coveredByTeam: false,
      hasAccess: true,
      subscription: {
        plan: "pro",
        period: "monthly",
        status: "active",
        ticketsPerPeriod: 1_000,
        ticketsUsed: 1_140,
        currentPeriodStart: "2026-12-15T00:00:00.000Z",
        currentPeriodEnd: "2027-01-15T00:00:00.000Z",
        hasAccess: true,
      },
    });
    openBillingPortalMock.mockResolvedValue({ portalUrl: "https://test.dodopayments.com/portal/sess_1" });

    const host = await renderBilling();
    expect(host.textContent).toContain("dev@tellfix.io");
    expect(hasWordmarkLink(host)).toBe(true);
    expect(hasProjectsLink(host)).toBe(true);
    expect(host.textContent).toContain("Log out");
    expect(host.textContent).toContain("Pro · Monthly");
    expect(host.textContent).toContain("$19 / month · Current period ends Jan 15, 2027 · Active");
    expect(host.textContent).toContain("1,140 / 1,000 tickets");
    expect(host.textContent).toContain("Dec 15 – Jan 15");
    expect(host.textContent).toContain("140 tickets over allowance");
    expect(host.textContent).not.toContain("Estimated overage");
    expect(host.textContent).not.toContain("$7.00");
    expect(host.textContent).not.toContain("switch plans");

    const bar = host.querySelector('[role="progressbar"]');
    expect(bar?.getAttribute("aria-valuemax")).toBe("1000");
    expect(bar?.getAttribute("aria-valuenow")).toBe("1140");

    const portalBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Manage billing & cancel"),
    );
    expect(portalBtn).toBeDefined();
    await act(async () => {
      portalBtn?.click();
      await Promise.resolve();
    });
    expect(openBillingPortalMock).toHaveBeenCalledTimes(1);
  });

  it("renders annual subscriber usage within 12,000-ticket allowance", async () => {
    getBillingStateMock.mockResolvedValue({
      exempt: false,
      coveredByTeam: false,
      hasAccess: true,
      subscription: {
        plan: "pro",
        period: "annual",
        status: "active",
        ticketsPerPeriod: 12_000,
        ticketsUsed: 4_200,
        currentPeriodStart: "2026-12-15T00:00:00.000Z",
        currentPeriodEnd: "2027-12-15T00:00:00.000Z",
        hasAccess: true,
      },
    });

    const host = await renderBilling();
    expect(host.textContent).toContain("Pro · Annual");
    expect(host.textContent).toContain("$190 / year · Current period ends Dec 15, 2027 · Active");
    expect(host.textContent).toContain("4,200 / 12,000 tickets");
    expect(host.textContent).toContain("7,800 tickets remaining");
    expect(host.textContent).not.toContain("per extra ticket");
  });

  it("shows covered-by-team status instead of plan picker for team members", async () => {
    getBillingStateMock.mockResolvedValue({
      subscription: null,
      exempt: false,
      coveredByTeam: true,
      hasAccess: true,
    });

    const host = await renderBilling();
    expect(host.textContent).toContain("dev@tellfix.io");
    expect(hasWordmarkLink(host)).toBe(true);
    expect(hasProjectsLink(host)).toBe(true);
    expect(findLogOutButton(host)).toBeDefined();
    expect(host.textContent).toContain("Covered by your team");
    expect(host.textContent).toContain("Back to your projects");
    expect(host.textContent).not.toContain("Choose a plan");
    expect(host.textContent).not.toContain("Manage billing & cancel");
  });

  it("shows an error alert when opening the portal fails", async () => {
    getBillingStateMock.mockResolvedValue({
      exempt: false,
      coveredByTeam: false,
      hasAccess: true,
      subscription: {
        plan: "pro",
        period: "monthly",
        status: "active",
        ticketsPerPeriod: 1_000,
        ticketsUsed: 50,
        currentPeriodStart: "2026-12-15T00:00:00.000Z",
        currentPeriodEnd: "2027-01-15T00:00:00.000Z",
        hasAccess: true,
      },
    });
    openBillingPortalMock.mockRejectedValue(new Error("Could not open billing portal"));

    const host = await renderBilling();
    const portalBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Manage billing & cancel"),
    );
    await act(async () => {
      portalBtn?.click();
      await Promise.resolve();
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not open billing portal");
  });
});
