import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { onScreen, placePopover, useViewportTick } from "./anchor.ts";

const viewport = { width: 1000, height: 800 };
const size = { width: 320, height: 240 };

describe("placePopover", () => {
  it("goes below the anchor, lined up with its left edge", () => {
    expect(placePopover({ x: 100, y: 100, width: 80, height: 30 }, size, viewport)).toEqual({ left: 100, top: 138 });
  });

  it("goes above when only that fits", () => {
    expect(placePopover({ x: 100, y: 700, width: 80, height: 30 }, size, viewport)).toEqual({ left: 100, top: 452 });
  });

  it("stays on the side it opened on when it grows", () => {
    const target = { x: 100, y: 500, width: 80, height: 30 };
    const grown = { width: 320, height: 270 };
    expect(placePopover(target, grown, viewport).top).toBe(222);
    // Opened below at 240 high, so it moves up only as far as it must.
    expect(placePopover(target, grown, viewport, 240).top).toBe(522);
  });

  it("stays on screen for an anchor at an edge, or bigger than the screen", () => {
    expect(placePopover({ x: 900, y: 100, width: 80, height: 30 }, size, viewport).left).toBe(672);
    expect(placePopover({ x: -50, y: -400, width: 2000, height: 2000 }, size, viewport)).toEqual({ left: 8, top: 552 });
  });

  it("clamps to the 8px viewport margin on a 320x256 viewport when the dialog fills the available space", () => {
    const zoomed = { width: 320, height: 256 };
    const capped = { width: 304, height: 240 };
    expect(placePopover({ x: 100, y: 120, width: 80, height: 30 }, capped, zoomed)).toEqual({ left: 8, top: 8 });
    expect(placePopover({ x: 20, y: 200, width: 60, height: 24 }, capped, zoomed)).toEqual({ left: 8, top: 8 });
  });
});

describe("onScreen", () => {
  it("is false for a box with no size, or wholly out of view", () => {
    expect(onScreen({ x: 0, y: 0, width: 0, height: 0 }, viewport)).toBe(false);
    expect(onScreen({ x: 10, y: -100, width: 10, height: 50 }, viewport)).toBe(false);
    expect(onScreen({ x: 10, y: -20, width: 10, height: 50 }, viewport)).toBe(true);
    expect(onScreen({ x: 1000, y: 10, width: 10, height: 50 }, viewport)).toBe(false);
  });
});

describe("useViewportTick", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    if (root) act(() => root?.unmount());
    container?.remove();
    root = null;
    container = null;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("skips scroll, resize, and interval registration when disabled", () => {
    vi.useFakeTimers();
    const addListener = vi.spyOn(window, "addEventListener");
    const setInt = vi.spyOn(globalThis, "setInterval");
    const raf = vi.spyOn(window, "requestAnimationFrame");

    let renders = 0;
    function Probe({ enabled }: { enabled: boolean }) {
      renders++;
      useViewportTick(1000, enabled);
      return null;
    }

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(createElement(Probe, { enabled: false }));
    });

    expect(renders).toBe(1);
    expect(addListener.mock.calls.filter(([type]) => type === "scroll" || type === "resize")).toHaveLength(0);
    expect(setInt).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new Event("scroll"));
      window.dispatchEvent(new Event("resize"));
      vi.advanceTimersByTime(5000);
    });

    expect(raf).not.toHaveBeenCalled();
    expect(renders).toBe(1);
  });

  it("tracks scroll, resize, and interval ticks by default and cleans up when disabled", () => {
    vi.useFakeTimers();
    const addListener = vi.spyOn(window, "addEventListener");
    const removeListener = vi.spyOn(window, "removeEventListener");
    const setInt = vi.spyOn(globalThis, "setInterval");
    const clearInt = vi.spyOn(globalThis, "clearInterval");
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 42);
    const cancelRaf = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    let renders = 0;
    function Probe({ enabled }: { enabled?: boolean }) {
      renders++;
      useViewportTick(1000, enabled);
      return null;
    }

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root!.render(createElement(Probe));
    });

    expect(renders).toBe(1);
    expect(
      addListener.mock.calls.some(
        ([type, , opts]) => type === "scroll" && typeof opts === "object" && opts?.capture === true,
      ),
    ).toBe(true);
    expect(addListener.mock.calls.some(([type]) => type === "resize")).toBe(true);
    expect(setInt).toHaveBeenCalledWith(expect.any(Function), 1000);

    // Queue a pending rAF before disabling to verify cleanup cancels it.
    act(() => {
      window.dispatchEvent(new Event("scroll"));
    });
    expect(raf).toHaveBeenCalledTimes(1);

    removeListener.mockClear();
    clearInt.mockClear();
    act(() => {
      root!.render(createElement(Probe, { enabled: false }));
    });

    expect(cancelRaf).toHaveBeenCalledWith(42);
    expect(clearInt).toHaveBeenCalled();
    expect(
      removeListener.mock.calls.some(
        ([type, , opts]) => type === "scroll" && typeof opts === "object" && opts?.capture === true,
      ),
    ).toBe(true);
    expect(removeListener.mock.calls.some(([type]) => type === "resize")).toBe(true);

    const rendersAfterDisable = renders;
    raf.mockClear();
    act(() => {
      window.dispatchEvent(new Event("scroll"));
      window.dispatchEvent(new Event("resize"));
      vi.advanceTimersByTime(5000);
    });

    expect(raf).not.toHaveBeenCalled();
    expect(renders).toBe(rendersAfterDisable);
  });

  it("starts tracking again when re-enabled", () => {
    vi.useFakeTimers();
    const addListener = vi.spyOn(window, "addEventListener");
    const setInt = vi.spyOn(globalThis, "setInterval");
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      cb(0);
      return 1;
    });

    let renders = 0;
    function Probe({ enabled }: { enabled: boolean }) {
      renders++;
      useViewportTick(1000, enabled);
      return null;
    }

    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(createElement(Probe, { enabled: true })));
    act(() => root!.render(createElement(Probe, { enabled: false })));

    addListener.mockClear();
    setInt.mockClear();
    act(() => root!.render(createElement(Probe, { enabled: true })));

    expect(
      addListener.mock.calls.some(
        ([type, , opts]) => type === "scroll" && typeof opts === "object" && opts?.capture === true,
      ),
    ).toBe(true);
    expect(addListener.mock.calls.some(([type]) => type === "resize")).toBe(true);
    expect(setInt).toHaveBeenCalledWith(expect.any(Function), 1000);

    // The timer re-renders again.
    const before = renders;
    act(() => vi.advanceTimersByTime(1000));
    expect(renders).toBeGreaterThan(before);
  });
});
