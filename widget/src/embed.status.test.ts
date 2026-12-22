import { describe, expect, it, vi } from "vitest";
import type { AppBundle } from "./lib/load-app.ts";

// Verifies loading and error status popovers for widget.js in floating mode,
// triggered via the floating launcher and [data-tellfix] elements, including
// pendingAction preservation on Try again and clearing on Dismiss.

const state = vi.hoisted(() => ({
  loadCalls: 0,
  resolveLoad: null as ((bundle: AppBundle) => void) | null,
  rejectLoad: null as ((err: Error) => void) | null,
}));

const handle = vi.hoisted(() => ({
  open: vi.fn(),
  start: vi.fn(),
  close: vi.fn(),
  identify: vi.fn(),
  setFields: vi.fn(),
  setSentry: vi.fn(),
  enable: vi.fn(),
  disable: vi.fn(),
  isEnabled: vi.fn(() => false),
  destroy: vi.fn(),
}));

const mount = vi.hoisted(() => vi.fn(() => handle));

vi.mock("./lib/load-app.ts", () => ({
  loadApp: () => {
    state.loadCalls += 1;
    return new Promise<AppBundle>((resolve, reject) => {
      state.resolveLoad = resolve;
      state.rejectLoad = reject;
    });
  },
}));

describe("widget.js floating launcher loading and error recovery", () => {
  it("shows aria-busy and delayed Opening..., surfaces error on failure, and replays pendingAction on Try again", async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      document.body.innerHTML = `
        <script data-project="pk_status" data-endpoint="http://x/ingest"></script>
        <button id="feature-btn" data-tellfix="feature">Request a feature</button>
      `;

      await import("./embed.ts");

      const host = document.getElementById("tellfix-widget");
      const shadow = host?.shadowRoot;
      const launcher = shadow?.querySelector<HTMLButtonElement>('button[aria-label="Send feedback"]');
      const featureBtn = document.getElementById("feature-btn") as HTMLButtonElement;
      expect(launcher).not.toBeNull();

      // Clicking a [data-tellfix="feature"] button starts loading and sets aria-busy immediately.
      featureBtn.click();
      expect(state.loadCalls).toBe(1);
      expect(launcher?.getAttribute("aria-busy")).toBe("true");
      expect(shadow?.querySelector("[data-tellfix-status]")).toBeNull();

      // After 150ms, the static Opening... popover appears above the launcher.
      vi.advanceTimersByTime(150);
      const loading = shadow?.querySelector('[data-tellfix-status="loading"]');
      expect(loading?.textContent).toBe("Opening...");
      expect(loading?.querySelector('[role="status"]')?.getAttribute("aria-live")).toBe("polite");

      // Repeat click keeps the single request active without flickering.
      launcher?.click();
      expect(state.loadCalls).toBe(1);
      expect(shadow?.querySelector('[data-tellfix-status="loading"]')).toBe(loading);

      // Re-click [data-tellfix="feature"] so pendingAction is feature before failing.
      featureBtn.click();
      expect(state.loadCalls).toBe(1);

      // Simulate load failure: switches to error alert with Try again and Dismiss.
      state.rejectLoad?.(new Error("Timed out loading widget-app.js"));
      await Promise.resolve();
      await Promise.resolve();

      expect(launcher?.hasAttribute("aria-busy")).toBe(false);
      const errorCard = shadow?.querySelector('[data-tellfix-status="error"]');
      expect(errorCard).not.toBeNull();
      const alert = errorCard?.querySelector('[role="alert"]');
      expect(alert?.getAttribute("aria-live")).toBe("assertive");
      expect(alert?.textContent).toBe("Couldn't load feedback widget.");

      // Dismiss clears the error popover and restores the idle launcher.
      errorCard?.querySelector<HTMLButtonElement>('[data-tellfix-action="dismiss"]')?.click();
      expect(shadow?.querySelector("[data-tellfix-status]")).toBeNull();
      expect(launcher?.hasAttribute("aria-busy")).toBe(false);

      // Trigger start("feature") again, fail it, then click Try again to replay start("feature").
      featureBtn.click();
      expect(state.loadCalls).toBe(2);
      state.rejectLoad?.(new Error("Couldn't load widget-app.js"));
      await Promise.resolve();
      await Promise.resolve();

      const retryBtn = shadow?.querySelector<HTMLButtonElement>('[data-tellfix-action="retry"]');
      expect(retryBtn).not.toBeNull();
      retryBtn?.click();
      expect(state.loadCalls).toBe(3);
      expect(launcher?.getAttribute("aria-busy")).toBe("true");
      expect(shadow?.querySelector('[data-tellfix-status="error"]')).toBeNull();

      // Resolve the retry: mount runs and replays the preserved start("feature") action.
      state.resolveLoad?.({ mount });
      await Promise.resolve();
      await Promise.resolve();

      expect(mount).toHaveBeenCalledTimes(1);
      expect(handle.start).toHaveBeenCalledWith("feature");
      expect(handle.open).not.toHaveBeenCalled();
      expect(shadow?.querySelector("[data-tellfix-status]")).toBeNull();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
