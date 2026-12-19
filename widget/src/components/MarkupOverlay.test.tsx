import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mark } from "@tellfix/core";
import { MarkupOverlay } from "./MarkupOverlay.tsx";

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

/** Arm the text tool, click the surface and type into the box that opens. */
function typeNote(text: string) {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "t" }));
  });
  const surface = container.firstElementChild;
  act(() => {
    surface?.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, clientX: 40, clientY: 60 }),
    );
  });
  const input = container.querySelector("input");
  if (!input) throw new Error("text box did not open");
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setValue?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** A pointer event as a given pointer: jsdom has no PointerEvent, and React
 *  reads these fields off whatever event arrives. */
const pointerAs = (
  target: Element,
  type: string,
  p: { id: number; primary: boolean; kind: string },
  x: number,
  y: number,
) =>
  act(() => {
    const e = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
    Object.defineProperty(e, "pointerId", { value: p.id });
    Object.defineProperty(e, "isPrimary", { value: p.primary });
    Object.defineProperty(e, "pointerType", { value: p.kind });
    target.dispatchEvent(e);
  });

const next = () =>
  Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Next");

describe("MarkupOverlay", () => {
  it("keeps a note that's still being typed when the user presses Next", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={() => {}} />);
    });

    typeNote("this is broken");
    act(() => next()?.click());

    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ kind: "text", text: "this is broken", x: 40, y: 60 }),
    ]);
  });

  it("drops an empty text box rather than sending a blank mark", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={() => {}} />);
    });

    typeNote("   ");
    act(() => next()?.click());

    expect(onDone).toHaveBeenCalledWith([]);
  });

  it("keeps a stroke with the finger that began it when a second one lands", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild!;
    const touch = (type: string, id: number, primary: boolean, x: number, y: number) =>
      pointerAs(surface, type, { id, primary, kind: "touch" }, x, y);

    // the box tool is armed by default
    touch("pointerdown", 1, true, 10, 10);
    touch("pointerdown", 2, false, 300, 300); // a second finger, or a palm
    touch("pointermove", 2, false, 400, 400);
    touch("pointermove", 1, true, 100, 80);
    touch("pointerup", 2, false, 400, 400); // lifting it doesn't end the stroke
    touch("pointermove", 1, true, 110, 90);
    touch("pointerup", 1, true, 110, 90);
    act(() => next()?.click());

    expect(onDone.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ kind: "box", x: 10, y: 10, width: 100, height: 80 }),
    ]);
  });

  it("keeps a pen stroke when a palm comes down beside it", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild!;
    const pen = { id: 7, primary: true, kind: "pen" };
    // the first touch is the primary *touch*, while the pen is still down
    const palm = { id: 8, primary: true, kind: "touch" };

    pointerAs(surface, "pointerdown", pen, 20, 30);
    pointerAs(surface, "pointerdown", palm, 250, 400);
    pointerAs(surface, "pointermove", palm, 260, 420);
    pointerAs(surface, "pointermove", pen, 120, 90);
    pointerAs(surface, "pointerup", palm, 260, 420);
    pointerAs(surface, "pointerup", pen, 120, 90);
    act(() => next()?.click());

    expect(onDone.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ kind: "box", x: 20, y: 30, width: 100, height: 60 }),
    ]);
  });

  it("lets a new stroke start when the last one's pointerup never arrived", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild!;

    pointerAs(surface, "pointerdown", { id: 1, primary: true, kind: "touch" }, 5, 5);
    // released off-screen, uncaptured: no pointerup. The next touch is primary.
    const fresh = { id: 2, primary: true, kind: "touch" };
    pointerAs(surface, "pointerdown", fresh, 30, 40);
    pointerAs(surface, "pointermove", fresh, 90, 100);
    pointerAs(surface, "pointerup", fresh, 90, 100);
    act(() => next()?.click());

    expect(onDone.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ kind: "box", x: 30, y: 40, width: 60, height: 60 }),
    ]);
  });

  it("arms the blur tool via toolbar button or b shortcut, drags a BlurMark, and supports undo and select+delete", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    act(() => {
      root.render(<MarkupOverlay capturePending onDone={onDone} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild as HTMLElement;
    const blurButton = container.querySelector<HTMLButtonElement>('button[aria-label="Blur"]');
    expect(blurButton).toBeTruthy();
    expect(blurButton?.getAttribute("aria-pressed")).toBe("false");

    // Pressing b arms blur with crosshair cursor and aria-pressed="true"
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "b" }));
    });
    expect(blurButton?.getAttribute("aria-pressed")).toBe("true");
    expect(surface.className).toContain("cursor-crosshair");

    // Drag a blur rectangle while capturePending is true
    const mouse = { id: 1, primary: true, kind: "mouse" };
    pointerAs(surface, "pointerdown", mouse, 20, 30);
    pointerAs(surface, "pointermove", mouse, 140, 70);
    pointerAs(surface, "pointerup", mouse, 140, 70);

    // While screenshotUrl has not arrived, renders an opaque neutral placeholder rect
    const overlaySvg = surface.querySelector(":scope > svg");
    const rect = overlaySvg?.querySelector("rect");
    expect(rect?.getAttribute("x")).toBe("20");
    expect(rect?.getAttribute("y")).toBe("30");
    expect(rect?.getAttribute("width")).toBe("120");
    expect(rect?.getAttribute("height")).toBe("40");
    expect(rect?.getAttribute("fill")).not.toBe("none");

    // Draw a second blur mark, then undo it with Cmd+Z
    pointerAs(surface, "pointerdown", mouse, 200, 100);
    pointerAs(surface, "pointermove", mouse, 280, 140);
    pointerAs(surface, "pointerup", mouse, 280, 140);
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(2);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true }));
    });
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(1);

    // Select the remaining blur mark with v and delete it with Backspace
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "v" }));
    });
    pointerAs(surface, "pointerdown", mouse, 50, 50);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace" }));
    });
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(0);

    // Clicking the Blur toolbar button arms blur again and commits on Next
    act(() => blurButton?.click());
    expect(blurButton?.getAttribute("aria-pressed")).toBe("true");
    pointerAs(surface, "pointerdown", mouse, 15, 25);
    pointerAs(surface, "pointermove", mouse, 115, 65);
    pointerAs(surface, "pointerup", mouse, 115, 65);
    act(() => next()?.click());

    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ kind: "blur", x: 15, y: 25, width: 100, height: 40 }),
    ]);
  });

  it("supports Redo via Cmd+Shift+Z, Ctrl+Shift+Z, Ctrl+Y, and toolbar button, and clears redo stack on new commit", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild as HTMLElement;
    const overlaySvg = surface.querySelector(":scope > svg");
    const mouse = { id: 1, primary: true, kind: "mouse" };
    const undoBtn = () => container.querySelector<HTMLButtonElement>('button[aria-label="Undo (⌘Z)"]');
    const redoBtn = () => container.querySelector<HTMLButtonElement>('button[aria-label="Redo (⇧⌘Z)"]');

    expect(undoBtn()?.disabled).toBe(true);
    expect(redoBtn()?.disabled).toBe(true);

    // Draw two boxes
    pointerAs(surface, "pointerdown", mouse, 10, 10);
    pointerAs(surface, "pointermove", mouse, 60, 50);
    pointerAs(surface, "pointerup", mouse, 60, 50);

    pointerAs(surface, "pointerdown", mouse, 100, 100);
    pointerAs(surface, "pointermove", mouse, 180, 160);
    pointerAs(surface, "pointerup", mouse, 180, 160);

    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(2);
    expect(undoBtn()?.disabled).toBe(false);
    expect(redoBtn()?.disabled).toBe(true);

    // Undo twice with Cmd+Z
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true }));
    });
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(1);
    expect(redoBtn()?.disabled).toBe(false);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true }));
    });
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(0);
    expect(undoBtn()?.disabled).toBe(true);

    // Redo with Cmd+Shift+Z
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, shiftKey: true }));
    });
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(1);

    // Redo with Ctrl+Y
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "y", ctrlKey: true }));
    });
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(2);
    expect(redoBtn()?.disabled).toBe(true);

    // Undo and redo via toolbar button and Ctrl+Shift+Z
    act(() => undoBtn()?.click());
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(1);
    act(() => redoBtn()?.click());
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(2);

    act(() => undoBtn()?.click());
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Z", ctrlKey: true, shiftKey: true }));
    });
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(2);

    // Undo once, then draw a new box -> redo stack clears
    act(() => undoBtn()?.click());
    expect(redoBtn()?.disabled).toBe(false);
    pointerAs(surface, "pointerdown", mouse, 200, 200);
    pointerAs(surface, "pointermove", mouse, 260, 250);
    pointerAs(surface, "pointerup", mouse, 260, 250);
    expect(redoBtn()?.disabled).toBe(true);
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(2);

    act(() => next()?.click());
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone.mock.calls[0]?.[0]).toHaveLength(2);
  });

  it("loads initialMarks for re-editing and prompts Discard annotations? only when dirty", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    const onCancel = vi.fn();
    const existing: Mark = { kind: "box", id: "m1", color: "#ef4444", x: 10, y: 10, width: 50, height: 40 };

    // Clean overlay cancels immediately on Cancel button
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={onCancel} />);
    });
    const cancelBtn = () => container.querySelector<HTMLButtonElement>('button[aria-label="Cancel (Esc)"]');
    act(() => cancelBtn()?.click());
    expect(onCancel).toHaveBeenCalledTimes(1);

    // Overlay with initialMarks renders them and cancels immediately if unchanged
    onCancel.mockClear();
    act(() => {
      root.render(<MarkupOverlay key="reedit" initialMarks={[existing]} onDone={onDone} onCancel={onCancel} />);
    });
    const surface = container.firstElementChild as HTMLElement;
    expect(surface.querySelectorAll(":scope > svg rect")).toHaveLength(1);
    act(() => cancelBtn()?.click());
    expect(onCancel).toHaveBeenCalledTimes(1);

    // Drawing a mark makes it dirty -> Escape prompts Discard annotations?
    onCancel.mockClear();
    const mouse = { id: 1, primary: true, kind: "mouse" };
    pointerAs(surface, "pointerdown", mouse, 80, 80);
    pointerAs(surface, "pointermove", mouse, 140, 120);
    pointerAs(surface, "pointerup", mouse, 140, 120);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onCancel).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Discard annotations?");

    // Keep editing dismisses the confirmation bar
    const keepBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Keep editing",
    );
    act(() => keepBtn?.click());
    expect(container.textContent).not.toContain("Discard annotations?");
    expect(onCancel).not.toHaveBeenCalled();

    // Cancel again -> Discard confirms and calls onCancel
    act(() => cancelBtn()?.click());
    expect(container.textContent).toContain("Discard annotations?");
    const discardBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Discard",
    );
    act(() => discardBtn?.click());
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("prompts Discard annotations? when open text is present on Escape or Cancel", () => {
    const onCancel = vi.fn();
    act(() => {
      root.render(<MarkupOverlay onDone={() => {}} onCancel={onCancel} />);
    });

    typeNote("unsaved note");
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onCancel).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Discard annotations?");

    const discardBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Discard",
    );
    act(() => discardBtn?.click());
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
