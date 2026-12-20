import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { optInChoice, type Transport } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget } from "./widget.tsx";

// With opt-in, a user who hasn't opted in sees nothing of ours, and even once
// they opt in only the lightweight launcher renders until they actually open
// the widget.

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
const launcher = () =>
  rootEl()?.querySelector<HTMLButtonElement>('button[aria-label="Send feedback"]') ?? null;

describe("TellfixWidget's UI chunk with optIn", () => {
  it("renders only the launcher on enable and loads widget-ui only on first open", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget optIn optInScope="pk_loading" />
        </TellfixProvider>,
      );
    });
    await settle();
    expect(loaded.count).toBe(0);
    expect(launcher()).toBeNull();

    // Opting in shows the floating launcher without downloading widget-ui.tsx.
    act(() => optInChoice("pk_loading").enable());
    await settle();
    expect(loaded.count).toBe(0);
    expect(launcher()).not.toBeNull();

    // Opening the widget loads widget-ui.tsx.
    act(() => launcher()?.click());
    await settle();
    expect(loaded.count).toBe(1);
    expect(shown()).toBe("the widget UI");

    act(() => root.unmount());
    container.remove();
  });
});
