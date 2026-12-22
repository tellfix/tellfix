import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { Transport } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget } from "./widget.tsx";

// Verifies React <TellfixWidget /> loading fallback (150ms delayed "Opening...")
// and ErrorBoundary isolation + retry/dismiss recovery when ./widget-ui.tsx fails.

const chunk = vi.hoisted(() => ({
  attempts: 0,
  mode: "pending" as "pending" | "fail" | "ok",
  resolve: null as ((mod: { default: () => unknown }) => void) | null,
  reject: null as ((err: Error) => void) | null,
}));

vi.mock("./lib/preload.ts", async () => {
  const actual = await vi.importActual<typeof import("./lib/preload.ts")>("./lib/preload.ts");
  return {
    preloadable: () =>
      actual.preloadable(() => {
        chunk.attempts += 1;
        if (chunk.mode === "fail") {
          return Promise.reject(new Error("ChunkLoadError: widget-ui.tsx"));
        }
        if (chunk.mode === "ok") {
          return Promise.resolve({ default: () => <p data-widget-ready="">widget UI loaded</p> });
        }
        return new Promise<{ default: () => unknown }>((resolve, reject) => {
          chunk.resolve = resolve;
          chunk.reject = reject;
        });
      }),
  };
});

const transport: Transport = { send: async () => ({ id: "r1" }) };
const rootEl = () => document.getElementById("tellfix-widget")?.shadowRoot?.querySelector(".bb-root") ?? null;

describe("TellfixWidget loading fallback and error boundary", () => {
  it("shows delayed Opening..., catches chunk failures without crashing host tree, and recovers on Try again", async () => {
    vi.useFakeTimers();
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      act(() => {
        root.render(
          <TellfixProvider transport={transport}>
            <main id="host-app">Host page stays alive</main>
            <TellfixWidget trigger="floating" />
          </TellfixProvider>,
        );
      });

      const launcher = rootEl()?.querySelector<HTMLButtonElement>('button[aria-label="Send feedback"]');
      expect(launcher).not.toBeNull();
      expect(chunk.attempts).toBe(0);

      // Click launcher while chunk is pending: aria-busy="true", no popover before 150ms.
      act(() => {
        launcher?.click();
      });
      expect(chunk.attempts).toBe(1);
      expect(rootEl()?.querySelector('button[aria-label="Send feedback"]')?.getAttribute("aria-busy")).toBe("true");
      expect(rootEl()?.querySelector("[data-tellfix-status]")).toBeNull();

      act(() => {
        vi.advanceTimersByTime(150);
      });
      const loading = rootEl()?.querySelector('[data-tellfix-status="loading"]');
      expect(loading?.textContent).toBe("Opening...");
      expect(loading?.querySelector('[role="status"]')?.getAttribute("aria-live")).toBe("polite");

      // Reject the dynamic import: error boundary catches it and keeps host page alive.
      await act(async () => {
        chunk.reject?.(new Error("ChunkLoadError: widget-ui.tsx"));
        await Promise.resolve();
      });

      expect(document.getElementById("host-app")?.textContent).toBe("Host page stays alive");
      const errorCard = rootEl()?.querySelector('[data-tellfix-status="error"]');
      expect(errorCard).not.toBeNull();
      expect(errorCard?.querySelector('[role="alert"]')?.getAttribute("aria-live")).toBe("assertive");
      expect(errorCard?.querySelector('[role="alert"]')?.textContent).toBe("Couldn't load feedback widget.");

      // Clicking Dismiss clears the error popover and restores the idle launcher.
      act(() => {
        errorCard?.querySelector<HTMLButtonElement>('[data-tellfix-action="dismiss"]')?.click();
      });
      expect(rootEl()?.querySelector("[data-tellfix-status]")).toBeNull();
      const idleLauncher = rootEl()?.querySelector<HTMLButtonElement>('button[aria-label="Send feedback"]');
      expect(idleLauncher).not.toBeNull();
      expect(idleLauncher?.hasAttribute("aria-busy")).toBe(false);

      // Click again with chunk failing, then recover via Try again.
      chunk.mode = "fail";
      await act(async () => {
        idleLauncher?.click();
        await Promise.resolve();
      });
      expect(chunk.attempts).toBe(2);
      expect(rootEl()?.querySelector('[data-tellfix-status="error"]')).not.toBeNull();

      chunk.mode = "ok";
      await act(async () => {
        rootEl()?.querySelector<HTMLButtonElement>('[data-tellfix-action="retry"]')?.click();
        await Promise.resolve();
      });

      expect(chunk.attempts).toBe(3);
      expect(rootEl()?.querySelector("[data-widget-ready]")?.textContent).toBe("widget UI loaded");
      expect(rootEl()?.querySelector("[data-tellfix-status]")).toBeNull();
    } finally {
      act(() => root.unmount());
      container.remove();
      errorSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
