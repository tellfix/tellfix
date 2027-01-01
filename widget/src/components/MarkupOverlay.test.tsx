import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SHORTCUT_MODE_KEY, shortcutModePreference, type Mark } from "@tellfix/core";
import { ShortcutModeContext } from "../lib/shortcut-mode.ts";
import { MarkupOverlay } from "./MarkupOverlay.tsx";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  shortcutModePreference().set("single");
  localStorage.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  shortcutModePreference().set("single");
  localStorage.clear();
  vi.restoreAllMocks();
});

/** Arm the text tool, click the surface and type into the box that opens. */
function typeNote(text: string) {
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "t" }));
  });
  const surface = container.firstElementChild;
  act(() => {
    surface?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 40, clientY: 60 }));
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

const next = () => Array.from(container.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Next");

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

  it("disables character tool and color shortcuts in off mode while keeping Escape, Cmd/Ctrl+Z, Backspace, and Delete active", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    const onCancel = vi.fn();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={onCancel} />);
    });

    const surface = container.firstElementChild as HTMLElement;
    const boxBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Box"]')!;
    const selectBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Select"]')!;
    const colorBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Colour:"]')!;
    const shortcutsBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Keyboard shortcuts"]')!;

    // Default single mode hints and aria-keyshortcuts
    expect(boxBtn.getAttribute("title")).toBe("Box (r)");
    expect(boxBtn.getAttribute("aria-keyshortcuts")).toBe("r");
    expect(colorBtn.getAttribute("title")).toBe("Colour: Red (c)");
    expect(colorBtn.getAttribute("aria-keyshortcuts")).toBe("c");

    // Open shortcuts popover and choose Off
    act(() => shortcutsBtn.click());
    const offRadio = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')).find(
      (b) => b.textContent?.trim() === "Off",
    );
    expect(offRadio).toBeTruthy();
    act(() => offRadio?.click());

    expect(localStorage.getItem(SHORTCUT_MODE_KEY)).toBe("off");
    expect(boxBtn.getAttribute("title")).toBe("Box");
    expect(boxBtn.getAttribute("aria-keyshortcuts")).toBeNull();
    expect(colorBtn.getAttribute("title")).toBe("Colour: Red");
    expect(colorBtn.getAttribute("aria-keyshortcuts")).toBeNull();

    const initialColor = colorBtn.querySelector("span")?.style.background;
    // Pressing v, r, a, p, t, b, c does not switch tool or cycle color
    for (const key of ["v", "a", "p", "t", "b", "c"]) {
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key }));
      });
    }
    expect(boxBtn.getAttribute("aria-pressed")).toBe("true");
    expect(colorBtn.querySelector("span")?.style.background).toBe(initialColor);

    // Draw two boxes, undo one with Cmd+Z, select remaining via button click and delete with Backspace/Delete
    const mouse = { id: 1, primary: true, kind: "mouse" };
    pointerAs(surface, "pointerdown", mouse, 10, 10);
    pointerAs(surface, "pointermove", mouse, 80, 60);
    pointerAs(surface, "pointerup", mouse, 80, 60);

    pointerAs(surface, "pointerdown", mouse, 100, 100);
    pointerAs(surface, "pointermove", mouse, 180, 160);
    pointerAs(surface, "pointerup", mouse, 180, 160);

    const overlaySvg = surface.querySelector(":scope > svg");
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(2);

    // Cmd+Z still undoes
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true }));
    });
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(1);

    // Select via toolbar button and delete with Delete key
    act(() => selectBtn.click());
    pointerAs(surface, "pointerdown", mouse, 10, 30);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete" }));
    });
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(0);

    // Escape still cancels
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("requires Alt modifier in alt mode (including macOS Option codes) and updates hints", () => {
    act(() => {
      root.render(<MarkupOverlay onDone={() => {}} onCancel={() => {}} />);
    });

    const shortcutsBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Keyboard shortcuts"]')!;
    act(() => shortcutsBtn.click());
    const altRadio = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')).find(
      (b) => b.textContent?.trim() === "Alt + key",
    );
    act(() => altRadio?.click());

    const boxBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Box"]')!;
    const arrowBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Arrow"]')!;
    const colorBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Colour:"]')!;

    expect(boxBtn.getAttribute("title")).toBe("Box (Alt+R)");
    expect(boxBtn.getAttribute("aria-keyshortcuts")).toBe("Alt+R");
    expect(colorBtn.getAttribute("title")).toBe("Colour: Red (Alt+C)");
    expect(colorBtn.getAttribute("aria-keyshortcuts")).toBe("Alt+C");

    const initialColor = colorBtn.querySelector("span")?.style.background;

    // Unmodified presses do nothing
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "c" }));
    });
    expect(boxBtn.getAttribute("aria-pressed")).toBe("true");
    expect(arrowBtn.getAttribute("aria-pressed")).toBe("false");
    expect(colorBtn.querySelector("span")?.style.background).toBe(initialColor);

    // Alt+A (macOS Option+A produces "å" with code "KeyA") switches to Arrow
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "å", code: "KeyA", altKey: true }));
    });
    expect(arrowBtn.getAttribute("aria-pressed")).toBe("true");

    // Alt+C cycles colour
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "ç", code: "KeyC", altKey: true }));
    });
    expect(colorBtn.querySelector("span")?.style.background).not.toBe(initialColor);
  });

  it("persists shortcut mode across remounts and degrades cleanly when localStorage throws", () => {
    act(() => {
      root.render(<MarkupOverlay onDone={() => {}} onCancel={() => {}} />);
    });

    const shortcutsBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Keyboard shortcuts"]')!;
    act(() => shortcutsBtn.click());
    const offRadio = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')).find(
      (b) => b.textContent?.trim() === "Off",
    );
    act(() => offRadio?.click());
    expect(localStorage.getItem(SHORTCUT_MODE_KEY)).toBe("off");

    // Remount and verify preference persisted
    act(() => root.unmount());
    root = createRoot(container);
    act(() => {
      root.render(<MarkupOverlay onDone={() => {}} onCancel={() => {}} />);
    });
    const remountedBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Keyboard shortcuts"]')!;
    expect(remountedBtn.getAttribute("aria-label")).toBe("Keyboard shortcuts: Off");

    // Simulate storage throwing (private mode / sandboxed iframe)
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });

    act(() => remountedBtn.click());
    const altRadio = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')).find(
      (b) => b.textContent?.trim() === "Alt + key",
    );
    expect(() => {
      act(() => altRadio?.click());
    }).not.toThrow();
    expect(remountedBtn.getAttribute("aria-label")).toBe("Keyboard shortcuts: Alt + key");
  });

  it("keeps the mode in the store it is given, the project's own", () => {
    const project = shortcutModePreference("pk_markup");
    act(() => {
      root.render(
        <ShortcutModeContext value={project}>
          <MarkupOverlay onDone={() => {}} onCancel={() => {}} />
        </ShortcutModeContext>,
      );
    });
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label^="Keyboard shortcuts"]')!.click());
    const off = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')].find(
      (b) => b.textContent?.trim() === "Off",
    );
    act(() => off?.click());
    expect(localStorage.getItem("tellfix:shortcut-mode:pk_markup")).toBe("off");
    expect(localStorage.getItem(SHORTCUT_MODE_KEY)).toBeNull();
    expect(shortcutModePreference().get()).toBe("single");
    project.set("single");
  });

  it("ignores tool keys typed into a field, in a shadow root too, or composed by an IME", () => {
    act(() => {
      root.render(<MarkupOverlay onDone={() => {}} onCancel={() => {}} />);
    });
    const arrow = container.querySelector<HTMLButtonElement>('button[aria-label="Arrow"]')!;
    const host = document.createElement("div");
    container.appendChild(host);
    const input = document.createElement("input");
    host.attachShadow({ mode: "open" }).appendChild(input);

    act(() => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, composed: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", isComposing: true }));
    });
    expect(arrow.getAttribute("aria-pressed")).toBe("false");

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    });
    expect(arrow.getAttribute("aria-pressed")).toBe("true");
  });

  it("opens the shortcuts menu on the mode in use and moves between modes with the arrow keys", () => {
    act(() => {
      root.render(<MarkupOverlay onDone={() => {}} onCancel={() => {}} />);
    });
    const toggle = container.querySelector<HTMLButtonElement>('button[aria-label^="Keyboard shortcuts"]')!;
    expect(toggle.getAttribute("aria-haspopup")).toBe("menu");
    act(() => toggle.click());
    const menu = container.querySelector<HTMLElement>('[role="menu"][aria-label="Keyboard shortcuts"]')!;
    const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')];
    expect(items.map((b) => b.textContent?.trim())).toEqual(["Single keys", "Alt + key", "Off"]);
    expect(document.activeElement).toBe(items[0]);
    expect(items.map((b) => b.tabIndex)).toEqual([0, -1, -1]);

    const press = (key: string) =>
      act(() => {
        document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    press("ArrowDown");
    expect(document.activeElement).toBe(items[1]);
    press("End");
    expect(document.activeElement).toBe(items[2]);
    press("ArrowDown");
    expect(document.activeElement).toBe(items[0]);
    press("ArrowUp");
    expect(document.activeElement).toBe(items[2]);
    // moving isn't choosing
    expect(toggle.getAttribute("aria-label")).toBe("Keyboard shortcuts: Single keys");
  });

  it("supports redo via Cmd/Ctrl+Shift+Z, Ctrl+Y, and the Redo button, and clears redo on new marks", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild;
    if (!surface) throw new Error("surface missing");
    const mouse = { id: 1, primary: true, kind: "mouse" };
    const drawBox = (x1: number, y1: number, x2: number, y2: number) => {
      pointerAs(surface, "pointerdown", mouse, x1, y1);
      pointerAs(surface, "pointermove", mouse, x2, y2);
      pointerAs(surface, "pointerup", mouse, x2, y2);
    };
    const redoBtn = () => container.querySelector<HTMLButtonElement>('button[aria-label^="Redo"]');
    const undoBtn = () => container.querySelector<HTMLButtonElement>('button[aria-label^="Undo"]');
    const overlaySvg = surface.querySelector(":scope > svg");

    expect(undoBtn()?.disabled).toBe(true);
    expect(redoBtn()?.disabled).toBe(true);

    // Draw two boxes
    drawBox(10, 10, 80, 60);
    drawBox(100, 10, 180, 60);
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(2);
    expect(undoBtn()?.disabled).toBe(false);
    expect(redoBtn()?.disabled).toBe(true);

    // Undo twice
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true }));
    });
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(1);
    expect(redoBtn()?.disabled).toBe(false);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", ctrlKey: true }));
    });
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(0);

    // Redo with Cmd+Shift+Z restores first box (does NOT undo)
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, shiftKey: true }));
    });
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(1);

    // Redo with Ctrl+Y restores second box
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "y", ctrlKey: true }));
    });
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(2);
    expect(redoBtn()?.disabled).toBe(true);

    // Undo and redo via toolbar Redo button
    act(() => undoBtn()?.click());
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(1);
    expect(redoBtn()?.disabled).toBe(false);
    act(() => redoBtn()?.click());
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(2);

    // Undo once, then draw a new mark -> redo stack clears
    act(() => undoBtn()?.click());
    expect(redoBtn()?.disabled).toBe(false);
    drawBox(200, 20, 260, 70);
    expect(redoBtn()?.disabled).toBe(true);
    expect(overlaySvg?.querySelectorAll("rect")).toHaveLength(2);
  });

  it("closes at once with nothing drawn, and asks before throwing marks away", () => {
    const onCancel = vi.fn();
    act(() => {
      root.render(<MarkupOverlay onDone={() => {}} onCancel={onCancel} />);
    });
    const surface = container.firstElementChild;
    if (!surface) throw new Error("surface missing");
    const button = (name: string) =>
      Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name,
      );
    const escape = () =>
      act(() => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
        );
      });
    const question = () => container.querySelector('[role="alertdialog"]');

    // Nothing drawn: Cancel closes.
    act(() => button("Cancel (Esc)")?.click());
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(question()).toBeNull();

    // A box drawn: Cancel asks, and Keep editing keeps it.
    const mouse = { id: 1, primary: true, kind: "mouse" };
    pointerAs(surface, "pointerdown", mouse, 10, 10);
    pointerAs(surface, "pointermove", mouse, 80, 60);
    pointerAs(surface, "pointerup", mouse, 80, 60);
    act(() => button("Cancel (Esc)")?.click());
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(question()?.textContent).toContain("Discard your marks?");
    act(() => button("Keep editing")?.click());
    expect(question()).toBeNull();
    expect(surface.querySelectorAll(":scope > svg rect")).toHaveLength(1);

    // Escape asks too; Escape at the question keeps editing.
    escape();
    expect(question()).not.toBeNull();
    expect(onCancel).toHaveBeenCalledTimes(1);
    escape();
    expect(question()).toBeNull();
    expect(onCancel).toHaveBeenCalledTimes(1);

    // Discard does close.
    escape();
    act(() => button("Discard")?.click());
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it("drops only the note on Escape in an open text box", () => {
    const onCancel = vi.fn();
    const onDone = vi.fn<(marks: Mark[]) => void>();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={onCancel} />);
    });
    typeNote("oops");
    const input = container.querySelector("input");
    act(() => {
      input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    });
    expect(container.querySelector("input")).toBeNull();
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(onCancel).not.toHaveBeenCalled();
    act(() => next()?.click());
    expect(onDone).toHaveBeenCalledWith([]);
  });

  it("blocks drawing when captureFailed is true and exposes Retry capture and Continue without screenshot", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    const onRetryCapture = vi.fn();
    act(() => {
      root.render(<MarkupOverlay captureFailed onRetryCapture={onRetryCapture} onDone={onDone} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild as HTMLElement;
    const mouse = { id: 1, primary: true, kind: "mouse" };

    // Pointer strokes do not create marks
    pointerAs(surface, "pointerdown", mouse, 20, 20);
    pointerAs(surface, "pointermove", mouse, 120, 90);
    pointerAs(surface, "pointerup", mouse, 120, 90);
    expect(surface.querySelector(":scope > svg")?.querySelectorAll("rect")).toHaveLength(0);

    // Drawing tools, colour, undo, redo, delete are disabled; Cancel and Next stay enabled
    for (const label of ["Select", "Box", "Arrow", "Draw", "Text", "Blur"]) {
      const btn = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      expect(btn?.disabled).toBe(true);
    }
    expect(container.querySelector<HTMLButtonElement>('button[aria-label^="Colour"]')?.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('button[aria-label^="Undo"]')?.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('button[aria-label^="Redo"]')?.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('button[aria-label^="Delete"]')?.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('button[aria-label^="Cancel"]')?.disabled).toBe(false);
    expect(next()?.disabled).toBe(false);

    // Recovery alert bar shows Retry capture and Continue without screenshot
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Couldn't grab the screenshot");
    const buttons = Array.from(container.querySelectorAll("button"));
    const retryBtn = buttons.find((b) => b.textContent?.trim() === "Retry capture");
    const continueBtn = buttons.find((b) => b.textContent?.trim() === "Continue without screenshot");
    expect(retryBtn).toBeTruthy();
    expect(continueBtn).toBeTruthy();

    act(() => retryBtn?.click());
    expect(onRetryCapture).toHaveBeenCalledTimes(1);

    act(() => continueBtn?.click());
    expect(onDone).toHaveBeenCalledWith([]);
  });

  it("keeps the marks drawn while the page froze when the screenshot then fails", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    const render = (captureFailed: boolean) =>
      act(() => {
        root.render(
          <MarkupOverlay
            capturePending={!captureFailed}
            captureFailed={captureFailed}
            onRetryCapture={() => {}}
            onDone={onDone}
            onCancel={() => {}}
          />,
        );
      });
    render(false);
    const surface = container.firstElementChild as HTMLElement;
    const mouse = { id: 1, primary: true, kind: "mouse" };
    pointerAs(surface, "pointerdown", mouse, 20, 20);
    pointerAs(surface, "pointermove", mouse, 120, 90);
    pointerAs(surface, "pointerup", mouse, 120, 90);

    render(true);
    const continueBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Continue without screenshot",
    );
    // The box is still the report's region without a picture to bake it on.
    act(() => continueBtn?.click());
    act(() => next()?.click());
    expect(onDone).toHaveBeenCalledTimes(2);
    for (const [marks] of onDone.mock.calls) {
      expect(marks).toEqual([expect.objectContaining({ kind: "box", x: 20, y: 20, width: 100, height: 70 })]);
    }
  });

  it("finishes a stroke under way when the capture fails, and drops a lone first point", () => {
    const onDone = vi.fn<(marks: Mark[]) => void>();
    const render = (captureFailed: boolean) =>
      act(() => {
        root.render(
          <MarkupOverlay
            capturePending={!captureFailed}
            captureFailed={captureFailed}
            onDone={onDone}
            onCancel={() => {}}
          />,
        );
      });
    render(false);
    const surface = container.firstElementChild as HTMLElement;
    const mouse = { id: 1, primary: true, kind: "mouse" };

    // A click places a box's first point; the capture fails before the second.
    pointerAs(surface, "pointerdown", mouse, 300, 300);
    pointerAs(surface, "pointerup", mouse, 300, 300);
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();
    render(true);
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).toBeNull();

    // A drag under way when the capture fails still ends on release, rather
    // than leaving a half-drawn shape stuck on screen.
    render(false);
    pointerAs(surface, "pointerdown", mouse, 20, 20);
    pointerAs(surface, "pointermove", mouse, 120, 90);
    render(true);
    pointerAs(surface, "pointermove", mouse, 140, 100);
    pointerAs(surface, "pointerup", mouse, 140, 100);

    // And nothing new starts once it has failed.
    pointerAs(surface, "pointerdown", mouse, 400, 400);
    pointerAs(surface, "pointermove", mouse, 500, 500);
    pointerAs(surface, "pointerup", mouse, 500, 500);

    act(() => next()?.click());
    expect(onDone.mock.calls[0]?.[0]).toEqual([
      expect.objectContaining({ kind: "box", x: 20, y: 20, width: 120, height: 80 }),
    ]);
  });

  it("returns focus to the canvas when redo takes away the focused mark", () => {
    act(() => {
      root.render(<MarkupOverlay onDone={() => {}} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild as HTMLElement;
    const mouse = { id: 1, primary: true, kind: "mouse" };
    pointerAs(surface, "pointerdown", mouse, 20, 20);
    pointerAs(surface, "pointermove", mouse, 120, 90);
    pointerAs(surface, "pointerup", mouse, 120, 90);

    const markButton = () => container.querySelector<HTMLButtonElement>('[aria-label="Committed marks"] button');
    const press = (init: KeyboardEventInit) =>
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", init));
      });

    // Select and delete the box from its button, then undo the delete.
    act(() => markButton()?.focus());
    act(() => markButton()?.click());
    press({ key: "Delete" });
    expect(markButton()).toBeNull();
    press({ key: "z", metaKey: true });
    expect(markButton()).not.toBeNull();

    // Redo deletes it again while its button has focus.
    act(() => markButton()?.focus());
    press({ key: "z", metaKey: true, shiftKey: true });
    expect(markButton()).toBeNull();
    expect(document.activeElement).toBe(surface);
    expect(container.querySelector('[role="status"]')?.textContent?.trim()).toBe("Mark redone.");
  });

  it("redraws the blur canvas on ResizeObserver and window resize", () => {
    let roCallback: ResizeObserverCallback | null = null;
    let observers = 0;
    const observe = vi.fn();
    const disconnect = vi.fn();
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
        observers += 1;
      }
      observe = observe;
      unobserve = vi.fn();
      disconnect = disconnect;
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    let rectSize = { width: 800, height: 600 };
    const clearRect = vi.fn();
    const drawImage = vi.fn();
    const getContextSpy = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      return {
        canvas: this,
        clearRect,
        drawImage,
        save: vi.fn(),
        restore: vi.fn(),
        setTransform: vi.fn(),
        beginPath: vi.fn(),
        rect: vi.fn(),
        clip: vi.fn(),
        fillRect: vi.fn(),
        imageSmoothingEnabled: true,
      } as unknown as CanvasRenderingContext2D;
    });

    try {
      act(() => {
        root.render(
          <MarkupOverlay screenshotUrl="data:image/png;base64,iVBORw0KGgo=" onDone={() => {}} onCancel={() => {}} />,
        );
      });

      const img = container.querySelector("img");
      if (!img) throw new Error("img missing");
      Object.defineProperty(img, "naturalWidth", { value: 800, configurable: true });
      Object.defineProperty(img, "naturalHeight", { value: 600, configurable: true });
      vi.spyOn(img, "getBoundingClientRect").mockImplementation(
        () =>
          ({
            x: 0,
            y: 0,
            top: 0,
            left: 0,
            right: rectSize.width,
            bottom: rectSize.height,
            width: rectSize.width,
            height: rectSize.height,
            toJSON: () => ({}),
          }) as DOMRect,
      );

      act(() => {
        img.dispatchEvent(new Event("load"));
      });

      // Arm blur and draw a blur mark
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "b" }));
      });
      const surface = container.firstElementChild;
      if (!surface) throw new Error("surface missing");
      const mouse = { id: 1, primary: true, kind: "mouse" };
      pointerAs(surface, "pointerdown", mouse, 20, 30);
      pointerAs(surface, "pointermove", mouse, 80, 60);
      pointerAs(surface, "pointermove", mouse, 140, 90);
      pointerAs(surface, "pointerup", mouse, 140, 90);
      // Set up once for the canvas, not again on every frame of the drag.
      expect(observers).toBe(1);

      const canvas = container.querySelector("canvas");
      expect(canvas?.width).toBe(800);
      expect(canvas?.height).toBe(600);
      expect(observe).toHaveBeenCalledWith(img);

      // Resize via ResizeObserver
      rectSize = { width: 1024, height: 768 };
      act(() => {
        roCallback?.([], {} as ResizeObserver);
      });
      expect(canvas?.width).toBe(1024);
      expect(canvas?.height).toBe(768);

      // Resize via window resize event
      rectSize = { width: 640, height: 480 };
      act(() => {
        window.dispatchEvent(new Event("resize"));
      });
      expect(canvas?.width).toBe(640);
      expect(canvas?.height).toBe(480);
    } finally {
      getContextSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it("renders a dual-contrast two-layer selection outline when a mark is selected", () => {
    act(() => {
      root.render(<MarkupOverlay onDone={() => {}} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild;
    if (!surface) throw new Error("surface missing");
    const mouse = { id: 1, primary: true, kind: "mouse" };

    // Draw a box, then select it
    pointerAs(surface, "pointerdown", mouse, 20, 20);
    pointerAs(surface, "pointermove", mouse, 120, 90);
    pointerAs(surface, "pointerup", mouse, 120, 90);
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "v" }));
    });
    pointerAs(surface, "pointerdown", mouse, 20, 50);

    const outlineGroup = surface.querySelector('g[data-selection-outline="true"]');
    const rects = outlineGroup?.querySelectorAll("rect");
    expect(rects).toHaveLength(2);
    // Backing dark stroke sits beneath the dashed light stroke
    expect(rects?.[0]?.getAttribute("stroke")).toBe("rgba(0, 0, 0, 0.75)");
    expect(rects?.[0]?.getAttribute("stroke-dasharray")).toBeNull();
    expect(rects?.[1]?.getAttribute("stroke")).toBe("#ffffff");
    expect(rects?.[1]?.getAttribute("stroke-dasharray")).toBe("4 3");
  });

  it("applies standard focus-visible rings to every button in MarkupToolbar and recovery bar", () => {
    act(() => {
      root.render(<MarkupOverlay captureFailed onRetryCapture={() => {}} onDone={() => {}} onCancel={() => {}} />);
    });
    const failedButtons = Array.from(container.querySelectorAll("button"));
    expect(failedButtons.length).toBeGreaterThan(0);
    for (const btn of failedButtons) {
      expect(btn.className.split(/\s+/)).toContain("focus-ring");
      expect(btn.className).not.toContain("outline-none");
    }

    // Also open the colour picker in active mode and check swatch buttons
    act(() => {
      root.render(<MarkupOverlay onDone={() => {}} onCancel={() => {}} />);
    });
    const colourBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Colour"]');
    act(() => colourBtn?.click());
    const activeButtons = Array.from(container.querySelectorAll("button"));
    expect(activeButtons.length).toBeGreaterThan(failedButtons.length);
    for (const btn of activeButtons) {
      expect(btn.className.split(/\s+/)).toContain("focus-ring");
      expect(btn.className).not.toContain("outline-none");
    }
  });

  it("returns focus to the colour toggle button inside a shadow root when a colour swatch is chosen", () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const shadow = host.attachShadow({ mode: "open" });
    const mount = document.createElement("div");
    shadow.appendChild(mount);
    const shadowRoot = createRoot(mount);

    try {
      act(() => {
        shadowRoot.render(<MarkupOverlay onDone={() => {}} onCancel={() => {}} />);
      });
      const colorBtn = shadow.querySelector<HTMLButtonElement>('button[aria-label^="Colour:"]');
      if (!colorBtn) throw new Error("Colour button not found");

      act(() => colorBtn.click());
      expect(colorBtn.getAttribute("aria-expanded")).toBe("true");

      const blueSwatch = shadow.querySelector<HTMLButtonElement>('button[aria-label="Blue"]');
      if (!blueSwatch) throw new Error("Blue swatch button not found");
      act(() => blueSwatch.focus());
      expect(shadow.activeElement).toBe(blueSwatch);

      act(() => blueSwatch.click());
      expect(colorBtn.getAttribute("aria-expanded")).toBe("false");
      expect(colorBtn.getAttribute("aria-label")).toBe("Colour: Blue");
      expect(shadow.activeElement).toBe(colorBtn);
    } finally {
      act(() => shadowRoot.unmount());
      host.remove();
    }
  });

  it("returns focus to the open MarkTextInput when Keep editing or Escape dismisses DiscardStrip", () => {
    act(() => {
      root.render(<MarkupOverlay onDone={() => {}} onCancel={() => {}} />);
    });

    typeNote("unsaved note");
    const noteInput = container.querySelector<HTMLInputElement>('input[aria-label="Annotation note"]');
    if (!noteInput) throw new Error("MarkTextInput not found");

    const cancelBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Cancel (Esc)"]');
    if (!cancelBtn) throw new Error("Cancel button not found");

    // Open DiscardStrip and dismiss via Keep editing button
    act(() => cancelBtn.click());
    const keepBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Keep editing",
    );
    if (!keepBtn) throw new Error("Keep editing button not found");
    expect(document.activeElement).toBe(keepBtn);

    act(() => keepBtn.click());
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(document.activeElement).toBe(noteInput);

    // Reopen DiscardStrip and dismiss via Escape
    act(() => cancelBtn.click());
    expect(container.querySelector('[role="alertdialog"]')).not.toBeNull();
    act(() => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, composed: true }),
      );
    });
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(document.activeElement).toBe(noteInput);
  });

  it("closes immediately on Cancel or Escape when re-editing unchanged initialMarks, and asks Discard your changes? once modified", () => {
    const savedMarks: Mark[] = [{ kind: "box", id: "m1", color: "#dc2626", x: 20, y: 20, width: 100, height: 60 }];
    const onCancel = vi.fn();
    act(() => {
      root.render(<MarkupOverlay initialMarks={savedMarks} onDone={() => {}} onCancel={onCancel} />);
    });
    const surface = container.firstElementChild as HTMLElement;
    const button = (name: string) =>
      Array.from(container.querySelectorAll("button")).find(
        (b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name,
      );
    const question = () => container.querySelector('[role="alertdialog"]');

    // Unchanged re-edit: Cancel and Escape close immediately with no prompt.
    act(() => button("Cancel (Esc)")?.click());
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(question()).toBeNull();

    act(() => {
      surface.focus();
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }),
      );
    });
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(question()).toBeNull();

    // Draw a second box: Cancel asks "Discard your changes?"
    const mouse = { id: 1, primary: true, kind: "mouse" };
    pointerAs(surface, "pointerdown", mouse, 150, 20);
    pointerAs(surface, "pointermove", mouse, 220, 80);
    pointerAs(surface, "pointerup", mouse, 220, 80);

    act(() => button("Cancel (Esc)")?.click());
    expect(onCancel).toHaveBeenCalledTimes(2);
    expect(question()?.textContent).toContain("Discard your changes?");

    // Keep editing, undo back to initialMarks -> clean again, closes without prompt.
    act(() => button("Keep editing")?.click());
    expect(question()).toBeNull();
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true }));
    });
    act(() => button("Cancel (Esc)")?.click());
    expect(onCancel).toHaveBeenCalledTimes(3);
    expect(question()).toBeNull();

    // Redo change and confirm Discard -> calls onCancel.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, shiftKey: true }));
    });
    act(() => button("Cancel (Esc)")?.click());
    expect(question()?.textContent).toContain("Discard your changes?");
    act(() => button("Discard")?.click());
    expect(onCancel).toHaveBeenCalledTimes(4);
  });

  it("says how to remove the selected mark, in words that a click goes through", () => {
    const savedMarks: Mark[] = [{ kind: "box", id: "m1", color: "#dc2626", x: 20, y: 20, width: 100, height: 60 }];
    act(() => {
      root.render(<MarkupOverlay initialMarks={savedMarks} onDone={() => {}} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild as HTMLElement;
    const dock = container.querySelector<HTMLElement>('[data-tellfix-dock="true"]');
    expect(dock).not.toBeNull();

    // Switch to Select tool and click the box edge.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "v" }));
    });
    pointerAs(surface, "pointerdown", { id: 1, primary: true, kind: "mouse" }, 20, 50);

    const expectedText = "Box 1 selected. Press Delete or Backspace to remove.";
    // Visible in dock status bar (not only sr-only)
    expect(dock?.textContent).toContain(expectedText);
    // Still announced in sr-only status region
    expect(container.querySelector('[role="status"]')?.textContent?.trim()).toBe(expectedText);

    // Only words: a button here would lie over marks that were in reach before.
    const said = [...dock!.querySelectorAll("span")].find((el) => el.textContent === expectedText)!;
    expect(said.closest(".pointer-events-auto")).toBeNull();
    expect(said.querySelector("button")).toBeNull();

    // The toolbar's Delete goes disabled once it has worked: focus goes to the canvas.
    const remove = [...dock!.querySelectorAll("button")].find((b) =>
      b.getAttribute("aria-label")?.startsWith("Delete"),
    )!;
    act(() => {
      remove.focus();
      remove.click();
    });
    expect(surface.querySelectorAll(":scope > svg rect")).toHaveLength(0);
    expect(dock?.textContent).not.toContain(expectedText);
    expect(document.activeElement).toBe(surface);
  });

  it("moves focus into the colour picker, and back once a colour is picked", () => {
    act(() => {
      root.render(<MarkupOverlay onDone={() => {}} onCancel={() => {}} />);
    });
    const colour = container.querySelector<HTMLButtonElement>('button[aria-label^="Colour"]')!;
    act(() => colour.click());
    expect(document.activeElement?.getAttribute("aria-pressed")).toBe("true");
    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Yellow"]')!.click());
    expect(document.activeElement).toBe(colour);
    expect(colour.getAttribute("aria-label")).toContain("Yellow");
  });

  it("replaces the dock secondary slot with open popovers so popovers never overlap hints or banners", () => {
    act(() => {
      root.render(<MarkupOverlay hint="Custom markup hint" onDone={() => {}} onCancel={() => {}} />);
    });
    const dock = container.querySelector<HTMLElement>('[data-tellfix-dock="true"]');
    expect(dock?.textContent).toContain("Custom markup hint");

    // Opening color picker replaces the hint in the secondary slot.
    const colourBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Colour"]')!;
    act(() => colourBtn.click());
    expect(dock?.textContent).not.toContain("Custom markup hint");
    expect(container.querySelector('button[aria-label="Yellow"]')).not.toBeNull();

    // Opening shortcuts menu replaces color picker and keeps hint hidden.
    const shortcutsBtn = container.querySelector<HTMLButtonElement>('button[aria-label^="Keyboard shortcuts"]')!;
    act(() => shortcutsBtn.click());
    expect(dock?.textContent).not.toContain("Custom markup hint");
    expect(container.querySelector('[role="menu"][aria-label="Keyboard shortcuts"]')).not.toBeNull();
    expect(container.querySelector('button[aria-label="Yellow"]')).toBeNull();

    // Closing shortcuts menu restores the hint.
    act(() => shortcutsBtn.click());
    expect(dock?.textContent).toContain("Custom markup hint");
  });

  it("supports crop tool drag, corner adjustment, undo/redo, and passes crop box to onDone", () => {
    const onDone = vi.fn();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild;
    if (!surface) throw new Error("surface missing");
    const mouse = { id: 1, primary: true, kind: "mouse" };

    // Activate crop tool via x shortcut
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
    });
    const cropBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Crop"]');
    expect(cropBtn?.getAttribute("aria-pressed")).toBe("true");

    // Drag crop rectangle (20, 30) -> (220, 180)
    pointerAs(surface, "pointerdown", mouse, 20, 30);
    pointerAs(surface, "pointermove", mouse, 220, 180);
    pointerAs(surface, "pointerup", mouse, 220, 180);
    expect(surface.querySelector('g[data-tellfix-crop-box="true"]')).not.toBeNull();

    // Adjust bottom-right corner handle to (260, 210)
    const seHandle = surface.querySelector('[data-crop-handle="se"]');
    expect(seHandle).not.toBeNull();
    pointerAs(seHandle as Element, "pointerdown", mouse, 220, 180);
    pointerAs(surface, "pointermove", mouse, 260, 210);
    pointerAs(surface, "pointerup", mouse, 260, 210);

    // Undo corner adjustment -> back to (20, 30, 200, 150)
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true }));
    });
    // Redo corner adjustment -> back to (20, 30, 240, 180)
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, shiftKey: true }));
    });

    act(() => next()?.click());
    expect(onDone).toHaveBeenCalledWith([], { x: 20, y: 30, width: 240, height: 180 });
  });

  it("moves a crop corner by how far its handle is dragged, wherever the handle was taken hold of", () => {
    const onDone = vi.fn();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild;
    if (!surface) throw new Error("surface missing");
    const finger = { id: 1, primary: true, kind: "touch" };
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
    });
    pointerAs(surface, "pointerdown", finger, 100, 100);
    pointerAs(surface, "pointermove", finger, 300, 250);
    pointerAs(surface, "pointerup", finger, 300, 250);
    const handle = (corner: string) => {
      const el = surface.querySelector(`[data-crop-handle="${corner}"]`);
      if (!el) throw new Error(`no ${corner} handle`);
      return el;
    };
    const cropBox = () => {
      const rect = surface.querySelector('g[data-tellfix-crop-box="true"] rect');
      return ["x", "y", "width", "height"].map((a) => Number(rect?.getAttribute(a)));
    };

    // A press near the edge of the 44px target, let go without moving.
    pointerAs(handle("se"), "pointerdown", finger, 320, 270);
    pointerAs(surface, "pointerup", finger, 320, 270);
    expect(cropBox()).toEqual([100, 100, 200, 150]);

    // Off-centre drags move each corner by the drag, not to the finger.
    pointerAs(handle("se"), "pointerdown", finger, 320, 270);
    pointerAs(surface, "pointermove", finger, 330, 290);
    expect(cropBox()).toEqual([100, 100, 210, 170]);
    pointerAs(surface, "pointerup", finger, 330, 290);
    pointerAs(handle("nw"), "pointerdown", finger, 85, 90);
    pointerAs(surface, "pointermove", finger, 95, 95);
    pointerAs(surface, "pointerup", finger, 95, 95);
    expect(cropBox()).toEqual([110, 105, 200, 165]);

    // The still press left no step: two undos are back at the crop as drawn.
    for (let i = 0; i < 2; i++) {
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true }));
      });
    }
    act(() => next()?.click());
    expect(onDone).toHaveBeenCalledWith([], { x: 100, y: 100, width: 200, height: 150 });
  });

  it("supports keyboard reticle placement for the crop tool", () => {
    const onDone = vi.fn();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild as HTMLElement | null;
    if (!surface) throw new Error("surface missing");

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
    });
    act(() => surface.focus());
    act(() => {
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    act(() => {
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true }));
    });
    act(() => {
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true }));
    });
    act(() => {
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    act(() => next()?.click());
    expect(onDone).toHaveBeenCalledWith([], expect.objectContaining({ width: 64, height: 64 }));
  });

  it("renders full-page captures inside a scrollable container while keeping MarkupToolbar fixed at the bottom", () => {
    act(() => {
      root.render(<MarkupOverlay pageWidth={1024} screenshotUrl="blob:tall" onDone={() => {}} onCancel={() => {}} />);
    });
    const scrollContainer = container.querySelector('[data-tellfix-markup-scroll="true"]');
    expect(scrollContainer).not.toBeNull();
    expect(scrollContainer?.className).toContain("overflow-y-auto");

    // MarkupToolbar sits outside the scrollable stage so it stays pinned at viewport bottom
    const nextBtn = next();
    expect(nextBtn).not.toBeNull();
    expect(scrollContainer?.contains(nextBtn ?? null)).toBe(false);
  });

  describe("on a full page", () => {
    /** The overlay with a 1000x5000 page on it, its image twice that size. */
    const mountPage = (props: Partial<React.ComponentProps<typeof MarkupOverlay>> = {}) => {
      const onDone = vi.fn<(marks: Mark[], crop?: unknown) => void>();
      act(() => {
        root.render(
          <MarkupOverlay pageWidth={1000} screenshotUrl="blob:tall" onDone={onDone} onCancel={() => {}} {...props} />,
        );
      });
      const surface = container.firstElementChild;
      const scroller = container.querySelector<HTMLElement>('[data-tellfix-markup-scroll="true"]');
      if (!surface || !scroller) throw new Error("no canvas");
      Object.defineProperty(scroller, "clientHeight", { value: 800 });
      Object.defineProperty(scroller, "clientWidth", { value: 1000 });
      Object.defineProperty(scroller, "scrollHeight", { value: 5112 });
      const img = container.querySelector("img");
      if (img) {
        Object.defineProperty(img, "complete", { value: true });
        Object.defineProperty(img, "naturalWidth", { value: 2000 });
        Object.defineProperty(img, "naturalHeight", { value: 10_000 });
        act(() => {
          img.dispatchEvent(new Event("load"));
        });
      }
      return { onDone, surface, scroller };
    };
    const mouse = { id: 1, primary: true, kind: "mouse" };
    const press = (target: EventTarget, key: string, init: KeyboardEventInit = {}) =>
      act(() => {
        target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
      });
    const boxFrom = (surface: Element, p: { id: number; primary: boolean; kind: string }) => {
      pointerAs(surface, "pointerdown", p, 100, 100);
      pointerAs(surface, "pointermove", p, 200, 200);
      pointerAs(surface, "pointerup", p, 200, 200);
    };

    it("shows the page at the width it was captured at, whatever the window's is now", () => {
      const { scroller } = mountPage();
      const stage = scroller.firstElementChild as HTMLElement;
      expect([stage.style.width, stage.style.height]).toEqual(["1000px", "5000px"]);
    });

    it("leaves room under the page for a toolbar that wraps onto more rows", () => {
      const rect = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        const isBar = this.parentElement?.hasAttribute("data-tellfix-dock") && !this.nextElementSibling;
        if (isBar) return new DOMRect(8, 620, 374, 156);
        return this.getAttribute("role") === "application" ? new DOMRect(0, 0, 390, 800) : new DOMRect();
      });
      try {
        const { scroller } = mountPage();
        expect(scroller.style.paddingBottom).toBe("180px");
        press(window, "PageDown");
        expect(scroller.scrollTop).toBe(620);
      } finally {
        rect.mockRestore();
      }
    });

    it("draws nothing and holds Next while the page is still being captured", () => {
      const { surface, onDone } = mountPage({ screenshotUrl: undefined, capturePending: true });
      expect(next()?.disabled).toBe(true);
      boxFrom(surface, mouse);
      act(() => next()?.click());
      expect(onDone).not.toHaveBeenCalled();
      expect(container.querySelector('[aria-label="Committed marks"]')).toBeNull();
    });

    it("scrolls with PageDown, End and Home, and to a reticle that leaves the screen", () => {
      const { surface, scroller } = mountPage();
      press(window, "PageDown");
      expect(scroller.scrollTop).toBe(688);
      press(window, "Home");
      expect(scroller.scrollTop).toBe(0);
      act(() => (surface as HTMLElement).focus());
      for (let i = 0; i < 10; i++) press(surface, "ArrowDown", { shiftKey: true });
      expect(scroller.scrollTop).toBeGreaterThan(200);
      press(window, "End");
      expect(scroller.scrollTop).toBe(5112);
    });

    it("scrolls with two fingers, without leaving a mark, and draws with one", () => {
      const { surface, scroller, onDone } = mountPage();
      const one = { id: 1, primary: true, kind: "touch" };
      const two = { id: 2, primary: false, kind: "touch" };
      scroller.scrollTop = 500;
      pointerAs(surface, "pointerdown", one, 100, 400);
      pointerAs(surface, "pointermove", one, 100, 380);
      pointerAs(surface, "pointerdown", two, 200, 400);
      pointerAs(surface, "pointermove", one, 100, 280);
      pointerAs(surface, "pointermove", two, 200, 300);
      expect(scroller.scrollTop).toBe(600);
      pointerAs(surface, "pointerup", one, 100, 280);
      // The finger still down goes on scrolling rather than drawing.
      pointerAs(surface, "pointermove", two, 200, 250);
      expect(scroller.scrollTop).toBe(650);
      pointerAs(surface, "pointerup", two, 200, 250);

      boxFrom(surface, one);
      act(() => next()?.click());
      expect(onDone.mock.calls[0]?.[0]).toHaveLength(1);
      expect(onDone.mock.calls[0]?.[0][0]).toMatchObject({ kind: "box", width: 100, height: 100 });
    });

    it("clears a pending crop anchor when a two-finger scroll starts", () => {
      const { surface, scroller } = mountPage();
      const one = { id: 1, primary: true, kind: "touch" };
      const two = { id: 2, primary: false, kind: "touch" };
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
      });
      pointerAs(surface, "pointerdown", one, 100, 100);
      pointerAs(surface, "pointerup", one, 100, 100);
      expect(surface.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();

      scroller.scrollTop = 200;
      pointerAs(surface, "pointerdown", one, 150, 300);
      pointerAs(surface, "pointerdown", two, 250, 300);
      expect(surface.querySelector('[data-tellfix-anchor="true"]')).toBeNull();
      pointerAs(surface, "pointerup", one, 150, 300);
      pointerAs(surface, "pointerup", two, 250, 300);
    });
  });

  it("drops a crop whose pointer was cancelled", () => {
    const onDone = vi.fn();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild;
    if (!surface) throw new Error("surface missing");
    const mouse = { id: 1, primary: true, kind: "mouse" };
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
    });
    pointerAs(surface, "pointerdown", mouse, 20, 30);
    pointerAs(surface, "pointermove", mouse, 220, 180);
    pointerAs(surface, "pointercancel", mouse, 220, 180);
    act(() => next()?.click());
    expect(onDone).toHaveBeenCalledWith([]);
  });

  it("supports two-click crop creation with hover preview, degenerate guard, and undo/redo", () => {
    const onDone = vi.fn();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild as HTMLElement | null;
    if (!surface) throw new Error("surface missing");
    const mouse = { id: 1, primary: true, kind: "mouse" };
    const cropBox = () => {
      const rect = surface.querySelector('g[data-tellfix-crop-box="true"] rect');
      return rect ? ["x", "y", "width", "height"].map((a) => Number(rect.getAttribute(a))) : null;
    };

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
    });
    expect(surface.getAttribute("aria-label")).toContain("Click or drag");

    // First click sets start corner anchor without committing.
    pointerAs(surface, "pointerdown", mouse, 40, 50);
    pointerAs(surface, "pointerup", mouse, 40, 50);
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      "Crop start corner set. Move to opposite corner and click or press Enter to finish, or Escape to cancel.",
    );

    // Hover move previews crop rectangle without holding button down.
    pointerAs(surface, "pointermove", mouse, 240, 200);
    expect(cropBox()).toEqual([40, 50, 200, 150]);

    // Clicking too close (< MIN_CROP_SIZE) keeps anchor active and does not commit.
    pointerAs(surface, "pointerdown", mouse, 42, 52);
    pointerAs(surface, "pointerup", mouse, 42, 52);
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();

    // Second click commits crop and clears anchor.
    pointerAs(surface, "pointerdown", mouse, 240, 200);
    pointerAs(surface, "pointerup", mouse, 240, 200);
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).toBeNull();
    expect(cropBox()).toEqual([40, 50, 200, 150]);
    expect(container.querySelector('[role="status"]')?.textContent?.trim()).toBe("Crop area updated.");

    // Undo removes the committed crop (only one undo step was pushed).
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true }));
    });
    expect(cropBox()).toBeNull();

    // Redo restores the crop.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "z", metaKey: true, shiftKey: true }));
    });
    act(() => next()?.click());
    expect(onDone).toHaveBeenCalledWith([], { x: 40, y: 50, width: 200, height: 150 });
  });

  it("supports two-click corner resize across tools with hover preview and no stray mark", () => {
    const onDone = vi.fn();
    act(() => {
      root.render(
        <MarkupOverlay initialCrop={{ x: 100, y: 100, width: 200, height: 150 }} onDone={onDone} onCancel={() => {}} />,
      );
    });
    const surface = container.firstElementChild as HTMLElement | null;
    if (!surface) throw new Error("surface missing");
    const mouse = { id: 1, primary: true, kind: "mouse" };
    const cropBox = () => {
      const rect = surface.querySelector('g[data-tellfix-crop-box="true"] rect');
      return rect ? ["x", "y", "width", "height"].map((a) => Number(rect.getAttribute(a))) : null;
    };

    // Default tool is "box". Tap bottom-right crop handle without dragging.
    const seHandle = surface.querySelector('[data-crop-handle="se"]');
    if (!seHandle) throw new Error("se handle missing");
    pointerAs(seHandle, "pointerdown", mouse, 300, 250);
    pointerAs(surface, "pointerup", mouse, 300, 250);

    // Opposite corner (nw: 100, 100) is anchored, handles stay mounted until preview moves, no undo entry yet.
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();
    expect(surface.querySelector('[data-crop-handle="se"]')).not.toBeNull();
    expect(container.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      "Crop corner selected. Move to new position and click or press Enter to resize, or Escape to cancel.",
    );

    // Hover move previews the resized crop and hides handles while previewing.
    pointerAs(surface, "pointermove", mouse, 360, 290);
    expect(cropBox()).toEqual([100, 100, 260, 190]);
    expect(surface.querySelector('[data-crop-handle="se"]')).toBeNull();

    // Clicking too close to the opposite corner does not commit a degenerate crop.
    pointerAs(surface, "pointerdown", mouse, 102, 102);
    pointerAs(surface, "pointerup", mouse, 102, 102);
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();
    expect(cropBox()).toEqual([100, 100, 200, 150]);

    // Clicking the new corner position commits the resize without drawing a box mark.
    pointerAs(surface, "pointerdown", mouse, 360, 290);
    pointerAs(surface, "pointerup", mouse, 360, 290);
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).toBeNull();
    expect(cropBox()).toEqual([100, 100, 260, 190]);
    expect(container.querySelector('[aria-label="Committed marks"]')).toBeNull();

    // Also works when Select tool is active.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "v" }));
    });
    const nwHandle = surface.querySelector('[data-crop-handle="nw"]');
    if (!nwHandle) throw new Error("nw handle missing");
    pointerAs(nwHandle, "pointerdown", mouse, 100, 100);
    pointerAs(surface, "pointerup", mouse, 100, 100);
    pointerAs(surface, "pointerdown", mouse, 60, 70);
    pointerAs(surface, "pointerup", mouse, 60, 70);
    expect(cropBox()).toEqual([60, 70, 300, 220]);

    act(() => next()?.click());
    expect(onDone).toHaveBeenCalledWith([], { x: 60, y: 70, width: 300, height: 220 });
  });

  it("cancels pending crop creation and corner resize anchors on Escape without closing overlay", () => {
    const onCancel = vi.fn();
    act(() => {
      root.render(
        <MarkupOverlay
          initialCrop={{ x: 100, y: 100, width: 200, height: 150 }}
          onDone={() => {}}
          onCancel={onCancel}
        />,
      );
    });
    const surface = container.firstElementChild as HTMLElement | null;
    if (!surface) throw new Error("surface missing");
    const mouse = { id: 1, primary: true, kind: "mouse" };
    const cropBox = () => {
      const rect = surface.querySelector('g[data-tellfix-crop-box="true"] rect');
      return rect ? ["x", "y", "width", "height"].map((a) => Number(rect.getAttribute(a))) : null;
    };

    // Anchor a corner resize, hover to preview, then press Escape.
    const seHandle = surface.querySelector('[data-crop-handle="se"]');
    if (!seHandle) throw new Error("se handle missing");
    pointerAs(seHandle, "pointerdown", mouse, 300, 250);
    pointerAs(surface, "pointerup", mouse, 300, 250);
    pointerAs(surface, "pointermove", mouse, 380, 310);
    expect(cropBox()).toEqual([100, 100, 280, 210]);

    act(() => {
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    });
    expect(onCancel).not.toHaveBeenCalled();
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).toBeNull();
    expect(cropBox()).toEqual([100, 100, 200, 150]);
    expect(surface.querySelector('[data-crop-handle="se"]')).not.toBeNull();

    // Switch to crop tool, anchor a new crop start corner, then press Escape.
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
    });
    pointerAs(surface, "pointerdown", mouse, 20, 20);
    pointerAs(surface, "pointerup", mouse, 20, 20);
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();

    act(() => {
      surface.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true }));
    });
    expect(onCancel).not.toHaveBeenCalled();
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).toBeNull();
    expect(cropBox()).toEqual([100, 100, 200, 150]);
  });

  it("lets a drag override a pending crop anchor and clears pending anchor on tool switch or Next", () => {
    const onDone = vi.fn();
    act(() => {
      root.render(<MarkupOverlay onDone={onDone} onCancel={() => {}} />);
    });
    const surface = container.firstElementChild as HTMLElement | null;
    if (!surface) throw new Error("surface missing");
    const mouse = { id: 1, primary: true, kind: "mouse" };

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "x" }));
    });

    // Click to anchor at (20, 20), then press at (100, 100) and drag to (250, 220).
    pointerAs(surface, "pointerdown", mouse, 20, 20);
    pointerAs(surface, "pointerup", mouse, 20, 20);
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();

    pointerAs(surface, "pointerdown", mouse, 100, 100);
    pointerAs(surface, "pointermove", mouse, 250, 220);
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).toBeNull();
    pointerAs(surface, "pointerup", mouse, 250, 220);

    // Anchor a corner resize, then switch tool -> anchor is cleared.
    const seHandle = surface.querySelector('[data-crop-handle="se"]');
    if (!seHandle) throw new Error("se handle missing");
    pointerAs(seHandle, "pointerdown", mouse, 250, 220);
    pointerAs(surface, "pointerup", mouse, 250, 220);
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "r" }));
    });
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).toBeNull();

    // Anchor again and click Next -> clears pending anchor and passes the committed crop.
    const seHandleAgain = surface.querySelector('[data-crop-handle="se"]');
    if (!seHandleAgain) throw new Error("se handle missing");
    pointerAs(seHandleAgain, "pointerdown", mouse, 250, 220);
    pointerAs(surface, "pointerup", mouse, 250, 220);
    pointerAs(surface, "pointermove", mouse, 320, 280);
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).not.toBeNull();

    act(() => next()?.click());
    expect(onDone).toHaveBeenCalledWith([], { x: 100, y: 100, width: 150, height: 120 });
    expect(surface.querySelector('[data-tellfix-anchor="true"]')).toBeNull();
  });

  describe("a picked-up crop corner", () => {
    const mouse = { id: 1, primary: true, kind: "mouse" };
    const mount = () => {
      const onDone = vi.fn();
      act(() => {
        root.render(
          <MarkupOverlay
            initialCrop={{ x: 100, y: 100, width: 200, height: 150 }}
            onDone={onDone}
            onCancel={() => {}}
          />,
        );
      });
      const surface = container.firstElementChild as HTMLElement | null;
      if (!surface) throw new Error("surface missing");
      const press = (key: string) =>
        act(() => {
          surface.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, composed: true }));
        });
      const cropBox = () => {
        const rect = surface.querySelector('g[data-tellfix-crop-box="true"] rect');
        return rect ? ["x", "y", "width", "height"].map((a) => Number(rect.getAttribute(a))) : null;
      };
      const seHandle = () => {
        const handle = surface.querySelector('[data-crop-handle="se"]');
        if (!handle) throw new Error("se handle missing");
        return handle;
      };
      const anchored = () => surface.querySelector('[data-tellfix-anchor="true"]') !== null;
      return { onDone, surface, press, cropBox, seHandle, anchored };
    };

    it.each([
      ["Select", "v"],
      ["Draw", "p"],
    ])("can be put down from the keyboard with the %s tool", (name, key) => {
      const { onDone, surface, press, seHandle, anchored } = mount();
      press(key);
      expect(surface.getAttribute("aria-label")).toContain(`${name} tool`);
      pointerAs(seHandle(), "pointerdown", mouse, 300, 250);
      pointerAs(surface, "pointerup", mouse, 300, 250);
      expect(anchored()).toBe(true);

      press("ArrowRight");
      press("Enter");
      expect(anchored()).toBe(false);
      act(() => next()?.click());
      // The reticle starts mid-viewport and moves 16px an arrow press.
      const x = Math.round(window.innerWidth / 2) + 16;
      const y = Math.round(window.innerHeight / 2);
      expect(onDone).toHaveBeenCalledWith([], { x: 100, y: 100, width: x - 100, height: y - 100 });
    });

    it("is dropped when the crop is deleted", () => {
      const { onDone, surface, press, cropBox, seHandle, anchored } = mount();
      press("x");
      pointerAs(seHandle(), "pointerdown", mouse, 300, 250);
      pointerAs(surface, "pointerup", mouse, 300, 250);
      press("Delete");
      expect(anchored()).toBe(false);
      pointerAs(surface, "pointermove", mouse, 360, 290);
      expect(cropBox()).toBeNull();
      act(() => next()?.click());
      expect(onDone).toHaveBeenCalledWith([]);
    });

    it("takes a click that wobbles as a click, not a resize", () => {
      const { surface, cropBox, seHandle, anchored } = mount();
      pointerAs(seHandle(), "pointerdown", mouse, 300, 250);
      pointerAs(surface, "pointermove", mouse, 302, 251);
      expect(cropBox()).toEqual([100, 100, 200, 150]);
      pointerAs(surface, "pointerup", mouse, 302, 251);
      expect(anchored()).toBe(true);
      expect(cropBox()).toEqual([100, 100, 200, 150]);
    });

    it("is not left anchored by a drag that ends where it began", () => {
      const { surface, cropBox, seHandle, anchored } = mount();
      pointerAs(seHandle(), "pointerdown", mouse, 300, 250);
      pointerAs(surface, "pointermove", mouse, 340, 280);
      expect(cropBox()).toEqual([100, 100, 240, 180]);
      pointerAs(surface, "pointermove", mouse, 300, 250);
      pointerAs(surface, "pointerup", mouse, 300, 250);
      expect(anchored()).toBe(false);
      expect(cropBox()).toEqual([100, 100, 200, 150]);
    });
  });
});
