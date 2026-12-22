import { describe, expect, it } from "vitest";
import {
  clampOffset,
  isPosition,
  nearestCorner,
  panelClass,
  popoverFitClass,
  POSITIONS,
  posClass,
  type Position,
} from "./position.ts";

const corners: Position[] = ["bottom-right", "bottom-left", "top-right", "top-left"];

describe("posClass", () => {
  it("pins each corner 1.25rem in, plus the safe area on that side", () => {
    expect(posClass("bottom-right")).toBe(
      "bottom-[calc(1.25rem+env(safe-area-inset-bottom,0px))] right-[calc(1.25rem+env(safe-area-inset-right,0px))]",
    );
    expect(posClass("bottom-left")).toBe(
      "bottom-[calc(1.25rem+env(safe-area-inset-bottom,0px))] left-[calc(1.25rem+env(safe-area-inset-left,0px))]",
    );
    expect(posClass("top-right")).toBe(
      "top-[calc(1.25rem+env(safe-area-inset-top,0px))] right-[calc(1.25rem+env(safe-area-inset-right,0px))]",
    );
    expect(posClass("top-left")).toBe(
      "top-[calc(1.25rem+env(safe-area-inset-top,0px))] left-[calc(1.25rem+env(safe-area-inset-left,0px))]",
    );
  });
});

describe("panelClass", () => {
  it.each(corners)("pins and fits the screen at %s, and appears without motion", (p) => {
    const cls = panelClass(p).split(" ");
    for (const c of posClass(p).split(" ")) expect(cls).toContain(c);
    // no entrance: the design rules allow no animation or transition
    expect(cls.filter((c) => /^(origin-|pop-in|transition|animate-)/.test(c))).toEqual([]);
    // never wider or taller than the viewport, scrolling inside instead
    expect(cls).toContain("max-w-[calc(100%-2.5rem-env(safe-area-inset-left,0px)-env(safe-area-inset-right,0px))]");
    expect(cls).toContain("max-h-[calc(100dvh-2.5rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))]");
    expect(cls).toContain("overflow-y-auto");
  });
});

describe("popoverFitClass", () => {
  it("caps anchored dialogs to the viewport minus 1rem margins and safe areas with contained scroll", () => {
    const cls = popoverFitClass().split(" ");
    expect(cls.filter((c) => /^(origin-|pop-in|transition|animate-)/.test(c))).toEqual([]);
    expect(cls).toContain("max-w-[calc(100%-1rem-env(safe-area-inset-left,0px)-env(safe-area-inset-right,0px))]");
    expect(cls).toContain("max-h-[calc(100dvh-1rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))]");
    expect(cls).toContain("overflow-y-auto");
    expect(cls).toContain("overscroll-contain");
  });
});

describe("nearestCorner", () => {
  const viewport = { width: 1000, height: 800 };

  it("snaps to the corner of the quarter the point is in", () => {
    expect(nearestCorner(10, 10, viewport)).toBe("top-left");
    expect(nearestCorner(990, 10, viewport)).toBe("top-right");
    expect(nearestCorner(10, 790, viewport)).toBe("bottom-left");
    expect(nearestCorner(990, 790, viewport)).toBe("bottom-right");
    expect(nearestCorner(499, 401, viewport)).toBe("bottom-left");
    expect(nearestCorner(501, 399, viewport)).toBe("top-right");
  });

  it("splits the safe area, not the whole screen", () => {
    // A 200px top inset moves the middle down to 500: 450 is in the top half
    // of what the user can see.
    const insets = { top: 200, right: 0, bottom: 0, left: 0 };
    expect(nearestCorner(900, 450, viewport)).toBe("bottom-right");
    expect(nearestCorner(900, 450, viewport, insets)).toBe("top-right");
    expect(nearestCorner(560, 100, viewport, { ...insets, left: 200 })).toBe("top-left");
  });

  it("gives only the four corners", () => {
    for (const x of [0, 500, 1000])
      for (const y of [0, 400, 800]) {
        expect(corners).toContain(nearestCorner(x, y, viewport));
      }
  });
});

describe("clampOffset", () => {
  const viewport = { width: 1000, height: 800 };
  // a 48px launcher in the bottom-right corner, 20px in
  const rect = { left: 932, top: 732, right: 980, bottom: 780 };

  it("passes a move that stays on screen through", () => {
    expect(clampOffset(rect, -300, -200, viewport)).toEqual({ dx: -300, dy: -200 });
  });

  it("keeps the whole button on screen", () => {
    expect(clampOffset(rect, 500, 500, viewport)).toEqual({ dx: 20, dy: 20 });
    expect(clampOffset(rect, -5000, -5000, viewport)).toEqual({ dx: -932, dy: -732 });
  });

  it("keeps it out of the safe areas", () => {
    const insets = { top: 47, right: 10, bottom: 34, left: 5 };
    expect(clampOffset(rect, 500, 500, viewport, insets)).toEqual({ dx: 10, dy: -14 });
    expect(clampOffset(rect, -5000, -5000, viewport, insets)).toEqual({ dx: -927, dy: -685 });
  });
});

describe("isPosition", () => {
  it("accepts the four corners and nothing else", () => {
    for (const p of POSITIONS) expect(isPosition(p)).toBe(true);
    for (const v of ["center", "", null, undefined, 3]) expect(isPosition(v)).toBe(false);
  });
});
