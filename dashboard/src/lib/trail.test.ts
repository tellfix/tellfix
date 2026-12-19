import type { CapturedMetadata } from "@tellfix/shared";
import { describe, expect, it } from "vitest";

import { consoleRows, othersLabel, requestRows, slowInteractionRows } from "./trail";

const T0 = 1_765_000_000_000;

function metadata(over: Partial<CapturedMetadata> = {}): CapturedMetadata {
  return {
    url: "https://shop.test/checkout",
    title: "Checkout",
    viewport: { width: 1280, height: 800 },
    devicePixelRatio: 1,
    userAgent: "x",
    language: "en",
    timezone: "UTC",
    consoleErrors: [],
    ...over,
  };
}

describe("consoleRows", () => {
  it("splits the trail's errors from the rest, keeping repeats", () => {
    const { errors, others } = consoleRows(
      metadata({
        consoleErrors: ["boom"],
        console: [
          { at: T0, level: "warn", text: "Stock is low", repeats: 3 },
          { at: T0 + 1, level: "error", text: "boom" },
          { at: T0 + 2, level: "log", text: "cart saved" },
        ],
      }),
    );
    expect(errors).toEqual([{ level: "error", text: "boom", repeats: 1 }]);
    expect(others).toEqual([
      { level: "warn", text: "Stock is low", repeats: 3 },
      { level: "log", text: "cart saved", repeats: 1 },
    ]);
    expect(othersLabel(others)).toBe("Console messages");
    expect(othersLabel(others.slice(0, 1))).toBe("Console warnings");
  });

  it("shows an older report's error list, and errors the trail didn't keep", () => {
    expect(consoleRows(metadata({ consoleErrors: ["boom"] })).errors).toEqual([
      { level: "error", text: "boom", repeats: 1 },
    ]);
    // the trail's console turned off, error capture still on
    expect(consoleRows(metadata({ consoleErrors: ["boom"], console: [], requests: [] })).errors).toHaveLength(1);
  });
});

describe("requestRows", () => {
  it("shows a path on the page's origin, the outcome and the time, and marks failures", () => {
    const rows = requestRows(
      metadata({
        requests: [
          { at: T0, method: "GET", url: "https://shop.test/api/cart?id=1", status: 200, ms: 42 },
          { at: T0 + 1, method: "POST", url: "https://pay.test/charge", status: 502, ms: 1234 },
          { at: T0 + 2, method: "GET", url: "https://shop.test/api/me", failed: "network", ms: 3 },
          { at: T0 + 3, method: "GET", url: "https://shop.test/api/slow" },
        ],
      }),
    );
    expect(rows).toEqual([
      { method: "GET", address: "/api/cart?id=1", url: "https://shop.test/api/cart?id=1", outcome: "200", took: "42 ms", failed: false },
      { method: "POST", address: "https://pay.test/charge", url: "https://pay.test/charge", outcome: "502", took: "1.2 s", failed: true },
      { method: "GET", address: "/api/me", url: "https://shop.test/api/me", outcome: "Failed: network", took: "3 ms", failed: true },
      { method: "GET", address: "/api/slow", url: "https://shop.test/api/slow", outcome: "No response yet", failed: false },
    ]);
  });

  it("is empty for a report from before the trail", () => {
    expect(requestRows(metadata())).toEqual([]);
  });
});

describe("slowInteractionRows", () => {
  it("lists them newest first, with how slow and how long before the report", () => {
    const rows = slowInteractionRows(
      metadata({
        slowInteractions: [
          { at: T0, type: "keypress", ms: 240 },
          { at: T0 + 50_000, type: "click", target: "button#save", ms: 1_480 },
        ],
      }),
      new Date(T0 + 62_000).toISOString(),
    );
    expect(rows).toEqual([
      { kind: "Click", target: "button#save", took: "1.5 s", before: "12 s before" },
      { kind: "Key press", took: "240 ms", before: "1 min before" },
    ]);
  });

  it("leaves out when for no report time, and is empty for a report without them", () => {
    expect(slowInteractionRows(metadata({ slowInteractions: [{ at: T0, type: "click", ms: 300 }] }))).toEqual([
      { kind: "Click", took: "300 ms" },
    ]);
    expect(slowInteractionRows(metadata())).toEqual([]);
  });
});
