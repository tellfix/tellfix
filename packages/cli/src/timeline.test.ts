import type { CapturedMetadata } from "@tellfix/shared";
import { describe, expect, it } from "vitest";

import {
  actionLine,
  ago,
  componentText,
  consoleLine,
  duration,
  failedRequests,
  hasTrail,
  mergeTimeline,
  requestLine,
  shownTimeline,
  signedClock,
  slowInteractionLine,
  timelineLines,
  trailTimeline,
  untrailedErrors,
  withTrail,
} from "./timeline.ts";

const T0 = 1_765_000_000_000;

function metadata(over: Partial<CapturedMetadata> = {}): CapturedMetadata {
  return {
    url: "https://shop.test/checkout?step=2",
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

describe("requestLine", () => {
  const page = "https://shop.test/checkout";
  it("says where it went and how it ended, as a path on the page's own origin", () => {
    expect(
      requestLine({ at: T0, method: "POST", url: "https://shop.test/api/pay?x=1", status: 500, ms: 1_240 }, page),
    ).toBe("POST /api/pay?x=1 → 500 (1.2 s)");
    expect(requestLine({ at: T0, method: "GET", url: "https://cdn.test/a.json", status: 200, ms: 38 }, page)).toBe(
      "GET https://cdn.test/a.json → 200 (38 ms)",
    );
    expect(requestLine({ at: T0, method: "GET", url: "https://shop.test/me", failed: "network", ms: 3 }, page)).toBe(
      "GET /me → failed: network (3 ms)",
    );
    expect(requestLine({ at: T0, method: "GET", url: "https://shop.test/slow" }, page)).toBe(
      "GET /slow → no response yet",
    );
  });

  it("shows an address it can't read as it came", () => {
    expect(requestLine({ at: T0, method: "GET", url: "not a url", status: 200 }, page)).toBe("GET not a url → 200");
  });

  it("stays compatible with requests carrying opt-in redacted headers and bodies", () => {
    expect(
      requestLine(
        {
          at: T0,
          method: "POST",
          url: "https://shop.test/api/checkout",
          status: 500,
          ms: 1_200,
          requestHeaders: { authorization: "redacted", "content-type": "application/json" },
          responseHeaders: { "content-type": "application/json" },
          requestBody: '{"promoCode":"SAVE20"}',
          responseBody: '{"error":"Promo validation failed","token":"redacted"}',
        },
        page,
      ),
    ).toBe("POST /api/checkout → 500 (1.2 s)");
  });
});

describe("consoleLine", () => {
  it("names the level, keeps it to one line and counts repeats", () => {
    expect(consoleLine({ at: T0, level: "error", text: "TypeError: x\n    at pay (app.js:1)" })).toBe(
      "console.error: TypeError: x at pay (app.js:1)",
    );
    expect(consoleLine({ at: T0, level: "warn", text: "retrying", repeats: 4 })).toBe("console.warn: retrying (x4)");
    expect(consoleLine({ at: T0, level: "log", text: "a".repeat(1_000) })).toHaveLength("console.log: ".length + 300);
  });
});

describe("failedRequests", () => {
  it("counts an error status and no response at all, not a request still running", () => {
    const requests = [
      { at: 1, method: "GET", url: "https://a.test/ok", status: 200 },
      { at: 2, method: "GET", url: "https://a.test/redirect", status: 304 },
      { at: 3, method: "GET", url: "https://a.test/me", status: 401 },
      { at: 4, method: "GET", url: "https://a.test/down", failed: "network" as const },
      { at: 5, method: "GET", url: "https://a.test/slow" },
    ];
    expect(failedRequests({ requests }).map((r) => r.at)).toEqual([3, 4]);
    expect(failedRequests({})).toEqual([]);
  });
});

describe("slowInteractionLine", () => {
  it("says what was slow, on which element, how slow and how long before the report", () => {
    const click = { at: T0, type: "click" as const, target: "button#save", ms: 480 };
    expect(slowInteractionLine(click)).toBe("click on button#save took 480 ms");
    expect(slowInteractionLine(click, T0 + 12_400)).toBe("click on button#save took 480 ms (12 s before the report)");
    expect(slowInteractionLine(click, T0 + 200)).toBe("click on button#save took 480 ms (1 s before the report)");
    expect(slowInteractionLine(click, T0 + 3 * 60_000)).toBe(
      "click on button#save took 480 ms (3 min before the report)",
    );
    expect(slowInteractionLine({ at: T0, type: "keypress", ms: 1_250 }, T0 + 2 * 3_600_000)).toBe(
      "key press took 1.3 s (2 h before the report)",
    );
  });

  it("says nothing of when for a report time before it, a clock out of step", () => {
    expect(slowInteractionLine({ at: T0, type: "click", ms: 300 }, T0 - 1)).toBe("click took 300 ms");
  });

  it("rounds before it picks the unit, so a minute never reads 60 s", () => {
    expect(ago(59_400)).toBe("59 s");
    expect(ago(59_600)).toBe("1 min");
    expect(ago(59 * 60_000 + 50_000)).toBe("1 h");
  });
});

describe("timelines", () => {
  const trail = metadata({
    console: [{ at: T0 + 2_000, level: "error", text: "cart is undefined" }],
    requests: [
      { at: T0 - 5_000, method: "GET", url: "https://shop.test/api/cart", status: 200, ms: 40 },
      { at: T0 + 2_000, method: "POST", url: "https://shop.test/api/pay", status: 500, ms: 120 },
    ],
  });

  it("merges the trail into the replay's steps on its clock, before Record at negative times", () => {
    const steps = [
      { at: 0, text: "opened /checkout" },
      { at: 2_000, text: 'clicked the "Pay" button' },
      { at: 4_000, text: "the recording ends" },
    ];
    expect(timelineLines(mergeTimeline(steps, trail, T0))).toEqual([
      "-0:05  GET /api/cart → 200 (40 ms)",
      " 0:00  opened /checkout",
      ' 0:02  clicked the "Pay" button',
      " 0:02  console.error: cart is undefined",
      " 0:02  POST /api/pay → 500 (120 ms)",
      " 0:04  the recording ends",
    ]);
  });

  it("leaves the steps alone for a report without a trail, or a replay without a start", () => {
    const steps = [{ at: 0, text: "opened /checkout" }];
    expect(withTrail(steps, metadata(), T0)).toEqual(steps);
    expect(withTrail(steps, trail, undefined)).toEqual(steps);
    expect(withTrail(steps, trail, T0)).toHaveLength(4);
  });

  it("without a replay, counts from the first line", () => {
    expect(timelineLines(trailTimeline(trail))).toEqual([
      "0:00  GET /api/cart → 200 (40 ms)",
      "0:07  console.error: cart is undefined",
      "0:07  POST /api/pay → 500 (120 ms)",
    ]);
    expect(trailTimeline(metadata())).toEqual([]);
  });

  it("puts the slow interactions on the timeline", () => {
    const slow = metadata({
      ...trail,
      slowInteractions: [{ at: T0 + 1_000, type: "click", target: "button#pay", ms: 900 }],
    });
    expect(timelineLines(trailTimeline(slow))).toContain("0:06  slow click on button#pay took 900 ms");
  });

  it("formats user actions and interleaves them chronologically on the timeline", () => {
    const page = "https://shop.test/checkout";
    expect(actionLine({ at: T0, type: "click", target: "button#pay", label: "Pay now" }, page)).toBe(
      'clicked "Pay now" (button#pay)',
    );
    expect(actionLine({ at: T0, type: "click", target: "div#card" }, page)).toBe("clicked div#card");
    expect(actionLine({ at: T0, type: "click", target: "button#pay", label: "Pay", repeats: 3 }, page)).toBe(
      'clicked "Pay" (button#pay) (x3)',
    );
    expect(actionLine({ at: T0, type: "input", target: "input#email" }, page)).toBe("input on input#email");
    expect(actionLine({ at: T0, type: "navigate", url: "not a url\n0:00  clicked" }, page)).toBe(
      "navigated to not a url 0:00 clicked",
    );
    expect(actionLine({ at: T0, type: "navigate", url: "https://shop.test/cart?step=1" }, page)).toBe(
      "navigated to /cart?step=1",
    );

    const withActions = metadata({
      ...trail,
      actions: [
        { at: T0 - 4_000, type: "navigate", url: "https://shop.test/checkout" },
        { at: T0, type: "input", target: "input#email" },
        { at: T0 + 1_000, type: "click", target: "button#pay", label: "Pay" },
      ],
    });
    expect(timelineLines(trailTimeline(withActions))).toEqual([
      "0:00  GET /api/cart → 200 (40 ms)",
      "0:01  navigated to /checkout",
      "0:05  input on input#email",
      '0:06  clicked "Pay" (button#pay)',
      "0:07  console.error: cart is undefined",
      "0:07  POST /api/pay → 500 (120 ms)",
    ]);
  });

  it("leaves the clicks and typing the replay already tells out of the merged timeline", () => {
    const merged = mergeTimeline(
      [
        { at: 1_000, text: 'clicked the "Pay" button' },
        { at: 5_000, text: "the recording ended" },
      ],
      metadata({
        actions: [
          { at: T0 - 2_000, type: "click", target: "a#cart", label: "Cart" },
          { at: T0 + 1_000, type: "click", target: "button#pay", label: "Pay" },
          { at: T0 + 2_000, type: "input", target: "input#email" },
          { at: T0 + 3_000, type: "navigate", url: "https://shop.test/done" },
          { at: T0 + 9_000, type: "click", target: "a#help", label: "Help" },
        ],
      }),
      T0,
    );
    expect(merged.map((step) => step.text)).toEqual([
      'clicked "Cart" (a#cart)',
      'clicked the "Pay" button',
      expect.stringContaining("/done"),
      "the recording ended",
      'clicked "Help" (a#help)',
    ]);
  });

  it("tells a report with a trail from an older one", () => {
    expect(hasTrail(metadata())).toBe(false);
    expect(hasTrail(metadata({ requests: [] }))).toBe(true);
    // the console and requests turned off, slow interactions or actions kept
    expect(hasTrail(metadata({ slowInteractions: [] }))).toBe(true);
    expect(hasTrail(metadata({ actions: [] }))).toBe(true);
  });

  it("lists on their own the console errors the trail doesn't hold", () => {
    const consoleErrors = ["TypeError: x is undefined", "boom"];
    // an older widget: no trail at all
    expect(untrailedErrors(metadata({ consoleErrors }))).toEqual(consoleErrors);
    // the trail's console turned off, error capture still on
    expect(untrailedErrors(metadata({ consoleErrors, console: [], requests: [] }))).toEqual(consoleErrors);
    // the trail holds one: the other is older than its 50 lines
    const error = { at: T0, level: "error" as const, text: "boom" };
    const warn = { at: T0, level: "warn" as const, text: "TypeError: x is undefined" };
    expect(untrailedErrors(metadata({ consoleErrors, console: [warn, error] }))).toEqual(["TypeError: x is undefined"]);
    // a long error the trail holds cut short is the same error
    const long = `Error: ${"x".repeat(3_000)}`;
    const cutShort = { at: T0, level: "error" as const, text: long.slice(0, 2_000) };
    expect(untrailedErrors(metadata({ consoleErrors: [long], console: [cutShort] }))).toEqual([]);
    // but a short one isn't taken for a longer one it starts
    expect(untrailedErrors(metadata({ consoleErrors: ["Error: a"], console: [{ ...error, text: "Error" }] }))).toEqual([
      "Error: a",
    ]);
  });

  it("shows the recording's steps before the page's lines from before Record", () => {
    const before = Array.from({ length: 70 }, (_, i) => ({ at: -70_000 + i * 1000, text: `GET /api/poll ${i}` }));
    const recorded = Array.from({ length: 20 }, (_, i) => ({ at: i * 1000, text: `Click ${i}` }));
    const shown = shownTimeline([...before, ...recorded], 80);
    expect(shown.earlier).toBe(10);
    expect(shown.later).toBe(0);
    expect(shown.lines[0]?.text).toBe("GET /api/poll 10");
    expect(shown.lines.at(-1)?.text).toBe("Click 19");
    // a long recording: every line before Record goes, then the tail
    const long = shownTimeline(
      [...before.slice(0, 5), ...Array.from({ length: 100 }, (_, i) => ({ at: i, text: `s${i}` }))],
      80,
    );
    expect(long).toMatchObject({ earlier: 5, later: 20 });
    expect(long.lines[0]?.text).toBe("s0");
    // what fits is shown whole
    expect(shownTimeline(recorded, 80)).toEqual({ lines: recorded, earlier: 0, later: 0 });
  });
});

describe("clocks", () => {
  it("counts before Record as negative, and rounds a moment before it to zero", () => {
    expect(signedClock(65_000)).toBe("1:05");
    expect(signedClock(-5_400)).toBe("-0:05");
    expect(signedClock(-400)).toBe("0:00");
    expect(duration(999)).toBe("999 ms");
    expect(duration(1_000)).toBe("1.0 s");
  });
});

describe("componentText", () => {
  it("joins the names outermost first and adds the source when there is one", () => {
    const source = { file: "src/billing/Card.tsx", line: 42, column: 7 };
    expect(componentText({ stack: ["SettingsPage", "BillingCard", "SaveButton"], source })).toBe(
      "SettingsPage › BillingCard › SaveButton (src/billing/Card.tsx:42)",
    );
    expect(componentText({ stack: ["a", "b"] })).toBe("a › b");
    expect(componentText({ stack: [], source })).toBe("src/billing/Card.tsx:42");
    expect(componentText({ stack: [] })).toBeUndefined();
    expect(componentText(undefined)).toBeUndefined();
  });
});
