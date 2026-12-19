import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { BillingState } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sessionMock = { data: { user: { email: "dev@tellfix.io", name: "Dev User" } } };
const logoutMock = vi.fn().mockResolvedValue(undefined);
const getBillingStateMock = vi.fn<() => Promise<BillingState>>();
const startCheckoutMock = vi.fn();
const openBillingPortalMock = vi.fn<() => Promise<{ portalUrl: string }>>();
const setSpendCapMock = vi.fn<(cents: number | null) => Promise<{ spendCapCents: number | null }>>();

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
    setSpendCap: setSpendCapMock,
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
  setSpendCapMock.mockReset();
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
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [initialEntry] },
        createElement(Billing),
      ),
    );
    await Promise.resolve();
  });
  return host;
}

describe("Billing page", () => {
  it("offers Starter, Team and Agency to new subscribers, with each tier's caps and overage", async () => {
    getBillingStateMock.mockResolvedValue({
      subscription: null,
      trial: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: false,
    });
    const host = await renderBilling();

    expect(host.textContent).toContain("Choose a plan");
    expect(host.textContent).toContain("Unlimited seats, every integration, MCP and CLI on every plan.");
    expect(host.textContent).toContain("We never drop your users");
    expect(host.textContent).toContain("Cancel any time.");
    expect(host.textContent).not.toMatch(/money-back|60-day|free plan/i);
    expect(host.textContent).not.toContain("Update payment method");
    const buttons = Array.from(host.querySelectorAll("button")).map((b) => b.textContent);
    expect(buttons).toEqual(expect.arrayContaining(["Choose Starter", "Choose Team", "Choose Agency"]));
    expect(buttons).not.toContain("Choose Founding");
    expect(host.textContent).toContain("3 projects1,000 reports a month, then $0.05 each12 months of history");
    expect(host.textContent).toContain("15 projects5,000 reports a month, then $0.04 each24 months of history");
    expect(host.textContent).toContain("50 projects15,000 reports a month, then $0.03 each");
    expect(host.textContent).toContain("White-label widget (coming soon)");
    expect(host.textContent).toContain("MCP server, CLI & agent install");
  });

  it("shows plain-language payment-failed copy and portal action for on_hold subscriptions", async () => {
    getBillingStateMock.mockResolvedValue({
      subscription: {
        plan: "pro",
        period: "annual",
        status: "on_hold",
        ticketsPerPeriod: 1_000,
        ticketsUsed: 0,
        projectsUsed: 1,
        projectLimit: null,
        overageCentsPerTicket: 5,
        spendCapCents: null,
        currentPeriodStart: "2026-12-01T00:00:00.000Z",
        currentPeriodEnd: null,
        hasAccess: false,
      },
      trial: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: false,
    });
    openBillingPortalMock.mockResolvedValue({ portalUrl: "https://test.dodopayments.com/portal/sess_on_hold" });
    const host = await renderBilling();

    expect(host.textContent).toContain("Your payment didn't go through");
    expect(host.textContent).toContain("Your last payment did not go through.");
    expect(host.textContent).toContain("Update your payment method");
    expect(host.textContent).toContain("your projects and history are untouched");
    expect(host.textContent).not.toContain("on_hold");
    expect(host.textContent).not.toContain("continue using");

    const portalBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Update payment method"),
    );
    expect(portalBtn).toBeDefined();
    await act(async () => {
      portalBtn?.click();
      await Promise.resolve();
    });
    expect(openBillingPortalMock).toHaveBeenCalledTimes(1);
  });

  it("shows Complimentary access without comped jargon for exempt accounts", async () => {
    getBillingStateMock.mockResolvedValue({ subscription: null, trial: null, exempt: true, coveredByTeam: false, hasAccess: true });
    const host = await renderBilling();

    expect(host.textContent).toContain("Complimentary access");
    expect(host.textContent?.toLowerCase()).not.toContain("comped");
  });

  it("renders active monthly plan, usage count over allowance without unbilled dollar amount, and portal button", async () => {
    getBillingStateMock.mockResolvedValue({
      trial: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: true,
      subscription: {
        plan: "pro",
        period: "monthly",
        status: "active",
        ticketsPerPeriod: 1_000,
        ticketsUsed: 1_140,
        projectsUsed: 1,
        projectLimit: null,
        overageCentsPerTicket: 5,
        spendCapCents: null,
        currentPeriodStart: "2026-12-15T00:00:00.000Z",
        currentPeriodEnd: "2027-01-15T00:00:00.000Z",
        hasAccess: true,
      },
    });
    openBillingPortalMock.mockResolvedValue({ portalUrl: "https://test.dodopayments.com/portal/sess_1" });

    const host = await renderBilling();
    expect(host.textContent).toContain("dev@tellfix.io");
    expect(host.textContent).toContain("Projects");
    expect(host.textContent).toContain("Log out");
    expect(host.textContent).toContain("Founding · Monthly");
    expect(host.textContent).toContain("Your launch price and unlimited projects stay locked");
    expect(host.textContent).toContain("each report past it costs $0.05");
    expect(host.textContent).toContain("Unlimited on your plan.");
    expect(host.textContent).toContain("No cap: every report past your allowance is billed.");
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
        projectsUsed: 1,
        projectLimit: null,
        overageCentsPerTicket: 5,
        spendCapCents: null,
        currentPeriodStart: "2026-12-15T00:00:00.000Z",
        currentPeriodEnd: "2027-12-15T00:00:00.000Z",
        hasAccess: true,
      },
      trial: null,
    });

    const host = await renderBilling();
    expect(host.textContent).toContain("Founding · Annual");
    expect(host.textContent).toContain("$190 / year · Current period ends Dec 15, 2027 · Active");
    expect(host.textContent).toContain("4,200 / 12,000 tickets");
    expect(host.textContent).toContain("7,800 tickets remaining");
    expect(host.textContent).not.toContain("per extra ticket");
  });

  it("shows covered-by-team status instead of plan picker for team members", async () => {
    getBillingStateMock.mockResolvedValue({
      subscription: null,
      trial: null,
      exempt: false,
      coveredByTeam: true,
      hasAccess: true,
    });

    const host = await renderBilling();
    expect(host.textContent).toContain("Covered by your team");
    expect(host.textContent).toContain("Back to your projects");
    expect(host.textContent).not.toContain("Choose a plan");
    expect(host.textContent).not.toContain("Manage billing & cancel");
  });

  it("shows an error alert when opening the portal fails", async () => {
    getBillingStateMock.mockResolvedValue({
      trial: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: true,
      subscription: {
        plan: "pro",
        period: "monthly",
        status: "active",
        ticketsPerPeriod: 1_000,
        ticketsUsed: 50,
        projectsUsed: 1,
        projectLimit: null,
        overageCentsPerTicket: 5,
        spendCapCents: null,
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
  it("nudges a Starter subscriber past 3 projects toward Team, without blocking anything", async () => {
    getBillingStateMock.mockResolvedValue({
      trial: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: true,
      subscription: {
        plan: "starter",
        period: "monthly",
        status: "active",
        ticketsPerPeriod: 1_000,
        ticketsUsed: 10,
        projectsUsed: 5,
        projectLimit: 3,
        overageCentsPerTicket: 5,
        spendCapCents: 2_000,
        currentPeriodStart: "2026-12-15T00:00:00.000Z",
        currentPeriodEnd: "2027-01-15T00:00:00.000Z",
        hasAccess: true,
      },
    });
    const host = await renderBilling();
    expect(host.textContent).toContain("Starter · Monthly");
    expect(host.textContent).not.toContain("launch price");
    expect(host.textContent).toContain("5 / 3 projects");
    expect(host.textContent).toContain(
      "You have 5 projects; Starter includes 3. Everything keeps working and no report is ever blocked. Move to Team for up to 15.",
    );
    expect(host.textContent).toContain("Overage stops being billed at $20 a month.");
    expect((host.querySelector("input") as HTMLInputElement).value).toBe("20");
  });

  it("saves a spend cap typed in dollars", async () => {
    getBillingStateMock.mockResolvedValue({
      trial: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: true,
      subscription: {
        plan: "team",
        period: "monthly",
        status: "active",
        ticketsPerPeriod: 5_000,
        ticketsUsed: 10,
        projectsUsed: 2,
        projectLimit: 15,
        overageCentsPerTicket: 4,
        spendCapCents: null,
        currentPeriodStart: "2026-12-15T00:00:00.000Z",
        currentPeriodEnd: "2027-01-15T00:00:00.000Z",
        hasAccess: true,
      },
    });
    setSpendCapMock.mockResolvedValue({ spendCapCents: 3_550 });
    const host = await renderBilling();
    const input = host.querySelector("input") as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "35.50");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      host.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(setSpendCapMock).toHaveBeenCalledWith(3_550);
    expect(host.textContent).toContain("Overage stops being billed at $35.50 a month.");
  });
});
