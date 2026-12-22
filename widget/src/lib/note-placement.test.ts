import { describe, expect, it } from "vitest";

import { NOTE_INPUT, placeNote } from "./note-placement.ts";

const PHONE = { x: 0, y: 0, width: 375, height: 667 };
/** The box typed into for a note at `at`. */
const boxOf = (at: { x: number; y: number }) => ({
  left: at.x - NOTE_INPUT.padding,
  top: at.y - NOTE_INPUT.baseline,
  right: at.x - NOTE_INPUT.padding + NOTE_INPUT.width,
  bottom: at.y - NOTE_INPUT.baseline + NOTE_INPUT.height,
});

describe("placeNote", () => {
  it("leaves a note where it was asked for when there is room", () => {
    expect(placeNote({ x: 60, y: 300 }, PHONE)).toEqual({ x: 60, y: 300 });
  });

  it("keeps the box on screen at every edge", () => {
    for (const x of [0, 374])
      for (const y of [0, 666]) {
        const box = boxOf(placeNote({ x, y }, PHONE));
        expect(box.left).toBeGreaterThanOrEqual(8);
        expect(box.top).toBeGreaterThanOrEqual(8);
        expect(box.right).toBeLessThanOrEqual(375 - 8);
        expect(box.bottom).toBeLessThanOrEqual(667 - 8);
      }
  });

  it("goes above a toolbar it would be under, and above what is on top of that", () => {
    const toolbar = { x: 10, y: 550, width: 355, height: 90 };
    const hint = { x: 40, y: 514, width: 300, height: 28 };
    expect(boxOf(placeNote({ x: 60, y: 600 }, PHONE, [toolbar])).bottom).toBeLessThanOrEqual(550);
    expect(boxOf(placeNote({ x: 60, y: 600 }, PHONE, [toolbar, hint])).bottom).toBeLessThanOrEqual(514);
  });

  it("stays low beside a toolbar that doesn't reach it", () => {
    const wide = { x: 0, y: 0, width: 1280, height: 800 };
    const toolbar = { x: 324, y: 726, width: 632, height: 50 };
    expect(boxOf(placeNote({ x: 20, y: 795 }, wide, [toolbar])).bottom).toBe(800 - 8);
  });
});
