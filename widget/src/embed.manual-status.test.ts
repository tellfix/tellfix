import { describe, expect, it, vi } from "vitest";
import type { AppBundle } from "./lib/load-app.ts";

// Verifies that manual-trigger script embeds render the same corner status
// popover inside the Shadow DOM when triggered via [data-tellfix] or keyboard shortcut.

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

describe("widget.js manual trigger status popover", () => {
  it("renders Opening... after 150ms and error recovery inside the Shadow DOM without a floating launcher", async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      document.body.innerHTML = `
        <script data-project="pk_manual" data-endpoint="http://x/ingest" data-mode="mount" data-position="bottom-left"></script>
        <button id="open-btn" data-tellfix>Feedback</button>
      `;

      await import("./embed.ts");

      const host = document.getElementById("tellfix-widget");
      const shadow = host?.shadowRoot;
      expect(shadow?.querySelector("[data-tellfix-launcher]")).toBeNull();

      (document.getElementById("open-btn") as HTMLButtonElement).click();
      expect(state.loadCalls).toBe(1);
      expect(shadow?.querySelector("[data-tellfix-status]")).toBeNull();

      vi.advanceTimersByTime(150);
      const loading = shadow?.querySelector<HTMLElement>('[data-tellfix-status="loading"]');
      expect(loading).not.toBeNull();
      expect(loading?.dataset.position).toBe("bottom-left");
      expect(loading?.hasAttribute("data-above-launcher")).toBe(false);
      expect(loading?.textContent).toBe("Opening...");

      // Simulate failure -> shows error alert inside Shadow DOM.
      state.rejectLoad?.(new Error("Network error"));
      await Promise.resolve();
      await Promise.resolve();

      const errorCard = shadow?.querySelector<HTMLElement>('[data-tellfix-status="error"]');
      expect(errorCard).not.toBeNull();
      expect(errorCard?.querySelector('[role="alert"]')?.textContent).toBe("Couldn't load feedback widget.");

      // Try again succeeds and opens the widget.
      errorCard?.querySelector<HTMLButtonElement>('[data-tellfix-action="retry"]')?.click();
      expect(state.loadCalls).toBe(2);
      state.resolveLoad?.({ mount });
      await Promise.resolve();
      await Promise.resolve();

      expect(mount).toHaveBeenCalledTimes(1);
      expect(handle.open).toHaveBeenCalledTimes(1);
      expect(shadow?.querySelector("[data-tellfix-status]")).toBeNull();
    } finally {
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
