import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CaptureLoader, Transport } from "@tellfix/core";
import type { record as rrwebRecord } from "rrweb";
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget } from "./widget.tsx";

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

function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("per-mode capture library isolation", () => {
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

  it("loads zero capture libraries when opening the chooser and submitting a feature request", async () => {
    const recorder = vi.fn(async () => ({
      record: (() => () => {}) as unknown as typeof rrwebRecord,
    }));
    const rasteriser = vi.fn(async () => ({
      domToCanvas: async () => document.createElement("canvas"),
    }));
    const loader: CaptureLoader = { recorder, rasteriser };
    const send = vi.fn(async () => ({ id: "feat-1" }));
    const transport: Transport = { send };

    act(() => {
      root.render(
        <TellfixProvider transport={transport} loader={loader}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });

    act(() => findButton("Send feedback")?.click());
    await uiReady();
    expect(findButton("Suggest a feature")).toBeDefined();
    expect(recorder).not.toHaveBeenCalled();
    expect(rasteriser).not.toHaveBeenCalled();

    act(() => findButton("Suggest a feature")?.click());
    const textarea = shadow()?.querySelector<HTMLTextAreaElement>("textarea");
    expect(textarea).not.toBeNull();
    if (textarea) act(() => typeInto(textarea, "Dark mode toggle"));
    await act(async () => {
      findButton("Send idea")?.click();
      await Promise.resolve();
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(recorder).not.toHaveBeenCalled();
    expect(rasteriser).not.toHaveBeenCalled();
  });

  it("loads only rasteriser for Screenshot and only recorder for Record", async () => {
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

    // Open chooser -> Screenshot loads ONLY rasteriser
    act(() => findButton("Send feedback")?.click());
    await uiReady();
    await act(async () => {
      findButton("Screenshot")?.click();
      await Promise.resolve();
    });
    expect(rasteriser).toHaveBeenCalledTimes(1);
    expect(recorder).not.toHaveBeenCalled();

    // Cancel back to idle, then pick Record -> loads ONLY recorder
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    act(() => findButton("Send feedback")?.click());
    await act(async () => {
      findButton("Record")?.click();
      await Promise.resolve();
    });
    expect(recorder).toHaveBeenCalledTimes(1);
    expect(rasteriser).toHaveBeenCalledTimes(1);
  });
});
