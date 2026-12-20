import { runInThisContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EARLY_KEY,
  EARLY_MAX,
  EARLY_SNIPPET,
  EARLY_SNIPPET_HASH,
  EARLY_TRAIL_KEY,
  earlyErrors,
  earlyTrail,
  installEarlyCollector,
  resetEarlyErrors,
} from "./early.ts";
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
  const existing = Reflect.get(window, EARLY_TRAIL_KEY) as { stop?: () => void } | undefined;
  existing?.stop?.();
  Reflect.deleteProperty(window, EARLY_TRAIL_KEY);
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

describe("installEarlyCollector and earlyTrail", () => {
  it("captures pre-click console and redacted fetch requests, then drains and removes wrappers on mount", async () => {
    const origFetch = window.fetch;
    const fakeFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("fail")) return new Response("err", { status: 500 });
      return new Response("ok", { status: 200 });
    });
    window.fetch = fakeFetch as unknown as typeof fetch;

    try {
      const stop = installEarlyCollector();
      expect(typeof stop).toBe("function");

      // Preserve console return value
      const ret = (console.error as (...a: unknown[]) => unknown)("pre-click boom");
      expect(ret).toBe("host's own return");
      console.warn("pre-click warn");
      console.log("pre-click log");
      errorEvent("Uncaught Error: pre-click uncaught");
      rejection("pre-click rejection");

      // Redact secrets in URLs before storage
      await window.fetch("https://api.example.test/fail?token=secret123&page=1", { method: "POST" });
      await new Promise((resolve) => setTimeout(resolve, 0));

      const errors = captureErrors();
      const trail = captureTrail({ console: "warn", network: true });

      // Collector wrappers were unwound before live trail wrappers took over
      console.error("post-click boom");
      await window.fetch("https://api.example.test/ok");
      await new Promise((resolve) => setTimeout(resolve, 0));

      const snap = trail.snapshot();
      expect(snap.console?.map((m) => [m.level, m.text])).toEqual([
        ["error", "pre-click boom"],
        ["warn", "pre-click warn"],
        ["error", "Uncaught Error: pre-click uncaught"],
        ["error", "Unhandled rejection: pre-click rejection"],
        ["error", "post-click boom"],
      ]);
      expect(snap.requests?.map((r) => [r.method, r.url, r.status])).toEqual([
        ["POST", "https://api.example.test/fail?token=redacted&page=1", 500],
        ["GET", "https://api.example.test/ok", 200],
      ]);
      expect(errors.snapshot()).toEqual([
        "pre-click boom",
        "Uncaught Error: pre-click uncaught",
        "Unhandled rejection: pre-click rejection",
        "post-click boom",
      ]);

      errors.stop();
      trail.stop();
      expect(console.error).toBe(host);
      expect(window.fetch).toBe(fakeFetch);
    } finally {
      window.fetch = origFetch;
    }
  });

  it("caps buffered console and request entries at EARLY_MAX", async () => {
    const origFetch = window.fetch;
    window.fetch = vi.fn(async () => new Response("ok", { status: 200 })) as unknown as typeof fetch;
    try {
      installEarlyCollector();
      for (let i = 0; i < EARLY_MAX + 15; i++) {
        console.error(`err ${i}`);
        await window.fetch(`https://api.example.test/item/${i}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 0));

      const drained = earlyTrail();
      expect(drained.console).toHaveLength(EARLY_MAX);
      expect(drained.console[0]?.text).toBe("err 15");
      expect(drained.requests).toHaveLength(EARLY_MAX);
      expect(drained.requests.at(-1)?.url).toBe(`https://api.example.test/item/${EARLY_MAX + 14}`);
    } finally {
      window.fetch = origFetch;
    }
  });

  it("is idempotent when installed twice and returns original fetch rejection unchanged", async () => {
    const origFetch = window.fetch;
    const boom = new TypeError("Failed to fetch");
    window.fetch = vi.fn(async () => {
      throw boom;
    }) as unknown as typeof fetch;
    try {
      installEarlyCollector();
      const wrappedFetch = window.fetch;
      installEarlyCollector();
      expect(window.fetch).toBe(wrappedFetch);

      await expect(window.fetch("https://api.example.test/down")).rejects.toBe(boom);
      await new Promise((resolve) => setTimeout(resolve, 0));

      const drained = earlyTrail();
      expect(drained.requests).toHaveLength(1);
      expect(drained.requests[0]).toMatchObject({
        method: "GET",
        url: "https://api.example.test/down",
        failed: "network",
      });
    } finally {
      window.fetch = origFetch;
    }
  });
});
