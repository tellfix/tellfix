import { runInThisContext } from "node:vm";
import { EARLY_SNIPPET } from "@tellfix/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EXTENSION_LOG, startExtensionLog, widgetLogs, type ExtensionLog } from "./extension-log.ts";

// The page's log from before the extension's widget, and how the widget reads it.

const KEY = Symbol.for(EXTENSION_LOG);
const pageLog = () => Reflect.get(window, KEY) as ExtensionLog | undefined;
const pageError = console.error;
const pageWarn = console.warn;
const pageLogLine = console.log;
const pageFetch = window.fetch;
let widget: ReturnType<typeof widgetLogs> | undefined;

beforeEach(() => {
  console.error = () => {};
  console.warn = () => {};
  console.log = () => {};
  window.fetch = (async () => ({ status: 500 })) as unknown as typeof fetch;
});
afterEach(() => {
  widget?.trail.stop();
  widget?.consoleErrors.stop();
  widget = undefined;
  pageLog()?.stop();
  vi.useRealTimers();
  Reflect.deleteProperty(window, "__tellfixEarly");
  console.error = pageError;
  console.warn = pageWarn;
  console.log = pageLogLine;
  window.fetch = pageFetch;
});

const lines = () => widget!.trail.snapshot().console?.map((m) => [m.level, m.text, m.repeats ?? 1]);

describe("the extension's log", () => {
  it("gives the widget what the page did before it, and after, once each", async () => {
    startExtensionLog();
    console.error("before");
    await window.fetch("https://api.test/pay?token=s3cret&page=1", { method: "POST" });
    widget = widgetLogs();
    console.error("after");
    await window.fetch("https://api.test/after");

    expect(lines()).toEqual([
      ["error", "before", 1],
      ["error", "after", 1],
    ]);
    expect(widget.consoleErrors.snapshot()).toEqual(["before", "after"]);
    expect(widget.trail.snapshot().requests?.map((r) => [r.method, r.url, r.status])).toEqual([
      ["POST", "https://api.test/pay?token=redacted&page=1", 500],
      ["GET", "https://api.test/after", 500],
    ]);
    // the clicks are the widget's own
    expect(widget.trail.snapshot().actions).toEqual([]);
  });

  it("keeps errors and warnings only, so a chatty page doesn't push them out", () => {
    startExtensionLog();
    console.error("the bug");
    for (let i = 0; i < 60; i++) console.log("chatter", i);
    for (let i = 0; i < 60; i++) console.warn("again");
    widget = widgetLogs();
    expect(lines()).toEqual([
      ["error", "the bug", 1],
      ["warn", "again", 60],
    ]);
  });

  it("doesn't repeat what the page's <head> snippet kept too", () => {
    startExtensionLog();
    runInThisContext(EARLY_SNIPPET);
    console.error("at startup");
    widget = widgetLogs();
    expect(lines()).toEqual([["error", "at startup", 1]]);
    expect(widget.consoleErrors.snapshot()).toEqual(["at startup"]);
  });

  it("starts once, and still answers a widget mounted again for another project", () => {
    startExtensionLog();
    const first = pageLog();
    startExtensionLog();
    expect(pageLog()).toBe(first);
    console.error("before");
    const before = widgetLogs();
    before.trail.stop();
    before.consoleErrors.stop();
    widget = widgetLogs();
    expect(lines()).toEqual([["error", "before", 1]]);
  });

  it("goes with what it kept once stopped, leaving the widget its own log", () => {
    const host = console.error;
    startExtensionLog();
    console.error("before");
    pageLog()!.stop();
    expect(Reflect.has(window, KEY)).toBe(false);
    expect(console.error).toBe(host);

    startExtensionLog();
    console.error("before");
    widget = widgetLogs();
    pageLog()!.stop();
    console.error("after");
    expect(lines()).toEqual([["error", "after", 1]]);
    expect(widget.consoleErrors.snapshot()).toEqual(["after"]);
  });

  it("doesn't replace the widget's log with one switched on after it", () => {
    vi.useFakeTimers({ now: 1_000 });
    widget = widgetLogs();
    console.error("first");
    vi.setSystemTime(2_000);
    startExtensionLog();
    console.error("second");
    expect(lines()?.map(([, text]) => text)).toEqual(["first", "second"]);
  });
});
