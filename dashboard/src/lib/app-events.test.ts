import { describe, expect, it } from "vitest";

import { screenAt, tapMarks, tapsIn, TAP_SHOWN_S } from "./app-events";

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

it("aligns the active route and taps with a rolling clip ending at report time", () => {
  const events = [
    { type: "screen", name: "Home", at: 64000 },
    { type: "tap", x: 10, y: 10, at: 31000 },
    { type: "tap", x: 10, y: 20, at: 12500 },
    { type: "screen", name: "Cart", at: 12000 },
  ];
  expect(screenAt(events, 30, 0)).toBe("Home");
  expect(screenAt(events, 30, 17.5)).toBe("Home");
  expect(screenAt(events, 30, 18)).toBe("Cart");
  expect(screenAt([...events, { type: "launch", at: 1000 }], 30, 30)).toBeUndefined();
  const view = { width: 100, height: 100 };
  expect(tapMarks(tapsIn(events), 30, 0, view)).toEqual([]);
  expect(tapMarks(tapsIn(events), 30, 17.5, view)).toMatchObject([{ left: 0.1, top: 0.2 }]);
});
