import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createTellfix,
  type Draft,
  type DraftState,
  type Mark,
  type Report,
} from "@tellfix/core";
import { TellfixShadow, createShadowHost, DraftMarkup, MarkupOverlay } from "./markup.ts";

// The markup step as a brick of its own, through the public `./markup` entry:
// over a plain image, over a core `Draft`, and the README's recipe with a real
// instance. No widget, no store, no launcher.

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

const render = (node: React.ReactNode) => act(() => root.render(node));
const findButton = (scope: ParentNode, label: string) =>
  Array.from(scope.querySelectorAll("button")).find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === label,
  );
/** Drag out a box with the default tool. */
function drawBox(scope: ParentNode, from: [number, number], to: [number, number]) {
  const surface = scope.querySelector(".cursor-crosshair");
  if (!surface) throw new Error("no drawing surface");
  const fire = (type: string, [x, y]: [number, number]) =>
    act(() => {
      surface.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
    });
  fire("pointerdown", from);
  fire("pointermove", to);
  fire("pointerup", to);
}

/** A `Draft` that records what the markup asks of it. */
function fakeDraft() {
  let state: DraftState = {
    screenshotUrl: null,
    baseScreenshotUrl: null,
    screenshotPending: false,
    screenshotFailed: false,
    hasSession: false,
    hasVoice: false,
    voiceUrl: null,
  };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<DraftState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const draft: Draft = {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    captureScreenshot: vi.fn(() => set({ screenshotPending: true })),
    markUp: vi.fn<(marks: Mark[]) => void>(),
    baseScreenshot: async () => null,
    clearVoice: vi.fn(),
    pointAt: () => null,
    startRecording: () => {
      throw new Error("not part of the markup step");
    },
    submit: async () => ({ id: "x" }),
    cancel: vi.fn(),
  };
  return { draft, set };
}

describe("MarkupOverlay over a plain image", () => {
  it("shows the image, and hands back what was drawn on it", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    render(
      <MarkupOverlay screenshotUrl="blob:design" hint="Circle what to change" onDone={onDone} onCancel={() => {}} />,
    );
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:design");
    expect(container.textContent).toContain("Circle what to change");

    drawBox(container, [20, 30], [220, 130]);
    act(() => findButton(container, "Next")?.click());
    expect(onDone).toHaveBeenCalledWith([
      expect.objectContaining({ kind: "box", x: 20, y: 30, width: 200, height: 100 }),
    ]);
  });

  it("undoes the last mark, and Escape cancels", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    const onCancel = vi.fn();
    render(<MarkupOverlay screenshotUrl="blob:design" onDone={onDone} onCancel={onCancel} />);
    drawBox(container, [0, 0], [50, 50]);
    expect(findButton(container, "Undo (⌘Z)")?.disabled).toBe(false);
    act(() => findButton(container, "Undo (⌘Z)")?.click());
    act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
    expect(onCancel).toHaveBeenCalledTimes(1);
    act(() => findButton(container, "Next")?.click());
    expect(onDone).toHaveBeenCalledWith([]);
  });

  it("closes only the colour popover on Escape and returns focus to the colour toggle button", () => {
    const onCancel = vi.fn();
    render(<MarkupOverlay screenshotUrl="blob:design" onDone={() => {}} onCancel={onCancel} />);

    const colourButton = findButton(container, "Colour");
    expect(colourButton).toBeDefined();
    expect(colourButton?.getAttribute("aria-expanded")).toBe("false");

    act(() => colourButton?.click());
    expect(colourButton?.getAttribute("aria-expanded")).toBe("true");
    const swatch = Array.from(container.querySelectorAll("button")).find((b) =>
      b.getAttribute("aria-label")?.startsWith("Colour #"),
    );
    expect(swatch).toBeDefined();
    swatch?.focus();
    expect(document.activeElement).toBe(swatch);

    act(() => {
      swatch?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(colourButton?.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(colourButton);
    expect(onCancel).not.toHaveBeenCalled();

    // A second Escape now cancels MarkupOverlay.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("cancels only MarkTextInput on Escape and keeps MarkupOverlay open", () => {
    const onCancel = vi.fn();
    render(<MarkupOverlay screenshotUrl="blob:design" onDone={() => {}} onCancel={onCancel} />);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "t" }));
    });
    const surface = container.querySelector(".cursor-text");
    act(() => {
      surface?.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, clientX: 50, clientY: 80 }),
      );
    });
    const input = container.querySelector("input");
    expect(input).not.toBeNull();

    act(() => {
      input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(container.querySelector("input")).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();

    // A second Escape now cancels MarkupOverlay.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("creates Box and Arrow marks with two single clicks (no dragging) and announces state via role=status", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    render(<MarkupOverlay screenshotUrl="blob:design" onDone={onDone} onCancel={() => {}} />);

    const surface = container.querySelector('[role="application"]') as HTMLElement;
    expect(surface).not.toBeNull();
    expect(surface.tabIndex).toBe(0);
    expect(surface.getAttribute("aria-label")).toContain("Box tool");

    const status = container.querySelector('[role="status"]');
    expect(status?.getAttribute("aria-live")).toBe("polite");

    const clickAt = (x: number, y: number) => {
      act(() => {
        surface.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: x, clientY: y }));
      });
      act(() => {
        surface.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: x, clientY: y }));
      });
    };

    // First click sets anchor point for Box
    clickAt(40, 50);
    expect(container.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();
    expect(status?.textContent).toContain("Box start point set");

    // Hover moves live preview without button held, second click commits
    act(() => {
      surface.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 160, clientY: 130 }));
    });
    clickAt(160, 130);
    expect(container.querySelector('[data-tellfix-anchor="true"]')).toBeNull();
    expect(status?.textContent).toContain("Box 1 created");

    // Switch to Arrow tool and place with two clicks
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    });
    clickAt(200, 100);
    expect(status?.textContent).toContain("Arrow start point set");
    clickAt(320, 180);
    expect(status?.textContent).toContain("Arrow 1 created");

    act(() => findButton(container, "Next")?.click());
    expect(onDone).toHaveBeenCalledWith([
      expect.objectContaining({ kind: "box", x: 40, y: 50, width: 120, height: 80 }),
      expect.objectContaining({ kind: "arrow", x1: 200, y1: 100, x2: 320, y2: 180 }),
    ]);
  });

  it("cancels only the pending anchor on Escape without closing MarkupOverlay", () => {
    const onCancel = vi.fn();
    const onDone = vi.fn<(marks: Mark[]) => void>();
    render(<MarkupOverlay screenshotUrl="blob:design" onDone={onDone} onCancel={onCancel} />);

    const surface = container.querySelector('[role="application"]') as HTMLElement;
    act(() => {
      surface.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 50, clientY: 60 }));
      surface.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, clientX: 50, clientY: 60 }));
    });
    expect(container.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();

    // First Escape cancels only the pending anchor
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[data-tellfix-anchor="true"]')).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Placement cancelled");

    // Second Escape closes MarkupOverlay
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("shows keyboard reticle on canvas focus, moves with Arrow/Shift/Alt keys, and creates Box, Arrow, and Text marks", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    render(<MarkupOverlay screenshotUrl="blob:design" onDone={onDone} onCancel={() => {}} />);

    const surface = container.querySelector('[role="application"]') as HTMLElement;
    act(() => surface.focus());

    const reticle = () => container.querySelector('[data-tellfix-reticle="true"]');
    expect(reticle()).not.toBeNull();
    const startX = Number(reticle()?.getAttribute("data-x"));
    const startY = Number(reticle()?.getAttribute("data-y"));

    // Place Box start point with Enter
    act(() => {
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(container.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();

    // Move right by 64px (Shift), down by 16px (default), right by 4px (Alt)
    act(() => {
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true, cancelable: true }));
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true }));
    });
    expect(Number(reticle()?.getAttribute("data-x"))).toBe(startX + 68);
    expect(Number(reticle()?.getAttribute("data-y"))).toBe(startY + 16);

    // Commit Box with Space
    act(() => {
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));
    });

    // Switch to Arrow and place via keyboard
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    });
    act(() => {
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true, cancelable: true }));
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });

    // Switch to Text, press Enter to open input, type note, commit with Enter
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "t" }));
    });
    act(() => {
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    const input = container.querySelector("input");
    expect(input).not.toBeNull();
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setValue?.call(input, "Login fails");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });

    act(() => findButton(container, "Next")?.click());
    expect(onDone).toHaveBeenCalledWith([
      expect.objectContaining({ kind: "box", x: startX, y: startY, width: 68, height: 16 }),
      expect.objectContaining({
        kind: "arrow",
        x1: startX + 68,
        y1: startY + 16,
        x2: startX + 68,
        y2: startY + 80,
      }),
      expect.objectContaining({ kind: "text", text: "Login fails", x: startX + 68, y: startY + 80 }),
    ]);
  });

  it("exposes committed marks as focusable buttons with focus rings, selection, and Delete removal", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    render(<MarkupOverlay screenshotUrl="blob:design" onDone={onDone} onCancel={() => {}} />);

    // The marks SVG stays out of the accessibility tree: the buttons name them
    const overlaySvg = container.querySelector('[role="application"] > svg');
    expect(overlaySvg?.getAttribute("aria-hidden")).toBe("true");

    // Draw a box and a text note
    drawBox(container, [20, 30], [140, 90]);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "t" }));
    });
    const surface = container.querySelector('[role="application"]') as HTMLElement;
    act(() => {
      surface.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 60, clientY: 160 }));
    });
    const input = container.querySelector("input")!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setValue?.call(input, "Login fails");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });

    const boxBtn = findButton(container, "Box 1");
    const textBtn = findButton(container, "Text note: Login fails");
    expect(boxBtn).toBeDefined();
    expect(textBtn).toBeDefined();
    expect(boxBtn?.getAttribute("aria-pressed")).toBe("false");

    // Focus Box 1 -> visible focus ring renders
    act(() => boxBtn?.focus());
    expect(container.querySelector('[data-tellfix-focus-ring="true"]')).not.toBeNull();

    // Activate Box 1 button -> selects it and announces via status
    act(() => boxBtn?.click());
    expect(boxBtn?.getAttribute("aria-pressed")).toBe("true");
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Box 1 selected");

    // Delete via Backspace -> removes Box 1 and announces deletion
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
    });
    expect(findButton(container, "Box 1")).toBeUndefined();
    expect(container.querySelector('[role="status"]')?.textContent).toContain("Box 1 deleted");

    // Select Text note and delete via toolbar Delete button
    act(() => textBtn?.click());
    const deleteBtn = findButton(container, "Delete (⌫)");
    expect(deleteBtn?.disabled).toBe(false);
    act(() => deleteBtn?.click());
    expect(findButton(container, "Text note: Login fails")).toBeUndefined();

    act(() => findButton(container, "Next")?.click());
    expect(onDone).toHaveBeenCalledWith([]);
  });
});

describe("MarkupOverlay two-point placement next to dragging", () => {
  const surfaceOf = () => container.querySelector('[role="application"]') as HTMLElement;
  const fire = (type: string, x: number, y: number) =>
    act(() => {
      surfaceOf().dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y }));
    });
  const nextMarks = (onDone: ReturnType<typeof vi.fn<(marks: Mark[]) => void>>) => {
    act(() => findButton(container, "Next")?.click());
    return onDone.mock.calls[0]?.[0];
  };

  it("draws a drag on its own after a stray click, dropping the anchor", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    render(<MarkupOverlay screenshotUrl="blob:design" onDone={onDone} onCancel={() => {}} />);

    fire("pointerdown", 40, 50);
    fire("pointerup", 40, 50);
    expect(container.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();

    // Pressing elsewhere commits nothing yet: it may still become a drag.
    fire("pointerdown", 300, 300);
    expect(onDone).not.toHaveBeenCalled();
    fire("pointermove", 400, 380);
    expect(container.querySelector('[data-tellfix-anchor="true"]')).toBeNull();
    fire("pointerup", 400, 380);

    expect(nextMarks(onDone)).toEqual([
      expect.objectContaining({ kind: "box", x: 300, y: 300, width: 100, height: 80 }),
    ]);
  });

  it("keeps the anchor when the second click lands on it", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    render(<MarkupOverlay screenshotUrl="blob:design" onDone={onDone} onCancel={() => {}} />);

    fire("pointerdown", 40, 50);
    fire("pointerup", 40, 50);
    fire("pointerdown", 42, 51);
    fire("pointerup", 42, 51);
    expect(container.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();

    fire("pointerdown", 140, 110);
    fire("pointerup", 140, 110);
    expect(nextMarks(onDone)).toEqual([
      expect.objectContaining({ kind: "box", x: 40, y: 50, width: 100, height: 60 }),
    ]);
  });

  it("keeps a stroke the browser cancels, as it always has", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    render(<MarkupOverlay screenshotUrl="blob:design" onDone={onDone} onCancel={() => {}} />);

    fire("pointerdown", 20, 30);
    fire("pointermove", 140, 90);
    fire("pointercancel", 140, 90);
    expect(container.querySelector('[data-tellfix-anchor="true"]')).toBeNull();
    expect(nextMarks(onDone)).toEqual([
      expect.objectContaining({ kind: "box", x: 20, y: 30, width: 120, height: 60 }),
    ]);
  });

  it("leaves the visible hint alone and speaks a repeated status again", () => {
    render(<MarkupOverlay screenshotUrl="blob:design" onDone={() => {}} onCancel={() => {}} />);
    const hint = "This is a snapshot of the page. Mark what's wrong, or hit Next";
    const status = () => container.querySelector('[role="status"]');

    drawBox(container, [20, 30], [140, 90]);
    expect(container.textContent).toContain(hint);
    expect(status()?.textContent).toContain("Box 1 created");
    expect(status()?.classList.contains("sr-only")).toBe(true);

    // Open a text box, close it empty, open another: the same words twice.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "t" }));
    });
    fire("pointerdown", 200, 200);
    const first = status()?.textContent;
    expect(first).toContain("Text input opened");
    fire("pointerdown", 220, 220);
    expect(container.querySelector("input")).toBeNull();
    fire("pointerdown", 240, 240);
    const second = status()?.textContent;
    expect(second?.trim()).toBe(first?.trim());
    expect(second).not.toBe(first);
  });

  it("hands focus back to the canvas when undo takes the focused mark away", () => {
    render(<MarkupOverlay screenshotUrl="blob:design" onDone={() => {}} onCancel={() => {}} />);
    drawBox(container, [20, 30], [140, 90]);
    const boxBtn = findButton(container, "Box 1");
    act(() => boxBtn?.focus());
    expect(document.activeElement).toBe(boxBtn);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true, bubbles: true, cancelable: true }));
    });
    expect(findButton(container, "Box 1")).toBeUndefined();
    expect(document.activeElement).toBe(surfaceOf());
  });
});

describe("DraftMarkup", () => {
  it("starts the draft's screenshot once, even under StrictMode, and shows it when it lands", () => {
    const { draft, set } = fakeDraft();
    render(
      <StrictMode>
        <DraftMarkup draft={draft} onDone={() => {}} onCancel={() => {}} />
      </StrictMode>,
    );
    expect(draft.captureScreenshot).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Freezing the page");

    act(() => set({ screenshotPending: false, screenshotUrl: "blob:frozen" }));
    expect(container.querySelector("img")?.getAttribute("src")).toBe("blob:frozen");
  });

  it("gives the marks to the draft, then to onDone", () => {
    const { draft } = fakeDraft();
    const onDone = vi.fn<(marks: Mark[]) => void>();
    render(<DraftMarkup draft={draft} onDone={onDone} onCancel={() => {}} />);
    drawBox(container, [10, 10], [90, 60]);
    act(() => findButton(container, "Next")?.click());

    const box = expect.objectContaining({ kind: "box", width: 80, height: 50 });
    expect(draft.markUp).toHaveBeenCalledWith([box]);
    expect(onDone).toHaveBeenCalledWith([box]);
  });

  it("leaves the screenshot alone with capture={false}, and the draft alone on cancel", () => {
    const { draft } = fakeDraft();
    const onCancel = vi.fn();
    render(<DraftMarkup draft={draft} capture={false} onDone={() => {}} onCancel={onCancel} />);
    act(() => findButton(container, "Cancel (Esc)")?.click());
    expect(draft.captureScreenshot).not.toHaveBeenCalled();
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(draft.cancel).not.toHaveBeenCalled();
  });

  it("rasterises through the instance's own capture loader", async () => {
    const rasteriser = vi.fn(() => Promise.reject(new Error("no CDN today")));
    const tellfix = createTellfix({
      transport: { send: async () => ({ id: "x" }) },
      loader: { rasteriser, recorder: () => Promise.reject(new Error("unused")) },
    });
    const draft = tellfix.draft();
    try {
      render(<DraftMarkup draft={draft} onDone={() => {}} onCancel={() => {}} />);
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(rasteriser).toHaveBeenCalled();
      // a loader that fails is a failed screenshot: the user can still mark up and go on
      expect(container.textContent).toContain("Couldn't grab the screenshot");
      expect(findButton(container, "Next")).toBeDefined();
    } finally {
      tellfix.destroy();
    }
  });

  it("files a report from a real draft in a styled shadow root (the README recipe)", async () => {
    const sent: Report[] = [];
    const tellfix = createTellfix({
      transport: {
        send: async (report) => {
          sent.push(report);
          return { id: "m1" };
        },
      },
    });
    const host = createShadowHost();
    const draft = tellfix.draft({ exclude: host.element });
    const onDone = vi.fn<(marks: Mark[]) => void>();
    // core names the page element under the marks; jsdom has no hit testing
    document.elementFromPoint = () => document.body;
    try {
      render(
        <TellfixShadow host={host}>
          <DraftMarkup draft={draft} onDone={onDone} onCancel={() => draft.cancel()} />
        </TellfixShadow>,
      );
      const shadow = host.element.shadowRoot!;
      expect(host.element.isConnected).toBe(true);
      expect(shadow.querySelector("style")).not.toBeNull();
      expect(draft.getState().screenshotPending).toBe(true);

      drawBox(shadow, [100, 100], [300, 200]);
      act(() => findButton(shadow, "Next")?.click());
      expect(onDone).toHaveBeenCalledTimes(1);

      await act(() => draft.submit({ text: "This chart is empty" }));
      expect(sent).toHaveLength(1);
      // the box became the report's region
      expect(sent[0]).toMatchObject({
        text: "This chart is empty",
        region: { x: 100, y: 100, width: 200, height: 100 },
      });
    } finally {
      tellfix.destroy();
      Reflect.deleteProperty(document, "elementFromPoint");
    }
  });
});
