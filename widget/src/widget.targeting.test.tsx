import { act, useInsertionEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Transport, WidgetAccess, WidgetTargeting } from "@tellfix/core";
import { TellfixProvider, useTellfix } from "@tellfix/react";
import { TellfixWidget } from "./widget.tsx";
import { useTellfixWidget } from "./use-tellfix-widget.ts";

const shadow = () => document.getElementById("tellfix-widget")?.shadowRoot ?? null;
const buttons = () =>
  Array.from(shadow()?.querySelectorAll("button") ?? []).map(
    (b) => b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "",
  );

const uiReady = () =>
  act(async () => {
    await import("./widget-ui.tsx");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
  window.dispatchEvent(new Event("resize"));
}

function makeAccessTransport(access: Omit<WidgetAccess, "review"> & { review?: WidgetAccess["review"] }) {
  const accessMock = vi.fn(async (): Promise<WidgetAccess> => ({ review: "none", ...access }));
  const transport: Transport = {
    send: async () => ({ id: "r1" }),
    access: accessMock,
  };
  return { transport, accessMock };
}

describe("TellfixWidget client-side targeting", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    window.history.replaceState({}, "", "/");
    setViewportWidth(1280);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    document.getElementById("tellfix-widget")?.remove();
    window.history.replaceState({}, "", "/");
    setViewportWidth(1280);
  });

  it("evaluates URL path rules across SPA pushState and popstate without extra access calls", async () => {
    const targeting: WidgetTargeting = {
      includePaths: ["/app/**"],
      excludePaths: ["/app/billing"],
      devices: ["desktop", "tablet", "mobile"],
      segments: [],
    };
    const { transport, accessMock } = makeAccessTransport({ show: true, targeting });
    window.history.replaceState({}, "", "/marketing");

    await act(async () => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
      await Promise.resolve();
    });

    expect(accessMock).toHaveBeenCalledTimes(1);
    expect(buttons()).toEqual([]);

    // Navigate into an included path via pushState
    await act(async () => {
      window.history.pushState({}, "", "/app/projects/42");
    });
    expect(buttons()).toContain("Send feedback");

    // Navigate into an excluded path (deny wins)
    await act(async () => {
      window.history.pushState({}, "", "/app/billing");
    });
    expect(buttons()).toEqual([]);

    // Navigate back via popstate
    act(() => {
      window.history.replaceState({}, "", "/app/settings");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(buttons()).toContain("Send feedback");

    // No extra /ingest/access requests on SPA navigation
    expect(accessMock).toHaveBeenCalledTimes(1);
  });

  it("reacts to viewport resize across device breakpoints", async () => {
    const targeting: WidgetTargeting = {
      includePaths: [],
      excludePaths: [],
      devices: ["desktop", "tablet"],
      segments: [],
    };
    const { transport } = makeAccessTransport({ show: true, targeting });
    setViewportWidth(1280);

    await act(async () => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget />
        </TellfixProvider>,
      );
      await Promise.resolve();
    });

    expect(buttons()).toContain("Send feedback");

    // Shrink to mobile (<768)
    act(() => setViewportWidth(640));
    expect(buttons()).toEqual([]);

    // Resize to tablet (768..1023)
    act(() => setViewportWidth(900));
    expect(buttons()).toContain("Send feedback");
  });

  it("reacts immediately to setFields() segment updates", async () => {
    const targeting: WidgetTargeting = {
      includePaths: [],
      excludePaths: [],
      devices: ["desktop", "tablet", "mobile"],
      segments: [{ field: "plan", operator: "equals", value: "pro" }],
    };
    const { transport } = makeAccessTransport({ show: true, targeting });

    function FieldController() {
      const tellfix = useTellfix();
      return (
        <>
          <button type="button" id="set-pro" onClick={() => tellfix?.setFields([{ label: "plan", value: "pro" }])}>
            Set Pro
          </button>
          <button type="button" id="set-free" onClick={() => tellfix?.setFields([{ label: "plan", value: "free" }])}>
            Set Free
          </button>
        </>
      );
    }

    await act(async () => {
      root.render(
        <TellfixProvider transport={transport}>
          <FieldController />
          <TellfixWidget />
        </TellfixProvider>,
      );
      await Promise.resolve();
    });

    // Missing field -> hidden
    expect(buttons()).toEqual([]);

    // Matching field -> visible
    act(() => document.getElementById("set-pro")?.click());
    expect(buttons()).toContain("Send feedback");

    // Non-matching field -> hidden
    act(() => document.getElementById("set-free")?.click());
    expect(buttons()).toEqual([]);
  });

  it("suppresses keyboard shortcuts while hidden by targeting but keeps programmatic open() working when access.show is true", async () => {
    const targeting: WidgetTargeting = {
      includePaths: ["/app/**"],
      excludePaths: [],
      devices: ["desktop", "tablet", "mobile"],
      segments: [],
    };
    const { transport } = makeAccessTransport({ show: true, targeting });
    window.history.replaceState({}, "", "/pricing");

    function Controls() {
      const { open } = useTellfixWidget();
      return (
        <button type="button" id="open-widget" onClick={open}>
          Open
        </button>
      );
    }

    await act(async () => {
      root.render(
        <TellfixProvider transport={transport}>
          <Controls />
          <TellfixWidget />
        </TellfixProvider>,
      );
      await Promise.resolve();
    });

    expect(buttons()).toEqual([]);

    // Shortcut must stay inactive while hidden by targeting
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", altKey: true, shiftKey: true, bubbles: true }));
    });
    await uiReady();
    expect(buttons()).toEqual([]);

    // Programmatic open() still works because access.show is true
    act(() => document.getElementById("open-widget")?.click());
    await uiReady();
    expect(buttons().some((l) => l.startsWith("Screenshot"))).toBe(true);
  });

  it("keeps the fixed notice off a page the rules hide the widget on", async () => {
    const { transport } = makeAccessTransport({ show: true, targeting: { excludePaths: ["/checkout"] } });
    const fixedReports = async () => ({ count: 1, message: null, dismiss: () => {} });
    window.history.replaceState({}, "", "/checkout");

    await act(async () => {
      root.render(
        <TellfixProvider transport={{ ...transport, fixedReports }}>
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    await uiReady();
    expect(shadow()?.textContent ?? "").not.toContain("Fixed since you reported it");

    await act(async () => window.history.pushState({}, "", "/home"));
    await uiReady();
    expect(shadow()?.textContent).toContain("Fixed since you reported it");
  });

  it("lets a router navigate from an insertion effect, as Next.js does", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const { transport } = makeAccessTransport({ show: true, targeting: { excludePaths: ["/checkout"] } });
    function Router() {
      const [path, setPath] = useState("/");
      useInsertionEffect(() => window.history.pushState({}, "", path), [path]);
      return <button type="button" id="to-checkout" onClick={() => setPath("/checkout")} />;
    }

    await act(async () => {
      root.render(
        <TellfixProvider transport={transport}>
          <Router />
          <TellfixWidget />
        </TellfixProvider>,
      );
    });
    expect(buttons()).toContain("Send feedback");
    await act(async () => document.getElementById("to-checkout")?.click());
    expect(buttons()).toEqual([]);
    expect(errors.mock.calls.filter(([message]) => String(message).includes("useInsertionEffect"))).toEqual([]);
    errors.mockRestore();
  });
});
