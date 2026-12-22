import type { CapturedMetadata } from "@tellfix/shared";
import { describe, expect, it } from "vitest";

import {
  actionRows,
  buildCurl,
  consoleRows,
  formatPayload,
  othersLabel,
  relativeClock,
  requestRows,
  slowInteractionRows,
  trailCursor,
  trailTimes,
} from "./trail";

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
  it("splits the trail's errors from the rest, keeping timestamps and repeats", () => {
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
    expect(errors).toEqual([{ at: T0 + 1, level: "error", text: "boom", repeats: 1 }]);
    expect(others).toEqual([
      { at: T0, level: "warn", text: "Stock is low", repeats: 3 },
      { at: T0 + 2, level: "log", text: "cart saved", repeats: 1 },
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
  it("shows a path on the page's origin, timestamps, optional payloads, outcome and time, and marks failures", () => {
    const rows = requestRows(
      metadata({
        requests: [
          { at: T0, method: "GET", url: "https://shop.test/api/cart?id=1", status: 200, ms: 42 },
          {
            at: T0 + 1,
            method: "POST",
            url: "https://pay.test/charge",
            status: 502,
            ms: 1234,
            requestHeaders: { authorization: "redacted", "content-type": "application/json" },
            responseHeaders: { "content-type": "application/json" },
            requestBody: '{"promoCode":"SAVE20"}',
            responseBody: '{"error":"bad gateway"}',
          },
          { at: T0 + 2, method: "GET", url: "https://shop.test/api/me", failed: "network", ms: 3 },
          { at: T0 + 3, method: "GET", url: "https://shop.test/api/slow" },
        ],
      }),
    );
    expect(rows).toEqual([
      {
        at: T0,
        method: "GET",
        address: "/api/cart?id=1",
        url: "https://shop.test/api/cart?id=1",
        outcome: "200",
        took: "42 ms",
        failed: false,
      },
      {
        at: T0 + 1,
        method: "POST",
        address: "https://pay.test/charge",
        url: "https://pay.test/charge",
        outcome: "502",
        took: "1.2 s",
        failed: true,
        requestHeaders: { authorization: "redacted", "content-type": "application/json" },
        responseHeaders: { "content-type": "application/json" },
        requestBody: '{"promoCode":"SAVE20"}',
        responseBody: '{"error":"bad gateway"}',
      },
      {
        at: T0 + 2,
        method: "GET",
        address: "/api/me",
        url: "https://shop.test/api/me",
        outcome: "Failed: network",
        took: "3 ms",
        failed: true,
      },
      {
        at: T0 + 3,
        method: "GET",
        address: "/api/slow",
        url: "https://shop.test/api/slow",
        outcome: "No response yet",
        failed: false,
      },
    ]);
  });

  it("is empty for a report from before the trail", () => {
    expect(requestRows(metadata())).toEqual([]);
  });
});

describe("relativeClock, buildCurl, and formatPayload", () => {
  it("formats positive and negative relative clocks", () => {
    expect(relativeClock(T0 + 14_000, T0)).toBe("0:14");
    expect(relativeClock(T0 - 3_000, T0)).toBe("-0:03");
    expect(relativeClock(undefined, T0)).toBeUndefined();
    expect(relativeClock(T0, undefined)).toBeUndefined();
  });

  it("builds a shell-escaped cURL command using redacted URL, headers, and body", () => {
    expect(
      buildCurl({
        method: "POST",
        url: "https://shop.test/api/checkout?token=redacted",
        requestHeaders: { "content-type": "application/json", authorization: "redacted" },
        requestBody: '{"note":"it\'s broken"}',
      }),
    ).toBe(
      `curl -X POST 'https://shop.test/api/checkout?token=redacted' -H 'content-type: application/json' -H 'authorization: redacted' --data-raw '{"note":"it'\\''s broken"}'`,
    );
    expect(buildCurl({ method: "GET", url: "https://shop.test/api/cart" })).toBe("curl 'https://shop.test/api/cart'");
  });

  it("pretty-prints valid JSON and leaves plain text intact", () => {
    expect(formatPayload('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(formatPayload("plain error text")).toBe("plain error text");
  });
});

describe("trailCursor", () => {
  it("moves the replay clock back to the last trail entry at or before it", () => {
    const times = trailTimes(
      metadata({
        console: [{ at: T0 + 3_000, level: "error", text: "boom" }],
        requests: [{ at: T0 + 1_000, method: "GET", url: "https://shop.test/a" }],
      }),
    );
    expect(times).toEqual([T0 + 1_000, T0 + 3_000]);
    expect(trailCursor(times, T0, 500)).toBe(Number.NEGATIVE_INFINITY);
    expect(trailCursor(times, T0, 1_000)).toBe(1_000);
    // every frame between two entries lands on the same value, so state doesn't change
    expect(trailCursor(times, T0, 1_016)).toBe(1_000);
    expect(trailCursor(times, T0, 2_999)).toBe(1_000);
    expect(trailCursor(times, T0, 60_000)).toBe(3_000);
    expect(trailCursor([], T0, 60_000)).toBe(Number.NEGATIVE_INFINITY);
  });
});

describe("slowInteractionRows", () => {
  it("lists them oldest first, with how slow and how long before the report", () => {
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
      { at: T0, kind: "Key press", took: "240 ms", before: "1 min before" },
      { at: T0 + 50_000, kind: "Click", target: "button#save", took: "1.5 s", before: "12 s before" },
    ]);
  });

  it("leaves out when for no report time, and is empty for a report without them", () => {
    expect(slowInteractionRows(metadata({ slowInteractions: [{ at: T0, type: "click", ms: 300 }] }))).toEqual([
      { at: T0, kind: "Click", took: "300 ms" },
    ]);
    expect(slowInteractionRows(metadata())).toEqual([]);
  });

  it("puts them on the replay's cursor with the rest of the trail", () => {
    const times = trailTimes(
      metadata({
        console: [{ at: T0 + 3_000, level: "error", text: "boom" }],
        slowInteractions: [{ at: T0 + 1_000, type: "click", ms: 300 }],
        actions: [{ at: T0 + 2_000, type: "click", target: "button#pay", label: "Pay" }],
      }),
    );
    expect(times).toEqual([T0 + 1_000, T0 + 2_000, T0 + 3_000]);
  });
});

describe("actionRows", () => {
  it("formats clicks, inputs, and navigations oldest first with relative before labels", () => {
    const rows = actionRows(
      metadata({
        actions: [
          { at: T0, type: "navigate", url: "https://shop.test/cart?step=1" },
          { at: T0 + 2_000, type: "input", target: "input#email", repeats: 3 },
          { at: T0 + 4_000, type: "click", target: "button#pay", label: "Pay now" },
        ],
      }),
      new Date(T0 + 10_000).toISOString(),
    );
    expect(rows).toEqual([
      {
        at: T0,
        type: "navigate",
        kind: "Navigate",
        address: "/cart?step=1",
        url: "https://shop.test/cart?step=1",
        repeats: 1,
        before: "10 s before",
      },
      {
        at: T0 + 2_000,
        type: "input",
        kind: "Input",
        target: "input#email",
        repeats: 3,
        before: "8 s before",
      },
      {
        at: T0 + 4_000,
        type: "click",
        kind: "Click",
        target: "button#pay",
        label: "Pay now",
        repeats: 1,
        before: "6 s before",
      },
    ]);
    expect(actionRows(metadata())).toEqual([]);
  });
});
