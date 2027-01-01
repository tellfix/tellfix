import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { BillingState, Subscription } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getBillingState = vi.fn<() => Promise<BillingState>>();
const previewPlanChange = vi.fn<() => Promise<{ charge: { amount: number; currency: string } }>>();
const changePlan = vi.fn<() => Promise<unknown>>();
vi.mock("../lib/api", () => ({
  api: { getBillingState, previewPlanChange, changePlan },
  isAuthRedirect: () => false,
}));

const { PlanSwitcher } = await import("./PlanSwitcher");

const STARTER: Subscription = {
  plan: "starter",
  period: "monthly",
  status: "active",
  ticketsPerPeriod: 1_000,
  ticketsUsed: 120,
  projectsUsed: 2,
  projectLimit: 3,
  overageCentsPerTicket: 5,
  spendCapCents: null,
  currentPeriodStart: "2026-12-15T00:00:00.000Z",
  currentPeriodEnd: "2027-01-15T00:00:00.000Z",
  hasAccess: true,
};
const stateOf = (over: Partial<Subscription>): BillingState => ({
  subscription: { ...STARTER, ...over },
  trial: null,
  exempt: false,
  coveredByTeam: false,
  hasAccess: true,
});

const onStateUpdated = vi.fn<(state: BillingState) => void>();
let host: HTMLElement;
let root: Root;

beforeEach(async () => {
  vi.useFakeTimers();
  for (const mock of [getBillingState, previewPlanChange, changePlan, onStateUpdated]) mock.mockReset();
  getBillingState.mockResolvedValue(stateOf({}));
  previewPlanChange.mockResolvedValue({ charge: { amount: 3_150, currency: "USD" } });
  changePlan.mockResolvedValue({});
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(<PlanSwitcher subscription={STARTER} onStateUpdated={onStateUpdated} />));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const button = (name: string) => {
  const found = [...host.querySelectorAll("button")].find((b) => b.textContent === name);
  if (!found) throw new Error(`no "${name}" button`);
  return found;
};
const click = (name: string) =>
  act(async () => {
    button(name).focus();
    button(name).click();
    await vi.advanceTimersByTimeAsync(0);
  });
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("PlanSwitcher", () => {
  it("shows what is due before it can be confirmed, and brings that into view", async () => {
    let answer: (value: { charge: { amount: number; currency: string } }) => void = () => {};
    previewPlanChange.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await click("Move to Team");

    expect(document.activeElement?.textContent).toBe("Move to Team (Monthly)?");
    expect(button("Confirm change").disabled).toBe(true);
    expect(previewPlanChange).toHaveBeenCalledWith("team", "monthly");

    await act(async () => answer({ charge: { amount: 3_150, currency: "USD" } }));
    expect(host.textContent).toContain("$31.50 is due now.");
    expect(button("Confirm change").disabled).toBe(false);
    expect(changePlan).not.toHaveBeenCalled();
  });

  it("can't be confirmed without a price, and asks for it again", async () => {
    previewPlanChange.mockRejectedValueOnce(new Error("Your subscription is set to cancel."));
    await click("Move to Team");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Your subscription is set to cancel.");
    expect(() => button("Confirm change")).toThrow();

    await click("Check again");
    expect(host.textContent).toContain("$31.50 is due now.");
  });

  it("waits for our own record to change, with nothing else to press meanwhile", async () => {
    await click("Move to Team");
    await click("Confirm change");
    expect(host.textContent).toContain("Moving you to Team (Monthly).");
    expect(button("Move to Agency").disabled).toBe(true);
    await wait(6_000);
    expect(onStateUpdated).not.toHaveBeenCalled();

    const moved = stateOf({ plan: "team" });
    getBillingState.mockResolvedValue(moved);
    await wait(2_000);
    expect(onStateUpdated).toHaveBeenCalledWith(moved);
    expect(host.textContent).toContain("You're now on Team (Monthly).");
    expect(changePlan).toHaveBeenCalledTimes(1);
  });

  it("stops waiting after a minute and says the plan has not changed", async () => {
    await click("Move to Team");
    await click("Confirm change");
    await wait(64_000);
    expect(host.textContent).toContain("isn't confirmed yet. Your plan stays as it is");
    expect(button("Move to Team").disabled).toBe(false);
    const reads = getBillingState.mock.calls.length;
    await wait(10_000);
    expect(getBillingState).toHaveBeenCalledTimes(reads);
  });

  it("hands the page a subscription that lost access while it waited", async () => {
    const held = stateOf({ status: "on_hold", hasAccess: false });
    getBillingState.mockResolvedValue(held);
    await click("Move to Team");
    await click("Confirm change");
    expect(onStateUpdated).toHaveBeenCalledWith(held);
  });

  it("asks for a fresh price after a change that failed", async () => {
    changePlan.mockRejectedValue(new Error("Could not change plan."));
    await click("Move to Team");
    await click("Confirm change");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Could not change plan.");
    await click("Check again");
    expect(previewPlanChange).toHaveBeenCalledTimes(2);
  });

  it("goes back to the plan's button on cancel", async () => {
    await click("Move to Team");
    await click("Cancel");
    expect(document.activeElement).toBe(button("Move to Team"));
    expect(changePlan).not.toHaveBeenCalled();
  });

  it("offers the current tier in the other period only", async () => {
    expect(button("Current plan").disabled).toBe(true);
    await click("Annual");
    await click("Switch to Annual");
    expect(previewPlanChange).toHaveBeenCalledWith("starter", "annual");
  });
});
