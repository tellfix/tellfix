import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { BillingState } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getBillingStateMock = vi.fn<() => Promise<BillingState>>();

vi.mock("../lib/analytics", () => ({
  track: vi.fn(),
}));

vi.mock("../lib/api", () => ({
  api: {
    getBillingState: () => getBillingStateMock(),
  },
}));

import { BillingReturn } from "./BillingReturn";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeEach(() => {
  getBillingStateMock.mockReset();
});

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function renderReturn(initialEntry = "/billing/return") {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(
      createElement(MemoryRouter, { initialEntries: [initialEntry] }, createElement(BillingReturn)),
    );
  });
  return host;
}

describe("BillingReturn page", () => {
  it("renders waiting copy while confirming payment", async () => {
    getBillingStateMock.mockReturnValue(new Promise(() => {}));
    const host = await renderReturn();

    expect(host.textContent).toContain("Confirming your payment");
  });

  it("re-polls in place when Check again is clicked in the slow state", async () => {
    let now = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    getBillingStateMock.mockImplementation(async () => {
      // First call advances past the 30s give-up window so we enter the slow phase immediately.
      now += 31_000;
      return { subscription: null, trial: null, exempt: false, coveredByTeam: false, hasAccess: false };
    });

    const host = await renderReturn();

    expect(host.textContent).toContain("Payment received, still activating");

    // Clicking Check again restarts polling in-place rather than reloading the window.
    getBillingStateMock.mockReturnValue(new Promise(() => {}));
    const checkAgain = [...host.querySelectorAll("button")].find((b) => b.textContent === "Check again");
    expect(checkAgain).toBeDefined();
    await act(async () => {
      checkAgain?.click();
    });

    expect(getBillingStateMock).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Confirming your payment");
  });
});
