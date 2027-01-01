import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLauncherDragController, DRAG_THRESHOLD, safeInsets } from "./launcher-drag.ts";
import type { Position } from "./position.ts";

let container: HTMLDivElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function makeButton() {
  const btn = document.createElement("button");
  container.appendChild(btn);
  btn.getBoundingClientRect = () => DOMRect.fromRect({ x: 956, y: 700, width: 48, height: 48 });
  return btn;
}

describe("safeInsets", () => {
  it("returns zeros for a detached element", () => {
    const detached = document.createElement("button");
    expect(safeInsets(detached)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
  });

  it("reads computed padding from a temporary probe and removes it", () => {
    const btn = makeButton();
    const original = window.getComputedStyle;
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => {
      if (el !== btn) {
        return {
          paddingTop: "44px",
          paddingRight: "0px",
          paddingBottom: "34px",
          paddingLeft: "12px",
        } as CSSStyleDeclaration;
      }
      return original(el);
    });

    expect(safeInsets(btn)).toEqual({ top: 44, right: 0, bottom: 34, left: 12 });
    expect(container.children).toHaveLength(1);
  });
});

describe("createLauncherDragController", () => {
  function setup(initial: Position = "bottom-right", enabled = true) {
    vi.stubGlobal("innerWidth", 1024);
    vi.stubGlobal("innerHeight", 768);
    let pos = initial;
    let isEnabled = enabled;
    const onOffsetChange = vi.fn();
    const onMove = vi.fn((next: Position) => {
      pos = next;
    });
    const onAnnounce = vi.fn();
    const controller = createLauncherDragController({
      isEnabled: () => isEnabled,
      getPosition: () => pos,
      formatAnnouncement: (corner) => `Moved to ${corner}`,
      onOffsetChange,
      onMove,
      onAnnounce,
    });
    return {
      controller,
      onOffsetChange,
      onMove,
      onAnnounce,
      setEnabled: (next: boolean) => {
        isEnabled = next;
      },
    };
  }

  it("ignores non-primary pointers, secondary buttons, and drags when disabled", () => {
    const btn = makeButton();
    const { controller, onOffsetChange, setEnabled } = setup();

    controller.onPointerDown({
      isPrimary: false,
      button: 0,
      pointerId: 1,
      clientX: 980,
      clientY: 740,
      currentTarget: btn,
    });
    controller.onPointerMove({ pointerId: 1, buttons: 1, clientX: 500, clientY: 500 });
    expect(onOffsetChange).not.toHaveBeenCalled();

    controller.onPointerDown({
      isPrimary: true,
      button: 2,
      pointerId: 1,
      clientX: 980,
      clientY: 740,
      currentTarget: btn,
    });
    controller.onPointerMove({ pointerId: 1, buttons: 1, clientX: 500, clientY: 500 });
    expect(onOffsetChange).not.toHaveBeenCalled();

    setEnabled(false);
    controller.onPointerDown({
      isPrimary: true,
      button: 0,
      pointerId: 1,
      clientX: 980,
      clientY: 740,
      currentTarget: btn,
    });
    controller.onPointerMove({ pointerId: 1, buttons: 1, clientX: 500, clientY: 500 });
    expect(onOffsetChange).not.toHaveBeenCalled();
  });

  it("tracks drag past DRAG_THRESHOLD, snaps on release, and clears click suppression after a tick", () => {
    vi.useFakeTimers();
    try {
      const btn = makeButton();
      const setPointerCapture = vi.fn();
      btn.setPointerCapture = setPointerCapture;
      const { controller, onOffsetChange, onMove } = setup();

      controller.onPointerDown({
        isPrimary: true,
        button: 0,
        pointerId: 7,
        clientX: 980,
        clientY: 740,
        currentTarget: btn,
      });
      expect(setPointerCapture).toHaveBeenCalledWith(7);

      // Sub-threshold move does not begin dragging
      controller.onPointerMove({ pointerId: 7, buttons: 1, clientX: 980 - (DRAG_THRESHOLD - 1), clientY: 740 });
      expect(onOffsetChange).not.toHaveBeenCalled();

      // Past threshold updates offset and snaps on pointerup
      controller.onPointerMove({ pointerId: 7, buttons: 1, clientX: 100, clientY: 100 });
      expect(onOffsetChange).toHaveBeenLastCalledWith({ dx: -880, dy: -640 });
      controller.onPointerUp({ pointerId: 7, clientX: 100, clientY: 100 });

      expect(onOffsetChange).toHaveBeenLastCalledWith(null);
      expect(onMove).toHaveBeenCalledWith("top-left");
      expect(controller.shouldSwallowClick()).toBe(true);
      expect(controller.shouldSwallowClick()).toBe(false);

      // When no click arrives synchronously, the timeout clears suppression
      controller.onPointerDown({
        isPrimary: true,
        button: 0,
        pointerId: 8,
        clientX: 980,
        clientY: 740,
        currentTarget: btn,
      });
      controller.onPointerMove({ pointerId: 8, buttons: 1, clientX: 900, clientY: 740 });
      controller.onPointerUp({ pointerId: 8, clientX: 900, clientY: 740 });
      vi.advanceTimersByTime(0);
      expect(controller.shouldSwallowClick()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends an active drag on released buttons, lostpointercapture, or cancel()", () => {
    const btn = makeButton();
    const { controller, onOffsetChange, onMove } = setup();

    controller.onPointerDown({
      isPrimary: true,
      button: 0,
      pointerId: 1,
      clientX: 980,
      clientY: 740,
      currentTarget: btn,
    });
    controller.onPointerMove({ pointerId: 1, buttons: 0, clientX: 500, clientY: 500 });
    expect(onOffsetChange).toHaveBeenLastCalledWith(null);

    controller.onPointerDown({
      isPrimary: true,
      button: 0,
      pointerId: 2,
      clientX: 980,
      clientY: 740,
      currentTarget: btn,
    });
    controller.onPointerMove({ pointerId: 2, buttons: 1, clientX: 500, clientY: 500 });
    controller.onLostPointerCapture({ pointerId: 99 });
    expect(onOffsetChange).toHaveBeenLastCalledWith({ dx: -480, dy: -240 });
    controller.onLostPointerCapture({ pointerId: 2 });
    expect(onOffsetChange).toHaveBeenLastCalledWith(null);

    controller.onPointerDown({
      isPrimary: true,
      button: 0,
      pointerId: 3,
      clientX: 980,
      clientY: 740,
      currentTarget: btn,
    });
    controller.onPointerMove({ pointerId: 3, buttons: 1, clientX: 500, clientY: 500 });
    controller.cancel();
    expect(onOffsetChange).toHaveBeenLastCalledWith(null);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("steps between corners on unmodified arrow keys and announces the new corner", () => {
    const { controller, onMove, onAnnounce } = setup("bottom-right");
    const preventDefault = vi.fn();

    controller.onKeyDown({ key: "ArrowLeft", altKey: false, ctrlKey: false, metaKey: false, preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onMove).toHaveBeenCalledWith("bottom-left");
    expect(onAnnounce).toHaveBeenCalledWith("Moved to bottom-left");

    // Already at left edge: prevents default but does not move or announce again
    onMove.mockClear();
    onAnnounce.mockClear();
    controller.onKeyDown({ key: "ArrowLeft", altKey: false, ctrlKey: false, metaKey: false, preventDefault });
    expect(onMove).not.toHaveBeenCalled();
    expect(onAnnounce).not.toHaveBeenCalled();

    // Modified arrow key is ignored
    preventDefault.mockClear();
    controller.onKeyDown({ key: "ArrowUp", altKey: true, ctrlKey: false, metaKey: false, preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
