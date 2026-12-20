import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { Transport } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget } from "./widget.tsx";

// A file of its own: React.lazy and loadWidgetUi cache the resolved chunk for
// the rest of the file, so pointer-enter preloading is tested in isolation.

const loaded = vi.hoisted(() => ({ count: 0 }));
vi.mock("./widget-ui.tsx", () => {
  loaded.count += 1;
  return { default: () => <p>the widget UI</p> };
});

const transport: Transport = { send: async () => ({ id: "r1" }) };
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const rootEl = () => document.getElementById("tellfix-widget")?.shadowRoot?.querySelector(".bb-root") ?? null;
const shown = () => rootEl()?.textContent ?? "";

describe("TellfixWidget's UI chunk preloading on pointer enter", () => {
  it("preloads widget-ui on pointer enter without opening, and reuses it on click", async () => {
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

    expect(loaded.count).toBe(0);
    const launcher = rootEl()?.querySelector<HTMLButtonElement>('button[aria-label="Send feedback"]');
    expect(launcher).not.toBeNull();

    // Hovering the launcher preloads widget-ui.tsx without opening the widget.
    act(() => {
      launcher?.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    });
    await settle();
    expect(loaded.count).toBe(1);
    expect(shown()).not.toContain("the widget UI");

    // Clicking opens the widget using the already-preloaded chunk.
    act(() => launcher?.click());
    await settle();
    expect(loaded.count).toBe(1);
    expect(shown()).toBe("the widget UI");

    act(() => root.unmount());
    container.remove();
  });
});
