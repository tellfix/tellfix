import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { optInChoice, type Transport } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget } from "./widget.tsx";

// With opt-in, a user who hasn't opted in sees nothing of ours, so their page
// shouldn't download our screens either. A file of its own: the chunk, once
// loaded, stays loaded for the rest of a file.

const loaded = vi.hoisted(() => ({ count: 0 }));
vi.mock("./widget-ui.tsx", () => {
  loaded.count += 1;
  return { default: () => <p>the widget UI</p> };
});

const transport: Transport = { send: async () => ({ id: "r1" }) };
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const shown = () =>
  document.getElementById("tellfix-widget")?.shadowRoot?.querySelector(".bb-root")?.textContent ?? "";

describe("TellfixWidget's UI chunk with optIn", () => {
  it("is not loaded until the user opts in", async () => {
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
    expect(shown()).toBe("");

    act(() => optInChoice("pk_loading").enable());
    await settle();
    expect(loaded.count).toBe(1);
    expect(shown()).toBe("the widget UI");

    act(() => root.unmount());
    container.remove();
  });
});
