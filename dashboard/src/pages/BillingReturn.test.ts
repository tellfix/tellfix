import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import type { BillingState } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sessionMock = { data: { user: { email: "dev@tellfix.io", name: "Dev User" } } };
let mockSupportUrl: string | null = "https://tellfix.app/support";
const logoutMock = vi.fn().mockResolvedValue(undefined);
const getBillingStateMock = vi.fn<() => Promise<BillingState>>();

vi.mock("../lib/support", () => ({
  get SUPPORT_URL() {
    return mockSupportUrl;
  },
}));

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
  },
}));

const { BillingReturn } = await import("./BillingReturn");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

beforeEach(() => {
  mockSupportUrl = "https://tellfix.app/support";
  logoutMock.mockClear();
  getBillingStateMock.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

async function renderReturn(initialEntry = "/billing/return") {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [initialEntry] }, createElement(BillingReturn)));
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

describe("BillingReturn page", () => {
  it("renders waiting phase inside BillingShell with role=status, email, and Log out", async () => {
    getBillingStateMock.mockImplementation(() => new Promise(() => {}));
    const host = await renderReturn();

    expect(host.textContent).toContain("dev@tellfix.io");
    expect(host.querySelector("header")?.textContent).toContain("tellfix");
    expect(hasWordmarkLink(host)).toBe(false);
    expect(hasProjectsLink(host)).toBe(false);
    const status = host.querySelector('[role="status"]');
    expect(status?.textContent).toContain("Confirming your payment");
    expect(status?.textContent).toContain("This usually takes a couple of seconds.");

    const logOutBtn = findLogOutButton(host);
    expect(logOutBtn).toBeDefined();
    await act(async () => {
      logOutBtn?.click();
      await Promise.resolve();
    });
    expect(logoutMock).toHaveBeenCalledTimes(1);
  });

  it("renders active phase inside BillingShell with Projects link, email, and Log out", async () => {
    getBillingStateMock.mockResolvedValue({
      subscription: {
        plan: "team",
        period: "monthly",
        status: "active",
        ticketsPerPeriod: 5_000,
        ticketsUsed: 0,
        projectsUsed: 1,
        projectLimit: 15,
        overageCentsPerTicket: 4,
        spendCapCents: null,
        currentPeriodStart: "2026-12-15T00:00:00.000Z",
        currentPeriodEnd: "2027-01-15T00:00:00.000Z",
        hasAccess: true,
      },
      trial: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: true,
    });
    const host = await renderReturn();

    expect(host.textContent).toContain("dev@tellfix.io");
    expect(hasWordmarkLink(host)).toBe(true);
    expect(hasProjectsLink(host)).toBe(true);
    expect(findLogOutButton(host)).toBeDefined();
    expect(host.textContent).toContain("You’re in. Taking you to your projects…");
  });

  it("keeps waiting while only the trial grants access: the payment hasn't landed yet", async () => {
    getBillingStateMock.mockResolvedValue({
      subscription: null,
      trial: {
        status: "active",
        startedAt: "2026-12-10T00:00:00.000Z",
        endsAt: "2026-12-24T00:00:00.000Z",
        totalDays: 14,
        daysRemaining: 4,
      },
      exempt: false,
      coveredByTeam: false,
      hasAccess: true,
    });
    const host = await renderReturn();

    expect(host.textContent).not.toContain("You’re in.");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Confirming your payment");
  });

  it("renders slow phase inside BillingShell with Check again, email, and Log out", async () => {
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => {
      const current = now;
      now += 31_000;
      return current;
    });
    getBillingStateMock.mockResolvedValue({
      subscription: null,
      trial: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: false,
    });

    const host = await renderReturn();

    expect(host.textContent).toContain("dev@tellfix.io");
    expect(hasWordmarkLink(host)).toBe(false);
    expect(hasProjectsLink(host)).toBe(false);
    expect(host.textContent).toContain("Payment received, still activating");

    const checkAgainBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Check again",
    );
    expect(checkAgainBtn).toBeDefined();

    const supportLink = host.querySelector<HTMLAnchorElement>('main a[href="https://tellfix.app/support"]');
    expect(supportLink?.textContent?.trim()).toBe("Contact support");
    expect(supportLink?.getAttribute("target")).toBe("_blank");

    // No way back to the plan picker while the webhook is still on its way:
    // /billing would offer a second checkout for a payment that went through.
    expect(host.querySelector('main a[href="/billing"]')).toBeNull();

    const logOutBtn = findLogOutButton(host);
    expect(logOutBtn).toBeDefined();
    await act(async () => {
      logOutBtn?.click();
      await Promise.resolve();
    });
    expect(logoutMock).toHaveBeenCalledTimes(1);

    // Clicking Check again restarts polling in place rather than reloading the window.
    getBillingStateMock.mockReturnValue(new Promise(() => {}));
    await act(async () => {
      checkAgainBtn?.click();
    });
    expect(getBillingStateMock).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Confirming your payment");
  });

  it("renders failed phase inside BillingShell with email and Log out without Projects link", async () => {
    const host = await renderReturn("/billing/return?status=failed");

    expect(host.textContent).toContain("dev@tellfix.io");
    expect(hasWordmarkLink(host)).toBe(false);
    expect(hasProjectsLink(host)).toBe(false);
    expect(host.textContent).toContain("Payment didn’t go through");
    expect(getBillingStateMock).not.toHaveBeenCalled();

    const logOutBtn = findLogOutButton(host);
    expect(logOutBtn).toBeDefined();
    await act(async () => {
      logOutBtn?.click();
      await Promise.resolve();
    });
    expect(logoutMock).toHaveBeenCalledTimes(1);
  });

  it("omits the support link in slow phase when SUPPORT_URL is null", async () => {
    mockSupportUrl = null;
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => {
      const current = now;
      now += 31_000;
      return current;
    });
    getBillingStateMock.mockResolvedValue({
      subscription: null,
      trial: null,
      exempt: false,
      coveredByTeam: false,
      hasAccess: false,
    });

    const host = await renderReturn();
    expect(host.textContent).toContain("Payment received, still activating");
    expect(host.querySelector('main a[target="_blank"]')).toBeNull();
  });
});
