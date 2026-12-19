import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Tellfix, Report, Transport } from "@tellfix/core";
import { mount, type WidgetHandle } from "./mount.tsx";

// The handle does not expose its instance; keep the ones mount() creates so a
// test can submit a report through it.
const created = vi.hoisted((): Tellfix[] => []);
vi.mock("@tellfix/core", async (importOriginal) => {
  const core = await importOriginal<typeof import("@tellfix/core")>();
  return {
    ...core,
    createTellfix: (options: Parameters<typeof core.createTellfix>[0]) => {
      const instance = core.createTellfix(options);
      created.push(instance);
      return instance;
    },
  };
});

const transport: Transport = { send: async () => ({ id: "r1" }) };
const originalConsoleError = console.error;

const shadow = () => document.getElementById("tellfix-widget")?.shadowRoot ?? null;
const labels = () =>
  Array.from(shadow()?.querySelectorAll("button") ?? []).map(
    (b) => b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "",
  );

/** Let the widget's lazily loaded UI chunk (`widget-ui.tsx`) arrive and render. */
const uiReady = () =>
  act(async () => {
    await import("./widget-ui.tsx");
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

let widget: WidgetHandle | null = null;

afterEach(() => {
  act(() => widget?.destroy());
  widget = null;
});

describe("mount", () => {
  it("with optIn, shows our launcher from enable() and hides it from disable(), remembering each", async () => {
    act(() => {
      widget = mount({ transport, optIn: true, optInScope: "pk_mount" });
    });
    await uiReady();
    expect(labels()).toEqual([]);
    expect(widget?.isEnabled()).toBe(false);

    act(() => widget?.enable());
    await uiReady();
    expect(widget?.isEnabled()).toBe(true);
    expect(labels()).toEqual(["Send feedback"]);
    expect(localStorage.getItem("tellfix:opt-in:pk_mount")).toBe("on");

    act(() => widget?.disable());
    expect(widget?.isEnabled()).toBe(false);
    expect(labels()).toEqual([]);
    expect(localStorage.getItem("tellfix:opt-in:pk_mount")).toBe("off");
  });

  it("puts the widget on the page and takes everything down again on destroy", async () => {
    act(() => {
      widget = mount({ transport });
    });
    await uiReady();

    expect(document.getElementById("tellfix-widget")).not.toBeNull();
    expect(document.querySelector("[data-tellfix-root]")).not.toBeNull();
    expect(labels()).toEqual(["Send feedback"]);
    expect(console.error).not.toBe(originalConsoleError);

    act(() => widget?.destroy());
    widget = null;
    expect(document.getElementById("tellfix-widget")).toBeNull();
    expect(document.querySelector("[data-tellfix-root]")).toBeNull();
    expect(console.error).toBe(originalConsoleError);
  });

  it("keeps the page's CSS off what it puts in the page's own DOM", async () => {
    act(() => {
      widget = mount({ transport });
    });
    await uiReady();

    // the React root's anchor renders nothing and takes no room
    const anchor = document.querySelector<HTMLElement>("[data-tellfix-root]");
    expect(anchor?.hidden).toBe(true);
    expect(anchor?.style.getPropertyValue("display")).toBe("none");
    expect(anchor?.style.getPropertyPriority("display")).toBe("important");

    // the shadow host is pinned before the UI's own stylesheet
    const first = shadow()?.firstElementChild;
    expect(first?.tagName).toBe("STYLE");
    expect(first?.textContent).toContain(":host{all:initial!important;");
  });

  it("opens and closes through the handle", async () => {
    act(() => {
      widget = mount({ transport, trigger: "manual", position: "top-left" });
    });
    expect(labels()).toEqual([]);

    act(() => widget?.open());
    await uiReady();
    expect(labels().some((l) => l.startsWith("Screenshot"))).toBe(true);

    act(() => widget?.close());
    expect(labels()).toEqual([]);
  });

  it("sends the fields set through the handle with the next report", async () => {
    const sent: Report[] = [];
    const recording: Transport = {
      send: async (report) => {
        sent.push(report);
        return { id: "r2" };
      },
    };
    act(() => {
      widget = mount({ transport: recording, trigger: "manual" });
    });

    widget?.setFields([{ label: "Clinic", value: "Acme Vet" }]);
    await act(async () => {
      await created.at(-1)?.draft().submit({ text: "broken" });
    });

    expect(sent[0]?.metadata.fields).toEqual([{ label: "Clinic", value: "Acme Vet" }]);
  });

  it("sends Sentry ids from window.Sentry, or from the handle, and none once turned off", async () => {
    const event = "a".repeat(32);
    Reflect.set(window, "Sentry", { lastEventId: () => event });
    const sent: Report[] = [];
    const recording: Transport = {
      send: async (r) => {
        sent.push(r);
        return { id: "r3" };
      },
    };
    try {
      await act(async () => {
        widget = mount({ transport: recording, trigger: "manual" });
      });
      const report = async () => {
        await act(async () => {
          await created.at(-1)?.draft().submit({ text: "broken" });
        });
        return sent.at(-1)?.metadata.sentry;
      };
      expect(await report()).toEqual({ eventId: event });
      widget?.setSentry({ eventId: "b".repeat(32) });
      expect(await report()).toEqual({ eventId: "b".repeat(32) });
      widget?.setSentry(false);
      expect(await report()).toBeUndefined();
    } finally {
      Reflect.deleteProperty(window, "Sentry");
    }
  });

  it("honours a start() made before the widget has rendered", async () => {
    await act(async () => {
      widget = mount({ transport, trigger: "manual" });
      widget.start("screenshot");
    });
    await uiReady();

    // The markup toolbar, not the chooser.
    expect(labels()).toContain("Next");
    expect(labels().some((l) => l.startsWith("Screenshot"))).toBe(false);
  });
});
