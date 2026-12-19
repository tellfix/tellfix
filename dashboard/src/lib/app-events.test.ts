import { describe, expect, it } from "vitest";

import { tapMarks, tapsIn, TAP_SHOWN_S } from "./app-events";

const viewport = { width: 400, height: 800 };

describe("tapsIn", () => {
  it("keeps the taps that say where they were", () => {
    const events = [
      { at: 5000, type: "tap", x: 100, y: 200, label: "Pay" },
      { at: 4000, type: "tap", label: "no place" },
      { at: 3000, type: "screen", name: "Home", x: 1, y: 1 },
      { at: -1, type: "tap", x: 1, y: 1 },
      "junk",
      null,
    ];
    expect(tapsIn(events)).toEqual([{ ago: 5000, x: 100, y: 200 }]);
  });
});

describe("tapMarks", () => {
  const taps = [{ ago: 2000, x: 100, y: 200 }];

  it("marks a tap at its moment in a video that ends at the report", () => {
    // a 10 s video: 2 s before its end is 8 s in
    expect(tapMarks(taps, 10, 8.1, viewport)).toEqual([{ key: "2000:100:200", left: 0.25, top: 0.25 }]);
    expect(tapMarks(taps, 10, 7.9, viewport)).toEqual([]);
    expect(tapMarks(taps, 10, 8 + TAP_SHOWN_S + 0.01, viewport)).toEqual([]);
  });

  it("leaves out taps from before the video began, or off the screen", () => {
    expect(tapMarks([{ ago: 20_000, x: 1, y: 1 }], 10, 0, viewport)).toEqual([]);
    expect(tapMarks([{ ago: 0, x: 500, y: 1 }], 10, 10, viewport)).toEqual([]);
  });

  it("marks nothing before the video's length is known", () => {
    expect(tapMarks(taps, Number.NaN, 8, viewport)).toEqual([]);
    expect(tapMarks(taps, 0, 0, viewport)).toEqual([]);
    expect(tapMarks(taps, 10, 8, { width: 0, height: 0 })).toEqual([]);
  });
});
