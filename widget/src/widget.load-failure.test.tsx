import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { optInChoice, type Transport } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { useTellfixWidget } from "./use-tellfix-widget.ts";
import { TellfixWidget, type TellfixWidgetProps } from "./widget.tsx";

// What a page sees when `./widget-ui.tsx` can't load: who is told, and how
// they get out of it. A UI an earlier test loaded stays loaded, so it fails
// as it renders instead, which the error boundary treats the same.

const chunk = vi.hoisted(() => ({ mode: "fail" as "fail" | "ok" }));

vi.mock("./lib/preload.ts", async () => {
  const actual = await vi.importActual<typeof import("./lib/preload.ts")>("./lib/preload.ts");
  const WidgetUi = () => {
    if (chunk.mode === "fail") throw new Error("ChunkLoadError: widget-ui.tsx");
    return <p data-widget-ready="">widget UI loaded</p>;
  };
  return {
    preloadable: () =>
      actual.preloadable(async () => {
        if (chunk.mode === "fail") throw new Error("ChunkLoadError: widget-ui.tsx");
        return { default: WidgetUi };
      }),
  };
});

const transport: Transport = { send: async () => ({ id: "r1" }) };
const rootEl = () => document.getElementById("tellfix-widget")?.shadowRoot?.querySelector(".bb-root") ?? null;

describe("when the widget UI can't load", () => {
  let unmount = () => {};
  let api: ReturnType<typeof useTellfixWidget>;
  const Host = () => {
    const widget = useTellfixWidget();
    useEffect(() => {
      api = widget;
    });
    return <button id="host-button">Feedback</button>;
  };
  const show = async (props: TellfixWidgetProps = {}) => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    unmount = () => {
      act(() => root.unmount());
      container.remove();
    };
    await act(async () =>
      root.render(
        <TellfixProvider transport={transport}>
          <Host />
          <TellfixWidget {...props} />
        </TellfixProvider>,
      ),
    );
  };
  const launcher = () => rootEl()?.querySelector<HTMLButtonElement>("[data-tellfix-launcher]") ?? null;
  const status = () => rootEl()?.querySelector("[data-tellfix-status] p")?.textContent ?? null;
  const button = (action: string) => rootEl()?.querySelector<HTMLButtonElement>(`[data-tellfix-action="${action}"]`);
  const focused = () => document.getElementById("tellfix-widget")?.shadowRoot?.activeElement ?? null;
  const press = (el: HTMLElement | null | undefined) =>
    act(async () => {
      el?.focus();
      el?.click();
    });

  beforeEach(() => {
    chunk.mode = "fail";
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    unmount();
    vi.restoreAllMocks();
  });

  it("says to reload once trying again has failed too", async () => {
    await show();
    await press(launcher());
    expect(status()).toBe("Couldn't load feedback widget.");
    await press(button("retry"));
    expect(status()).toBe("Couldn't load feedback widget. Reload the page to try again.");
    expect(button("retry")).toBeNull();
  });

  it("says nothing when nobody opened it, and tries again when someone does", async () => {
    await show({ components: { Launcher: () => <button>Ours</button> } });
    expect(status()).toBeNull();
    chunk.mode = "ok";
    await act(async () => api.open());
    expect(rootEl()?.querySelector("[data-widget-ready]")).not.toBeNull();
  });

  it("takes the error away when the host closes the widget or the user opts out", async () => {
    await show();
    await press(launcher());
    await act(async () => api.close());
    expect(status()).toBeNull();
    expect(launcher()).not.toBeNull();
    unmount();

    const choice = optInChoice("pk_boundary");
    choice.enable();
    await show({ optIn: true, optInScope: "pk_boundary" });
    await press(launcher());
    expect(status()).not.toBeNull();
    await act(async () => choice.disable());
    expect(status()).toBeNull();
    expect(launcher()).toBeNull();
  });

  it("doesn't carry a failure over to the next mount", async () => {
    await show();
    await press(launcher());
    unmount();
    chunk.mode = "ok";
    await show();
    await press(launcher());
    expect(rootEl()?.querySelector("[data-widget-ready]")).not.toBeNull();
  });

  it("keeps the keyboard on the launcher, and Escape dismisses the error", async () => {
    await show();
    await press(launcher());
    expect(focused()).toBe(launcher());
    await act(async () => {
      button("dismiss")?.focus();
      button("dismiss")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(status()).toBeNull();
    expect(focused()).toBe(launcher());
  });

  it("without a launcher, gives focus back to the host's button", async () => {
    await show({ trigger: "manual" });
    const host = document.getElementById("host-button");
    host?.focus();
    await act(async () => api.open());
    await press(button("dismiss"));
    expect(status()).toBeNull();
    expect(document.activeElement).toBe(host);
  });
});
