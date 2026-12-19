import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { Transport } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget } from "./widget.tsx";

// A file of its own: React.lazy caches the resolved chunk for the rest of the
// file, so floating-mode lazy loading is tested in isolation.

const loaded = vi.hoisted(() => ({ count: 0 }));
vi.mock("./widget-ui.tsx", () => {
  loaded.count += 1;
  return { default: () => <p>the widget UI</p> };
});

const transport: Transport = { send: async () => ({ id: "r1" }) };
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const rootEl = () =>
  document.getElementById("tellfix-widget")?.shadowRoot?.querySelector(".bb-root") ?? null;
const shown = () => rootEl()?.textContent ?? "";

describe("TellfixWidget's UI chunk with trigger=floating", () => {
  it("renders the floating launcher without loading widget-ui until first open", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget trigger="floating" />
        </TellfixProvider>,
      );
    });
    await settle();

    // Floating launcher is rendered immediately without fetching widget-ui.tsx.
    expect(loaded.count).toBe(0);
    const launcher = rootEl()?.querySelector<HTMLButtonElement>(
      'button[aria-label="Send feedback"]',
    );
    expect(launcher).not.toBeNull();

    // Clicking the launcher loads widget-ui.tsx.
    act(() => launcher?.click());
    await settle();
    expect(loaded.count).toBe(1);
    expect(shown()).toBe("the widget UI");

    act(() => root.unmount());
    container.remove();
  });
});
