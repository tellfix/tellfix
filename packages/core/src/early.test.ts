import { runInThisContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EARLY_KEY, EARLY_MAX, EARLY_SNIPPET, EARLY_SNIPPET_HASH, earlyErrors, resetEarlyErrors } from "./early.ts";
import { captureErrors } from "./metadata.ts";
import { captureTrail } from "./trail.ts";

// The <head> snippet is run as a page would run it: as a classic script, in
// this page's window, with whatever console.error the page has.

const runSnippet = () => runInThisContext(EARLY_SNIPPET);
const buffer = () => Reflect.get(window, EARLY_KEY) as unknown[] & { off?: boolean };

let host: ReturnType<typeof vi.fn>;
let pageConsoleError: typeof console.error;
beforeEach(() => {
  pageConsoleError = console.error;
  host = vi.fn(() => "host's own return");
  console.error = host as unknown as typeof console.error;
  resetEarlyErrors();
});
afterEach(() => {
  console.error = pageConsoleError;
  Reflect.deleteProperty(window, EARLY_KEY);
  vi.restoreAllMocks();
});

const errorEvent = (message: string) => window.dispatchEvent(new ErrorEvent("error", { message }));
const rejection = (reason: unknown) => {
  // jsdom has no PromiseRejectionEvent; the snippet only reads `reason`.
  const event = Object.assign(new Event("unhandledrejection"), { reason });
  window.dispatchEvent(event);
};

describe("the <head> snippet", () => {
  it("passes every console.error to the page's own, unchanged, and returns what it returned", () => {
    runSnippet();
    const value = { a: 1 };
    const returned = (console.error as (...a: unknown[]) => unknown)("boom", value, 3);
    expect(host).toHaveBeenCalledWith("boom", value, 3);
    expect(returned).toBe("host's own return");
    expect(buffer()).toHaveLength(1);
  });

  it("lets an error thrown by the page's console.error reach the caller, as it would without it", () => {
    console.error = () => {
      throw new Error("host's console throws");
    };
    runSnippet();
    expect(() => console.error("x")).toThrow("host's console throws");
  });

  it("keeps no more than its limit, and still logs past it", () => {
    runSnippet();
    for (let i = 0; i < EARLY_MAX + 10; i++) console.error(`line ${i}`);
    expect(buffer()).toHaveLength(EARLY_MAX);
    expect(host).toHaveBeenCalledTimes(EARLY_MAX + 10);
  });

  it("wraps the console once when it runs twice", () => {
    runSnippet();
    const wrapped = console.error;
    runSnippet();
    expect(console.error).toBe(wrapped);
    console.error("once");
    expect(host).toHaveBeenCalledTimes(1);
  });
});

describe("the snippet's CSP hash", () => {
  it("is the SHA-256 of the snippet exactly as pasted, so script-src can allow it", async () => {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(EARLY_SNIPPET));
    const base64 = btoa(String.fromCharCode(...new Uint8Array(digest)));
    expect(EARLY_SNIPPET_HASH).toBe(`'sha256-${base64}'`);
  });
});

describe("earlyErrors", () => {
  it("reads console errors, uncaught errors and rejections in the order they happened", () => {
    runSnippet();
    console.error("config missing", { id: 7 });
    errorEvent("Uncaught TypeError: x is undefined");
    rejection(new Error("fetch failed"));
    rejection("plain");

    const read = earlyErrors();
    expect(read.map((e) => e.text.split("\n")[0])).toEqual([
      'config missing {"id":7}',
      "Uncaught TypeError: x is undefined",
      "Unhandled rejection: Error: fetch failed",
      "Unhandled rejection: plain",
    ]);
    expect(read.every((e) => typeof e.at === "number")).toBe(true);
  });

  it("turns the snippet off and gives the page its console.error back", () => {
    runSnippet();
    console.error("early");
    earlyErrors();
    expect(console.error).toBe(host);
    errorEvent("late");
    expect(buffer()).toEqual([]);
    expect(buffer().off).toBe(true);
  });

  it("leaves a console.error someone wrapped since in place, and the snippet silent under it", () => {
    runSnippet();
    const snippet = console.error;
    const theirs = (...args: unknown[]) => snippet(...args);
    console.error = theirs;
    earlyErrors();
    expect(console.error).toBe(theirs);
    console.error("after");
    expect(host).toHaveBeenCalledWith("after");
    expect(buffer()).toEqual([]);
  });

  it("reads the buffer once a page", () => {
    runSnippet();
    console.error("early");
    const first = earlyErrors();
    console.error("later");
    expect(earlyErrors()).toBe(first);
  });

  it("is empty without the snippet, and skips anything else on that property", () => {
    expect(earlyErrors()).toEqual([]);
    resetEarlyErrors();
    Reflect.set(window, EARLY_KEY, [null, [1], ["x", "c", []], [5, "c", "not args"], [6, "e", "kept"]]);
    expect(earlyErrors()).toEqual([{ at: 6, text: "kept" }]);
    resetEarlyErrors();
    Reflect.set(window, EARLY_KEY, "not a buffer");
    expect(earlyErrors()).toEqual([]);
  });
});

describe("what the widget keeps", () => {
  it("puts the early errors first, then what comes after, each once", () => {
    runSnippet();
    console.error("before");
    errorEvent("Uncaught Error: before too");

    const errors = captureErrors();
    const trail = captureTrail({ network: false });
    console.error("after");
    errorEvent("Uncaught Error: after too");

    const expected = ["before", "Uncaught Error: before too", "after", "Uncaught Error: after too"];
    expect(errors.snapshot()).toEqual(expected);
    expect(trail.snapshot().console?.map((m) => [m.level, m.text])).toEqual(expected.map((t) => ["error", t]));
    expect(host).toHaveBeenCalledTimes(2);
    errors.stop();
    trail.stop();
    expect(console.error).toBe(host);
  });

  it("keeps an early error's own time, before the snapshot's cut-off", () => {
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    runSnippet();
    console.error("early");
    vi.spyOn(Date, "now").mockReturnValue(5_000);
    const trail = captureTrail({ network: false });
    expect(trail.snapshot(2_000).console).toEqual([{ at: 1_000, level: "error", text: "early" }]);
    trail.stop();
  });

  it("leaves the early errors out of a trail that keeps no console", () => {
    runSnippet();
    console.error("early");
    const trail = captureTrail({ console: false, network: false });
    expect(trail.snapshot().console).toBeUndefined();
    trail.stop();
  });
});
