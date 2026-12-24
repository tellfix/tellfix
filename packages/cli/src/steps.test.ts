import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import {
  appEvents,
  appSteps,
  clock,
  crashStepText,
  type Step,
  sessionEvents,
  sessionSteps,
  sessionText,
  SessionTooBigError,
  stepsHeading,
} from "./steps.ts";

function stepLines(steps: readonly Step[]): string[] {
  return steps.map((step) => `${clock(step.at)}  ${step.text}`);
}

const T0 = 1_764_000_000_000;

// rrweb's serialized nodes: 0 document, 2 element, 3 text.
const el = (id: number, tagName: string, attributes: Record<string, string> = {}, childNodes: unknown[] = []) => ({
  type: 2,
  id,
  tagName,
  attributes,
  childNodes,
});
const txt = (id: number, textContent: string) => ({ type: 3, id, textContent });

/** A checkout page the way rrweb snapshots it. */
const SNAPSHOT = {
  type: 0,
  id: 1,
  childNodes: [
    el(2, "html", {}, [
      el(3, "body", {}, [
        el(4, "label", { for: "email" }, [txt(5, "Email address")]),
        el(6, "input", { id: "email", type: "email" }),
        el(7, "label", {}, [el(8, "input", { type: "checkbox" }), txt(9, " Keep me signed in")]),
        el(10, "button", { class: "pay" }, [el(11, "svg", {}, []), el(12, "span", {}, [txt(13, "Pay\n  now")])]),
        el(14, "select", { name: "country" }),
        el(15, "div", { class: "cart rows" }, [txt(16, "Total £0")]),
        el(17, "a", { href: "/help", "aria-label": "Get help" }, [txt(18, "?")]),
        el(19, "div", { class: "list" }, []),
        el(20, "input", { type: "text", placeholder: "Coupon" }),
        el(21, "script", {}, [txt(22, "var x = 1")]),
      ]),
    ]),
  ],
};

const at = (ms: number, type: number, data: Record<string, unknown>) => ({ type, data, timestamp: T0 + ms });
const click = (ms: number, id: number) => at(ms, 3, { source: 2, type: 2, id, x: 1, y: 1 });
const input = (ms: number, id: number, more: Record<string, unknown> = { text: "***" }) =>
  at(ms, 3, { source: 5, id, ...more });
const scroll = (ms: number, id: number, y: number) => at(ms, 3, { source: 3, id, x: 0, y });

describe("sessionSteps", () => {
  it("reads a session into what the user did, naming each control as it's labelled", () => {
    const events = [
      at(0, 4, { href: "https://acme.test/checkout?step=2#pay", width: 1280, height: 800 }),
      at(5, 2, { node: SNAPSHOT, initialOffset: { top: 0, left: 0 } }),
      click(1_000, 6),
      input(1_200, 6),
      input(1_400, 6),
      input(1_600, 6),
      input(2_000, 8, { isChecked: true }),
      scroll(3_000, 1, 200),
      scroll(3_400, 1, 640),
      scroll(6_000, 1, 0),
      input(7_000, 14, { text: "***" }),
      click(8_000, 13),
      click(8_500, 16),
      click(9_000, 18),
      input(9_500, 20),
      // the app adds a row to the list, and the user clicks into it
      at(10_000, 3, {
        source: 0,
        adds: [{ parentId: 19, nextId: null, node: el(30, "button", { role: "button" }, [txt(31, "Remove coupon")]) }],
        removes: [],
        texts: [{ id: 16, value: "Total £12.50" }],
        attributes: [],
      }),
      click(11_000, 31),
      click(11_500, 16),
      at(12_000, 3, { source: 2, type: 4, id: 15, x: 1, y: 1 }),
      at(13_000, 3, { source: 4, width: 390, height: 844 }),
      // things the log holds that aren't steps
      at(13_100, 3, { source: 1, positions: [] }),
      at(13_200, 3, { source: 2, type: 1, id: 10 }),
      click(14_000, 999),
      at(65_000, 3, { source: 1, positions: [] }),
    ];

    expect(stepLines(sessionSteps(events))).toEqual([
      "0:00  opened https://acme.test/checkout?step=2 (1280x800)",
      '0:01  clicked the "Email address" field',
      '0:01  typed in the "Email address" field',
      '0:02  ticked the "Keep me signed in" checkbox',
      "0:03  scrolled the page to 640 px from the top",
      "0:06  scrolled the page to 0 px from the top",
      '0:07  chose from the "country" menu',
      '0:08  clicked the "Pay now" button',
      '0:08  clicked "Total £0" (div.cart)',
      '0:09  clicked the "Get help" link',
      '0:09  typed in the "Coupon" field',
      '0:11  clicked the "Remove coupon" button',
      '0:11  clicked "Total £12.50" (div.cart)',
      '0:12  double-clicked "Total £12.50" (div.cart)',
      "0:13  resized the window to 390x844",
      "0:14  clicked something the replay doesn't name",
      "1:05  the recording ends",
    ]);
  });

  it("keeps a scroll after a click as its own step, and names pressable inputs and switches", () => {
    const page = {
      type: 0,
      id: 1,
      childNodes: [
        el(2, "body", {}, [
          el(3, "input", { type: "submit", value: "Place order", name: "go" }),
          el(4, "div", { role: "switch", "aria-label": "Dark mode" }),
          el(5, "span", { role: "radio" }, [txt(6, "Express")]),
        ]),
      ],
    };
    const events = [
      at(0, 2, { node: page }),
      scroll(100, 1, 200),
      click(500, 3),
      scroll(1_000, 1, 900),
      click(2_000, 4),
      click(2_500, 6),
    ];
    expect(sessionSteps(events).map((step) => step.text)).toEqual([
      "scrolled the page to 200 px from the top",
      'clicked the "Place order" button',
      "scrolled the page to 900 px from the top",
      'clicked the "Dark mode" checkbox',
      'clicked the "Express" option',
      "the recording ends",
    ]);
  });

  it("removes a node it never placed without losing its neighbours", () => {
    const page = { type: 0, id: 1, childNodes: [el(2, "body", {}, [el(3, "div", {}, [])])] };
    const events = [
      at(0, 2, { node: page }),
      // 50 arrives under 40 before 40 does; then 40 arrives with children of its own
      at(10, 3, { source: 0, adds: [{ parentId: 40, node: el(50, "span") }], removes: [], texts: [], attributes: [] }),
      at(20, 3, {
        source: 0,
        adds: [
          {
            parentId: 3,
            node: el(40, "div", {}, [
              el(41, "a", { href: "/a" }, [txt(42, "First")]),
              el(43, "button", {}, [txt(44, "Last")]),
            ]),
          },
        ],
        removes: [],
        texts: [],
        attributes: [],
      }),
      at(30, 3, { source: 0, adds: [], removes: [{ parentId: 40, id: 50 }], texts: [], attributes: [] }),
      click(40, 40),
    ];
    expect(sessionSteps(events).map((step) => step.text)).toEqual(['clicked "First Last" (div)', "the recording ends"]);
  });

  it("names a field by the label on the page now, not one that was removed", () => {
    const page = {
      type: 0,
      id: 1,
      childNodes: [
        el(2, "body", {}, [
          el(3, "form", {}, [el(4, "label", { for: "name" }, [txt(5, "Old name")]), el(6, "input", { id: "name" })]),
        ]),
      ],
    };
    const mutation = (ms: number, data: Record<string, unknown>) =>
      at(ms, 3, { source: 0, adds: [], removes: [], texts: [], attributes: [], ...data });
    const events = [
      at(0, 2, { node: page }),
      // the form goes, and a new one comes with a field of the same id
      mutation(100, { removes: [{ parentId: 2, id: 3 }] }),
      mutation(200, {
        adds: [
          {
            parentId: 2,
            node: el(10, "form", {}, [
              el(11, "label", { for: "name" }, [txt(12, "Full name")]),
              el(13, "input", { id: "name" }),
            ]),
          },
        ],
      }),
      click(300, 13),
    ];
    expect(sessionSteps(events).map((step) => step.text)).toEqual([
      'clicked the "Full name" field',
      "the recording ends",
    ]);
  });

  it("starts typing again as a new step after the user does something else", () => {
    const events = [
      at(0, 2, { node: SNAPSHOT }),
      input(100, 20),
      click(200, 13),
      input(300, 20),
      input(400, 20),
      scroll(500, 1, 300),
      input(600, 20),
    ];
    expect(sessionSteps(events).map((step) => step.text)).toEqual([
      'typed in the "Coupon" field',
      'clicked the "Pay now" button',
      'typed in the "Coupon" field',
      "scrolled the page to 300 px from the top",
      'typed in the "Coupon" field',
      "the recording ends",
    ]);
  });

  it("names a radio button once, for the one turned on, and notices a new page", () => {
    const page = {
      type: 0,
      id: 1,
      childNodes: [
        el(2, "body", {}, [
          el(3, "input", { type: "radio", id: "fast", name: "ship" }),
          el(4, "label", { for: "fast" }, [txt(5, "Next day")]),
          el(6, "input", { type: "radio", id: "slow", name: "ship" }),
        ]),
      ],
    };
    const events = [
      at(0, 4, { href: "https://acme.test/a" }),
      at(1, 2, { node: page }),
      input(500, 6, { isChecked: false }),
      input(500, 3, { isChecked: true }),
      at(900, 4, { href: "https://acme.test/b" }),
      at(901, 2, { node: page }),
      at(950, 4, { href: "https://acme.test/b" }),
    ];
    expect(stepLines(sessionSteps(events))).toEqual([
      "0:00  opened https://acme.test/a",
      '0:00  picked the "Next day" option',
      "0:00  went to https://acme.test/b",
      "0:00  the recording ends",
    ]);
  });

  it("forgets every node of a removed subtree, however deep", () => {
    let label: Record<string, unknown> = el(901, "label", { for: "email" }, [txt(902, "Old email")]);
    for (let id = 900; id > 500; id -= 1) label = el(id, "div", {}, [label]);
    const page = { type: 0, id: 1, childNodes: [el(2, "body", {}, [el(3, "form", {}, [label])])] };
    const events = [
      at(0, 2, { node: page }),
      at(100, 3, { source: 0, adds: [], removes: [{ parentId: 2, id: 3 }], texts: [], attributes: [] }),
      at(200, 3, {
        source: 0,
        adds: [{ parentId: 2, node: el(20, "input", { id: "email", placeholder: "you@work.com" }) }],
        removes: [],
        texts: [],
        attributes: [],
      }),
      click(300, 20),
    ];
    expect(sessionSteps(events).map((step) => step.text)).toEqual([
      'clicked the "you@work.com" field',
      "the recording ends",
    ]);
  });

  it("reads a page nested far deeper than any real one without running out of stack", () => {
    let deepest: Record<string, unknown> = el(200_001, "button", {}, [txt(200_002, "Deep")]);
    for (let id = 200_000; id > 2; id -= 1) deepest = el(id, "div", {}, [deepest]);
    const events = [
      at(0, 2, { node: { type: 0, id: 1, childNodes: [el(2, "body", {}, [deepest])] } }),
      click(100, 3),
      click(200, 200_002),
    ];
    expect(sessionSteps(events).map((step) => step.text)).toEqual([
      "clicked div",
      "clicked something the replay doesn't name",
      "the recording ends",
    ]);
  });

  it("is empty for a log with nothing in it, and skips what isn't an event", () => {
    expect(sessionSteps([])).toEqual([]);
    expect(sessionSteps([null, 3, "x", { type: 3 }, { timestamp: "soon" }])).toEqual([]);
  });
});

describe("clock", () => {
  it("counts minutes and seconds", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(9_999)).toBe("0:09");
    expect(clock(65_000)).toBe("1:05");
    expect(clock(600_000)).toBe("10:00");
  });
});

describe("sessionText", () => {
  const log = JSON.stringify({ v: 1, events: [{ type: 4, data: {}, timestamp: 1 }], filler: "x".repeat(5_000) });

  it("unzips a gzipped log and passes a plain one through", async () => {
    expect(await sessionText(gzipSync(log))).toBe(log);
    expect(await sessionText(new TextEncoder().encode(log))).toBe(log);
  });

  it("stops at the limit, however small the upload, rather than unpack it all", async () => {
    // a few hundred bytes that unpack to 50 MB
    const bomb = gzipSync(Buffer.alloc(50 * 1024 * 1024));
    expect(bomb.byteLength).toBeLessThan(100_000);
    await expect(sessionText(bomb, 1024 * 1024)).rejects.toBeInstanceOf(SessionTooBigError);
    await expect(sessionText(gzipSync(log), 1_000)).rejects.toBeInstanceOf(SessionTooBigError);
    await expect(sessionText(new TextEncoder().encode(log), 1_000)).rejects.toBeInstanceOf(SessionTooBigError);
  });
});

describe("sessionEvents", () => {
  it("reads the widget's log, a bare array, and nothing else", () => {
    expect(sessionEvents(JSON.stringify({ v: 1, events: [{ type: 4 }] }))).toEqual([{ type: 4 }]);
    expect(sessionEvents(JSON.stringify([{ type: 2 }]))).toEqual([{ type: 2 }]);
    expect(sessionEvents(JSON.stringify({ v: 1 }))).toEqual([]);
  });
});

describe("appSteps", () => {
  // What a native SDK sends: `at` counts back from the report.
  const log = {
    v: 1,
    events: [
      { at: 60_000, type: "launch" },
      { at: 59_000, type: "screen", name: "Cart", class: "CartViewController" },
      { at: 50_000, type: "scroll", target: "Items", direction: "down" },
      { at: 49_500, type: "scroll", target: "Items", direction: "down" },
      { at: 40_000, type: "tap", label: "Checkout", element: "button", x: 10, y: 20 },
      { at: 39_000, type: "screen", name: "Checkout" },
      { at: 30_000, type: "input", field: "Card number" },
      { at: 29_000, type: "input", field: "Card number" },
      { at: 25_000, type: "app", state: "background" },
      { at: 20_000, type: "app", state: "foreground" },
      { at: 19_000, type: "network", status: "offline" },
      { at: 18_000, type: "network", status: "wifi" },
      { at: 10_000, type: "tap", id: "checkout.pay" },
      { at: 9_000, type: "log", level: "error", message: "pay failed:\n  HTTP 502" },
      { at: 8_000, type: "pinch", scale: 2 },
      { at: 7_000, type: "tap", x: 100.4, y: 200.6 },
    ],
  };

  it("reads an app's events into steps, counted from the first", () => {
    expect(stepLines(appSteps(appEvents(JSON.stringify(log))))).toEqual([
      "0:00  the app started",
      '0:01  opened the "Cart" screen',
      '0:10  scrolled down in "Items"',
      '0:20  tapped the "Checkout" button',
      '0:21  opened the "Checkout" screen',
      '0:30  typed in the "Card number" field',
      "0:35  left the app (it went to the background)",
      "0:40  came back to the app",
      "0:41  lost the network",
      "0:42  the network changed to wifi",
      "0:50  tapped checkout.pay",
      "0:51  log.error: pay failed: HTTP 502",
      "0:53  tapped the screen at 100, 201",
      "1:00  started the report",
    ]);
  });

  it("orders events by time, whatever order they came in", () => {
    const steps = appSteps([
      { at: 1_000, type: "tap", label: "B" },
      { at: 3_000, type: "tap", label: "A" },
    ]);
    expect(steps.map((step) => step.text)).toEqual(['tapped "A"', 'tapped "B"', "started the report"]);
  });

  it("places a crash among the steps by its time", () => {
    const steps = appSteps(
      [
        { at: 90_000, type: "tap", label: "Pay now" },
        { at: 10_000, type: "launch" },
      ],
      { kind: "crash", at: 80_000 },
    );
    expect(stepLines(steps)).toEqual([
      '0:00  tapped "Pay now"',
      "0:10  the app crashed",
      "1:20  the app started",
      "1:30  started the report",
    ]);
  });

  it("starts the clock at a crash older than every event", () => {
    const steps = appSteps([{ at: 1_000, type: "launch" }], { kind: "anr", at: 5_000 });
    expect(steps[0]).toEqual({ at: 0, text: crashStepText("anr") });
    expect(steps.at(-1)).toEqual({ at: 5_000, text: "started the report" });
  });

  it("has no steps for no events, or events it can't read", () => {
    expect(appSteps([])).toEqual([]);
    expect(appSteps([null, "x", { type: "tap" }, { at: -5, type: "tap" }, { at: 1, type: "nope" }])).toEqual([]);
  });

  it("cuts what an app sends to one short line", () => {
    const [step] = appSteps([{ at: 1, type: "tap", label: `a\n${"b".repeat(200)}`, element: "button" }]);
    expect(step?.text.length).toBeLessThan(90);
    expect(step?.text).not.toContain("\n");
  });

  it("reads a bare array as well as the envelope", () => {
    expect(appEvents('[{"at":1,"type":"launch"}]')).toHaveLength(1);
    expect(appEvents('{"v":1,"events":[{"at":1,"type":"launch"}]}')).toHaveLength(1);
  });
});

describe("stepsHeading", () => {
  const steps = [
    { at: 0, text: "a" },
    { at: 75_000, text: "b" },
  ];
  it("says where the steps came from", () => {
    expect(stepsHeading(steps, "app")).toBe(
      "Steps (from the app, the last 1:15 before the report; typed text is never recorded):",
    );
    expect(stepsHeading(steps, "session", true)).toBe(
      "Steps (from the session replay, 1:15 long, with the page's requests and console messages; typed text is masked):",
    );
  });
});
