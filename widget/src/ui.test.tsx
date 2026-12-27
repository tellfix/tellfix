import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Annotations, Importance, Mark } from "@tellfix/core";
import {
  TellfixShadow,
  Chooser,
  clearStoredDraft,
  Composer,
  createShadowHost,
  FeatureComposer,
  Launcher,
  RecordOverlay,
  Result,
  useMultibandVolume,
  widgetCss,
} from "./ui.ts";
import { panelClass, type Position } from "./lib/position.ts";
import { HOST_CSS } from "./lib/shadow-host.ts";
import { TELLFIX_HOST_ID, TellfixWidget, isTellfixEvent } from "./index.ts";
import { TellfixProvider } from "@tellfix/react";

// The screens through the public `./ui` entry, each rendered on its own with
// nothing but its props: no widget, no store, no Tellfix instance.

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
  vi.useRealTimers();
});

const render = (node: React.ReactNode) => act(() => root.render(node));
const button = (label: string) =>
  Array.from(container.querySelectorAll("button")).find((b) =>
    (b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "").startsWith(label),
  );
function typeInto(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
const pointer = (type: string, target: Element, x: number, y: number) =>
  act(() => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
  });

describe("TellfixShadow", () => {
  const host = () => document.querySelector<HTMLElement>("[data-tellfix-host]");

  it("renders a screen into a styled, themed shadow root on <body>, and takes it away again", () => {
    render(
      <TellfixShadow theme="light">
        <Launcher position="bottom-left" onClick={() => {}} />
      </TellfixShadow>,
    );
    const shadow = host()?.shadowRoot;
    expect(host()?.parentElement).toBe(document.body);
    // (vitest leaves `?inline` CSS empty; shadow-css.test.ts covers its content)
    // the host's pin (lib/shadow-host.ts), then the screens' stylesheet
    expect(shadow?.querySelector("style")?.textContent).toBe(HOST_CSS);
    expect(shadow?.querySelector(".bb-root > style")?.textContent).toBe(widgetCss);
    const rootEl = shadow?.querySelector(".bb-root");
    expect(rootEl?.classList.contains("dark")).toBe(false);
    // the hook a page themes it through
    expect(rootEl?.getAttribute("part")).toBe("root");
    expect(shadow?.querySelector("button")?.getAttribute("aria-label")).toBe("Send feedback");
    // nothing landed in the host's own tree
    expect(container.innerHTML).toBe("");

    render(null);
    expect(host()).toBeNull();
  });

  it("sits beside the widget without taking its id, and its events still count as Tellfix's", async () => {
    render(
      <TellfixProvider transport={{ send: async () => ({ id: "r1" }) }}>
        <TellfixWidget />
        <TellfixShadow>
          <Launcher position="top-left" onClick={() => {}} />
        </TellfixShadow>
      </TellfixProvider>,
    );
    const hosts = Array.from(document.querySelectorAll<HTMLElement>("[data-tellfix-host]"));
    expect(hosts).toHaveLength(2);
    // One element with the widget's id: getElementById(TELLFIX_HOST_ID) is the widget.
    expect(document.querySelectorAll(`#${TELLFIX_HOST_ID}`)).toHaveLength(1);
    const standalone = hosts.find((h) => h.id !== TELLFIX_HOST_ID);
    expect(standalone?.id).toBe("");

    // A host's focus trap lets keys typed in the standalone surface through.
    const button = standalone?.shadowRoot?.querySelector("button");
    let seen: boolean | null = null;
    const onKey = (e: KeyboardEvent) => {
      seen = isTellfixEvent(e);
    };
    document.addEventListener("keydown", onKey);
    button?.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, composed: true }));
    document.removeEventListener("keydown", onKey);
    expect(seen).toBe(true);
    // let the widget's lazy UI land before the next test unmounts it
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  });

  it("uses the host it is given, so a draft can exclude it before anything renders", () => {
    const given = createShadowHost();
    render(
      <TellfixShadow host={given}>
        <p>inside</p>
      </TellfixShadow>,
    );
    expect(host()).toBe(given.element);
    expect(given.container.classList.contains("dark")).toBe(true);
    expect(given.container.textContent).toContain("inside");
  });
});

describe("the exported screens", () => {
  it("Launcher opens through its callback", () => {
    const onClick = vi.fn();
    render(<Launcher position="top-right" onClick={onClick} />);
    act(() => button("Send feedback")?.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("Chooser offers what its props allow and reports the pick", () => {
    const onScreenshot = vi.fn();
    const onFeature = vi.fn();
    const props = {
      position: "bottom-right" as const,
      onScreenshot,
      onRecord: () => {},
      onCancel: () => {},
    };
    render(<Chooser {...props} canRecord={false} />);
    expect(button("Record")).toBeUndefined();
    expect(button("Suggest a feature")).toBeUndefined();

    render(<Chooser {...props} canRecord onFeature={onFeature} />);
    expect(button("Record")).toBeDefined();
    expect(button("Full page")).toBeUndefined();
    act(() => button("Screenshot")?.click());
    act(() => button("Suggest a feature")?.click());
    expect(onScreenshot).toHaveBeenCalledTimes(1);
    expect(onFeature).toHaveBeenCalledTimes(1);

    const onFullPageScreenshot = vi.fn();
    render(<Chooser {...props} canRecord onFeature={onFeature} onFullPageScreenshot={onFullPageScreenshot} />);
    expect(button("Full page")).toBeDefined();
    act(() => button("Full page")?.click());
    expect(onFullPageScreenshot).toHaveBeenCalledTimes(1);
    expect(onScreenshot).toHaveBeenCalledTimes(1);
  });

  it("Composer hands back what the user typed", () => {
    const onSubmit = vi.fn<(text: string, audio: Blob | null) => void>();
    render(<Composer screenshotUrl="blob:shot" position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} />);
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:shot");
    act(() => button("Prefer to type?")?.click());
    act(() => typeInto(container.querySelector("textarea")!, "The total is wrong"));
    act(() => button("Send")?.click());
    expect(onSubmit).toHaveBeenCalledWith("The total is wrong", null);
    // keeps nothing in the host page's storage unless asked
    expect(Object.keys(sessionStorage).filter((k) => k.startsWith("tellfix:draft"))).toEqual([]);
  });

  it("Composer doesn't send on Cmd+Enter while the user is on its discard question", () => {
    const onSubmit = vi.fn();
    render(<Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} />);
    act(() => button("Prefer to type?")?.click());
    const box = container.querySelector("textarea")!;
    act(() => typeInto(box, "The total is wrong"));
    act(() => button("Close")?.click());
    const cmdEnter = (target: Element) =>
      act(() => {
        target.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
      });
    cmdEnter(button("Discard")!);
    expect(onSubmit).not.toHaveBeenCalled();
    cmdEnter(box);
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("Composer given a draftScope keeps the words for that scope until told to forget them", () => {
    render(
      <Composer
        screenshotUrl="blob:shot"
        position="bottom-right"
        onCancel={() => {}}
        onSubmit={() => {}}
        draftScope="pk_a"
      />,
    );
    act(() => button("Prefer to type?")?.click());
    act(() => typeInto(container.querySelector("textarea")!, "The total is wrong"));
    act(() => button("Send")?.click());
    expect(JSON.parse(sessionStorage.getItem("tellfix:draft:pk_a") ?? "null")).toMatchObject({
      kind: "bug",
      text: "The total is wrong",
    });

    // another project's screen starts empty; the same project's comes back filled in
    render(
      <Composer
        screenshotUrl="blob:shot"
        position="bottom-right"
        onCancel={() => {}}
        onSubmit={() => {}}
        draftScope="pk_b"
        key="b"
      />,
    );
    expect(container.querySelector("textarea")).toBeNull();
    render(
      <Composer
        screenshotUrl="blob:shot"
        position="bottom-right"
        onCancel={() => {}}
        onSubmit={() => {}}
        draftScope="pk_a"
        key="a"
      />,
    );
    expect(container.querySelector("textarea")?.value).toBe("The total is wrong");

    clearStoredDraft("pk_a");
    expect(sessionStorage.getItem("tellfix:draft:pk_a")).toBeNull();
  });

  it("Composer skips the mic when the recording already caught the user's voice", () => {
    render(<Composer sessionReady voiceCaptured position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />);
    expect(button("Record a voice note")).toBeUndefined();
    expect(container.textContent).toContain("Session recorded with voice");
  });

  it("Composer renders a static recording or replay preview without a Play overlay and shows accurate status copy", () => {
    render(
      <Composer
        screenshotUrl="blob:frame"
        sessionReady
        sessionSource="recording"
        position="bottom-right"
        onCancel={() => {}}
        onSubmit={() => {}}
      />,
    );
    const recordingImg = container.querySelector("img");
    expect(recordingImg?.getAttribute("alt")).toBe("Recording preview");
    expect(recordingImg?.parentElement?.querySelector("svg")).toBeNull();
    expect(recordingImg?.parentElement?.querySelector("span")).toBeNull();
    expect(container.textContent).toContain("✓ Session recorded - it will replay in the dashboard.");

    render(
      <Composer
        screenshotUrl="blob:frame"
        sessionReady
        sessionSource="replay"
        position="bottom-right"
        onCancel={() => {}}
        onSubmit={() => {}}
      />,
    );
    const replayImg = container.querySelector("img");
    expect(replayImg?.getAttribute("alt")).toBe("Replay preview");
    expect(replayImg?.parentElement?.querySelector("svg")).toBeNull();
    expect(replayImg?.parentElement?.querySelector("span")).toBeNull();
    expect(container.textContent).toContain("✓ Replay attached - it will replay in the dashboard.");

    render(
      <Composer sessionReady sessionSource="replay" position="bottom-right" onCancel={() => {}} onSubmit={() => {}} />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("✓ Replay attached - it will replay in the dashboard.");

    render(
      <Composer
        screenshotUrl="blob:frame"
        sessionReady
        position="bottom-right"
        onCancel={() => {}}
        onSubmit={() => {}}
      />,
    );
    const defaultImg = container.querySelector("img");
    expect(defaultImg?.getAttribute("alt")).toBe("Recording preview");
    expect(defaultImg?.parentElement?.querySelector("svg")).toBeNull();
    expect(container.textContent).toContain("✓ Session recorded - it will replay in the dashboard.");
  });

  it("FeatureComposer waits for words, and sends them with how much they matter", () => {
    const onSubmit = vi.fn<(text: string, audio: Blob | null, importance: Importance | undefined) => void>();
    const onScreenshot = vi.fn();
    render(
      <FeatureComposer
        position="bottom-right"
        onScreenshot={onScreenshot}
        onRemoveScreenshot={() => {}}
        onCancel={() => {}}
        onSubmit={onSubmit}
      />,
    );
    const sendBtn = button("Send idea")!;
    const textarea = container.querySelector("textarea")!;
    expect(sendBtn.disabled).toBe(false);
    act(() => sendBtn.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Describe your idea or record a voice note.");
    expect(document.activeElement).toBe(textarea);
    act(() => typeInto(textarea, "Dark mode"));
    expect(container.textContent).not.toContain("Describe your idea or record a voice note.");
    act(() => button("Blocking me")?.click());
    act(() => button("Add a screenshot")?.click());
    act(() => button("Send idea")?.click());
    expect(onScreenshot).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith("Dark mode", null, "critical");
    expect(Object.keys(sessionStorage).filter((k) => k.startsWith("tellfix:draft"))).toEqual([]);
  });

  it("Result says thanks and waits to be dismissed; an error waits to be dismissed", () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(<Result kind="success" id="abcdef123456" thanks="Got it" position="bottom-right" onClose={onClose} />);
    expect(container.textContent).toContain("Got it");
    // no id under the thanks: micro text the sender has no use for. It rides
    // on the panel for a host instead.
    expect(container.textContent).not.toContain("abcdef12");
    expect(container.firstElementChild?.getAttribute("data-report-id")).toBe("abcdef123456");
    act(() => vi.advanceTimersByTime(10000));
    expect(onClose).not.toHaveBeenCalled();
    act(() => button("Close")?.click());
    expect(onClose).toHaveBeenCalledTimes(1);

    render(<Result kind="error" message="Offline" position="bottom-right" onClose={onClose} />);
    act(() => vi.advanceTimersByTime(10000));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Offline");
  });

  it("RecordOverlay draws onto the recording's annotations and stops through its callback", () => {
    const shown: Mark[] = [];
    const annotations: Annotations = {
      show: (m) => void shown.push(m),
      undo: () => shown.pop() !== undefined,
      remove: (id) => {
        const i = shown.findIndex((m) => m.id === id);
        return i !== -1 && shown.splice(i, 1).length === 1;
      },
      count: () => shown.length,
      // A copy, as core returns: the overlay must not lean on a shared array.
      inView: () => shown.map((m) => ({ ...m, ...(m.kind === "box" ? { y: m.y - scrolled } : {}) })),
      clear: () => void shown.splice(0),
    };
    let scrolled = 0;
    const onStop = vi.fn();
    render(<RecordOverlay annotations={annotations} onStop={onStop} micActive={() => false} onMuteChange={() => {}} />);
    expect(button("Undo last mark")?.disabled).toBe(true);

    act(() => button("Box")?.click());
    const surface = container.querySelector(".cursor-crosshair")!;
    pointer("pointerdown", surface, 10, 20);
    pointer("pointermove", surface, 110, 80);
    pointer("pointerup", surface, 110, 80);
    expect(shown).toEqual([expect.objectContaining({ kind: "box", x: 10, y: 20, width: 100, height: 60 })]);
    expect(button("Undo last mark")?.disabled).toBe(false);

    // Each mark in view carries its own remove button, whatever tool is armed.
    const removes = () => container.querySelectorAll<HTMLButtonElement>('button[aria-label="Remove mark"]');
    expect(removes()).toHaveLength(1);
    // Outside the box's top-right corner (110, 20), clear of what it marks.
    expect(removes()[0]?.style.left).toBe("112px");
    expect(removes()[0]?.style.top).toBe("4px"); // 20 - 24, kept on screen

    // The page scrolls; the button rides the mark.
    scrolled = -100;
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
    act(() => {
      window.dispatchEvent(new Event("scroll"));
      vi.runAllTimers();
    });
    vi.useRealTimers();
    expect(removes()[0]?.style.top).toBe("96px"); // 120 - 24

    act(() => removes()[0]?.click());
    expect(shown).toEqual([]);
    expect(removes()).toHaveLength(0);
    expect(button("Undo last mark")?.disabled).toBe(true);

    act(() => button("Stop")?.click());
    expect(onStop).toHaveBeenCalledTimes(1);
  });
  it("RecordOverlay offers no remove buttons for a host's Annotations without remove()", () => {
    const shown: Mark[] = [{ kind: "box", id: "b", color: "#f00", x: 10, y: 40, width: 50, height: 50 }];
    const annotations: Annotations = {
      show: (m) => void shown.push(m),
      undo: () => shown.pop() !== undefined,
      count: () => shown.length,
      inView: () => [...shown],
      clear: () => void shown.splice(0),
    };
    render(
      <RecordOverlay annotations={annotations} onStop={() => {}} micActive={() => false} onMuteChange={() => {}} />,
    );
    act(() => button("Box")?.click());
    const surface = container.querySelector(".cursor-crosshair")!;
    pointer("pointerdown", surface, 100, 100);
    pointer("pointermove", surface, 150, 150);
    pointer("pointerup", surface, 150, 150);
    expect(container.querySelectorAll('button[aria-label="Remove mark"]')).toHaveLength(0);
  });

  it("RecordOverlay supports two-point click placement, keyboard reticle, Escape anchor cancel, and sr-only status", () => {
    const shown: Mark[] = [];
    const annotations: Annotations = {
      show: (m) => void shown.push(m),
      undo: () => shown.pop() !== undefined,
      count: () => shown.length,
      inView: () => [...shown],
      clear: () => void shown.splice(0),
    };
    render(
      <RecordOverlay annotations={annotations} onStop={() => {}} micActive={() => false} onMuteChange={() => {}} />,
    );

    const status = container.querySelector('[role="status"]');
    expect(status?.getAttribute("aria-live")).toBe("polite");

    // Arm Box tool
    act(() => button("Box")?.click());
    const surface = container.querySelector('[role="application"]') as HTMLElement;
    expect(surface).not.toBeNull();
    expect(surface.tabIndex).toBe(0);

    // Two-point click placement (no dragging)
    pointer("pointerdown", surface, 30, 40);
    pointer("pointerup", surface, 30, 40);
    expect(shown).toHaveLength(0);
    expect(container.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();
    expect(status?.textContent).toContain("Box start point set");

    pointer("pointermove", surface, 130, 100);
    pointer("pointerdown", surface, 130, 100);
    pointer("pointerup", surface, 130, 100);
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ kind: "box", x: 30, y: 40, width: 100, height: 60 });
    expect(status?.textContent).toContain("Box 1 created");

    // Escape cancels only pending anchor and keeps Box tool armed
    pointer("pointerdown", surface, 50, 50);
    pointer("pointerup", surface, 50, 50);
    expect(container.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[data-tellfix-anchor="true"]')).toBeNull();
    expect(container.querySelector('[role="application"]')).not.toBeNull();
    expect(status?.textContent).toContain("Placement cancelled");

    // Keyboard reticle creates an Arrow mark
    act(() => button("Arrow")?.click());
    const arrowSurface = container.querySelector('[role="application"]') as HTMLElement;
    act(() => arrowSurface.focus());
    const reticle = container.querySelector('[data-tellfix-reticle="true"]');
    expect(reticle).not.toBeNull();
    const startX = Number(reticle?.getAttribute("data-x"));
    const startY = Number(reticle?.getAttribute("data-y"));

    act(() => {
      arrowSurface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      arrowSurface.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true, cancelable: true }),
      );
      arrowSurface.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    });
    expect(shown).toHaveLength(2);
    expect(shown[1]).toMatchObject({
      kind: "arrow",
      x1: startX,
      y1: startY,
      x2: startX + 64,
      y2: startY,
    });
    // Numbered within its kind: the first arrow, though the second mark.
    expect(status?.textContent).toContain("Arrow 1 created");

    // Keyboard reticle places a Text mark
    act(() => button("Text")?.click());
    const textSurface = container.querySelector('[role="application"]') as HTMLElement;
    act(() => textSurface.focus());
    act(() => {
      textSurface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    const input = container.querySelector("input")!;
    expect(input).not.toBeNull();
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setValue?.call(input, "Check API");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(shown).toHaveLength(3);
    expect(shown[2]).toMatchObject({ kind: "text", text: "Check API" });
    expect(status?.textContent).toContain("Text note: Check API added");
    // The text box took focus with it; focus is back on the canvas, not the page.
    expect(document.activeElement).toBe(container.querySelector('[role="application"]'));
  });
});

describe("useMultibandVolume", () => {
  it("stays flat, one level per band, with no stream", () => {
    let levels: number[] = [];
    function Meter() {
      // eslint-disable-next-line react-hooks/globals -- a probe component: it hands the hook's result to the test
      levels = useMultibandVolume(null, { bands: 8 });
      return null;
    }
    render(<Meter />);
    expect(levels).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });
});

describe("corner panels", () => {
  const panels: Array<[string, (p: Position) => React.ReactNode]> = [
    [
      "Chooser",
      (p) => <Chooser position={p} canRecord onScreenshot={() => {}} onRecord={() => {}} onCancel={() => {}} />,
    ],
    ["Composer", (p) => <Composer position={p} onCancel={() => {}} onSubmit={() => {}} />],
    [
      "FeatureComposer",
      (p) => (
        <FeatureComposer
          position={p}
          onScreenshot={() => {}}
          onRemoveScreenshot={() => {}}
          onCancel={() => {}}
          onSubmit={() => {}}
        />
      ),
    ],
    ["Result", (p) => <Result kind="loading" position={p} />],
  ];

  it.each(panels)("%s grows out of its corner and never outgrows the screen", (_, panel) => {
    for (const p of ["bottom-right", "top-left"] as const) {
      render(panel(p));
      expect(container.firstElementChild?.className).toContain(panelClass(p));
    }
  });

  it("wraps a long error beside an icon that keeps its size", () => {
    const message =
      "Upload failed: 413 at https://api.tellfix.app/v1/ingest/projects/pk_live_8f3a9c2b7e1d4f6a0b5c3e9d7f2a1b8c/reports";
    render(<Result kind="error" message={message} position="bottom-right" onClose={() => {}} />);
    const line = container.querySelector("p");
    const icon = line?.querySelector("svg");
    const text = line?.querySelector("span");
    expect(icon?.getAttribute("class")).toContain("shrink-0");
    expect(text?.textContent).toBe(message);
    expect(text?.className).toContain("min-w-0");
    expect(text?.className).toContain("[overflow-wrap:anywhere]");
  });
});
