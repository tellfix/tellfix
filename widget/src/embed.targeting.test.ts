import { act } from "react";
import { describe, expect, it, vi } from "vitest";

const shadow = () => document.getElementById("tellfix-widget")?.shadowRoot ?? null;
const labels = () =>
  Array.from(shadow()?.querySelectorAll("button") ?? []).map(
    (b) => b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "",
  );

const uiReady = () =>
  act(async () => {
    await import("./mount.tsx");
    await import("./widget-ui.tsx");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

describe("widget.js client-side targeting", () => {
  it("evaluates URL, device, and setFields() targeting rules without extra /ingest/access requests", async () => {
    window.history.replaceState({}, "", "/app/home");
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1280 });

    const accessCalls: string[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/ingest/access")) {
        accessCalls.push(url);
        return new Response(
          JSON.stringify({
            show: true,
            targeting: {
              includePaths: ["/app/**"],
              excludePaths: ["/app/billing"],
              devices: ["desktop"],
              segments: [{ field: "plan", operator: "equals", value: "pro" }],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;

    try {
      document.body.innerHTML = `<script data-project="pk_targeting" data-endpoint="http://x/ingest"></script>`;

      await act(async () => {
        await import("./embed.ts");
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(accessCalls).toHaveLength(1);
      // Missing required segment field -> launcher hidden
      expect(labels()).toEqual([]);

      // Provide matching segment field -> launcher visible
      act(() => window.Tellfix.setFields([{ label: "plan", value: "pro" }]));
      expect(labels()).toContain("Send feedback");

      // Navigate to excluded path -> launcher hidden, no extra /ingest/access request
      await act(async () => window.history.pushState({}, "", "/app/billing"));
      expect(labels()).toEqual([]);
      expect(accessCalls).toHaveLength(1);

      // Keyboard shortcut stays inactive while hidden by targeting
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", altKey: true, shiftKey: true, bubbles: true }));
      });
      await uiReady();
      expect(labels().some((l) => l.startsWith("Screenshot"))).toBe(false);

      // Programmatic window.Tellfix.open() remains controllable while access.show is true
      act(() => window.Tellfix.open());
      await uiReady();
      expect(labels().some((l) => l.startsWith("Screenshot"))).toBe(true);
      act(() => window.Tellfix.close());
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
