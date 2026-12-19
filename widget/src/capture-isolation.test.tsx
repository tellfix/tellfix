import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaptureLoader, Transport } from "@tellfix/core";
import type { record as rrwebRecord } from "rrweb";
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget } from "./widget.tsx";

// Which capture libraries the widget asks its loader for, and when. In the
// script-tag build each one is a sibling file of its own.

const shadow = () => document.getElementById("tellfix-widget")?.shadowRoot ?? null;
const findButton = (text: string) =>
  Array.from(shadow()?.querySelectorAll("button") ?? []).find(
    (b) => b.getAttribute("aria-label") === text || b.textContent?.includes(text),
  );

const uiReady = () =>
  act(async () => {
    await import("./widget-ui.tsx");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

describe("capture libraries", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("loads no capture library until the widget opens, then starts both while the user chooses", async () => {
    const recorder = vi.fn(async () => ({
      record: (() => () => {}) as unknown as typeof rrwebRecord,
    }));
    const rasteriser = vi.fn(async () => ({
      domToCanvas: async () => document.createElement("canvas"),
    }));
    const loader: CaptureLoader = { recorder, rasteriser };
    const transport: Transport = { send: async () => ({ id: "r-1" }) };

    act(() => {
      root.render(
        <TellfixProvider transport={transport} loader={loader}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    // the launcher alone fetches nothing
    expect(findButton("Send feedback")).toBeDefined();
    expect(rasteriser).not.toHaveBeenCalled();
    expect(recorder).not.toHaveBeenCalled();

    // Open: both start loading before a pick, so a screenshot is of the page
    // as it was at the click, not once a library has crossed the network.
    act(() => findButton("Send feedback")?.click());
    await uiReady();
    expect(findButton("Screenshot")).toBeDefined();
    expect(rasteriser).toHaveBeenCalled();
    expect(recorder).toHaveBeenCalled();
  });
});
