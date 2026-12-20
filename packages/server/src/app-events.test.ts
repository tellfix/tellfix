import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { appEventLogSchema, crashSchema, crashSummary, STACK_HEAD } from "./app-events.ts";
import { DEFAULT_INGEST_LIMITS, parseIngest } from "./ingest.ts";

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));

const payload = {
  projectKey: "pk_test",
  text: "it closed",
  metadata: {
    url: "",
    title: "Checkout",
    viewport: { width: 393, height: 852 },
    devicePixelRatio: 2,
    userAgent: "UA",
    language: "en",
    timezone: "UTC",
    consoleErrors: [],
    platform: "android",
  },
};

const json = (value: unknown, type = "application/json") =>
  new File([typeof value === "string" ? value : JSON.stringify(value)], "x.json", { type });
const png = () => new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "s.png", { type: "image/png" });

function upload(files: Record<string, File>, body: unknown = payload) {
  const fd = new FormData();
  fd.append("json", JSON.stringify(body));
  for (const [name, f] of Object.entries(files)) fd.append(name, f);
  return new Request("http://x/ingest", { method: "POST", body: fd });
}

describe("the events and crash fixtures", () => {
  it("parse with nothing dropped", () => {
    const events = fixture("mobile-events.json");
    expect(appEventLogSchema.parse(events)).toEqual(events);
    const crash = fixture("mobile-crash.json");
    expect(crashSchema.parse(crash)).toEqual(crash);
  });
});

describe("parseIngest: events", () => {
  it("reads and keeps the event log, unknown types and fields included", async () => {
    const log = {
      v: 1,
      events: [
        { at: 10, type: "tap", label: "Pay" },
        { at: 5, type: "pinch", scale: 2 },
      ],
    };
    const result = await parseIngest(upload({ screenshot: png(), events: json(log) }), DEFAULT_INGEST_LIMITS);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events).toEqual(log);
    expect(result.files.events?.type).toBe("application/json");
  });

  it("rejects a log that isn't the format", async () => {
    for (const bad of [
      { events: [] },
      { v: 2, events: [] },
      { v: 1, events: [{ type: "tap" }] },
      { v: 1, events: [{ at: -1, type: "tap" }] },
    ]) {
      expect(await parseIngest(upload({ screenshot: png(), events: json(bad) }), DEFAULT_INGEST_LIMITS)).toMatchObject({
        status: 400,
        body: { error: "Invalid events" },
      });
    }
    expect(
      await parseIngest(upload({ screenshot: png(), events: json("{nope") }), DEFAULT_INGEST_LIMITS),
    ).toMatchObject({
      status: 400,
      body: { error: "Invalid events json" },
    });
    expect(
      await parseIngest(
        upload({ screenshot: png(), events: json({ v: 1, events: [] }, "text/plain") }),
        DEFAULT_INGEST_LIMITS,
      ),
    ).toMatchObject({ status: 400, body: { error: "events must be application/json" } });
  });

  it("drops what was typed from an input event, if an SDK sent it", async () => {
    const log = {
      v: 1,
      events: [
        { at: 9, type: "input", field: "Card number", text: "4242 4242 4242 4242", value: "4242" },
        { at: 8, type: "input", value: "hunter2" },
        { at: 7, type: "tap", label: "Pay" },
      ],
    };
    const result = await parseIngest(upload({ screenshot: png(), events: json(log) }), DEFAULT_INGEST_LIMITS);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.events?.events).toEqual([
      { at: 9, type: "input", field: "Card number" },
      { at: 8, type: "input" },
      { at: 7, type: "tap", label: "Pay" },
    ]);
  });

  it("caps the part's size and its number of events", async () => {
    const limits = { ...DEFAULT_INGEST_LIMITS, eventsBytes: 10 };
    expect(await parseIngest(upload({ screenshot: png(), events: json({ v: 1, events: [] }) }), limits)).toMatchObject({
      status: 413,
      body: { error: "events too large" },
    });
    const many = { v: 1, events: Array.from({ length: 1001 }, (_, i) => ({ at: i, type: "tap" })) };
    expect(await parseIngest(upload({ screenshot: png(), events: json(many) }), DEFAULT_INGEST_LIMITS)).toMatchObject({
      status: 400,
    });
  });

  it("is not a capture on its own: a wordless bug still needs something shown", async () => {
    const { text: _text, ...wordless } = payload;
    void _text;
    expect(
      await parseIngest(upload({ events: json({ v: 1, events: [] }) }, wordless), DEFAULT_INGEST_LIMITS),
    ).toMatchObject({
      status: 400,
      body: { error: "Missing screenshot, video, session, text or audio" },
    });
  });
});

describe("parseIngest: crash", () => {
  it("takes a crash as the bug's capture, with no screenshot and no words", async () => {
    const crash = fixture("mobile-crash.json");
    const { text: _text, ...wordless } = payload;
    void _text;
    const result = await parseIngest(upload({ crash: json(crash) }, wordless), DEFAULT_INGEST_LIMITS);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.crash).toEqual(crash);
    expect(result.files.screenshot).toBeUndefined();
  });

  it("drops the optional version marker from what it hands back", async () => {
    const crash = { ...(fixture("mobile-crash.json") as object), v: 1 };
    const result = await parseIngest(upload({ crash: json(crash) }), DEFAULT_INGEST_LIMITS);
    expect(result.ok && result.crash && "v" in result.crash).toBe(false);
  });

  it("rejects a crash missing what every reader shows", async () => {
    const { reason: _reason, ...noReason } = fixture("mobile-crash.json") as Record<string, unknown>;
    void _reason;
    for (const bad of [noReason, { ...noReason, reason: "  " }, { ...noReason, reason: "x", kind: "oom" }]) {
      expect(await parseIngest(upload({ crash: json(bad) }), DEFAULT_INGEST_LIMITS)).toMatchObject({
        status: 400,
        body: { error: "Invalid crash" },
      });
    }
  });

  it("caps the part's size", async () => {
    const limits = { ...DEFAULT_INGEST_LIMITS, crashBytes: 10 };
    expect(await parseIngest(upload({ crash: json(fixture("mobile-crash.json")) }), limits)).toMatchObject({
      status: 413,
      body: { error: "crash too large" },
    });
  });
});

describe("crashSummary", () => {
  it("keeps the stack's first lines and counts the rest", () => {
    const stack = Array.from({ length: 100 }, (_, i) => `frame ${i}`).join("\n");
    const summary = crashSummary({ kind: "anr", at: 1, reason: "REASON_ANR", stack, appVersion: "1", build: "2" });
    expect(summary.stackHead.split("\n")).toHaveLength(STACK_HEAD.lines);
    expect(summary.stackHead.startsWith("frame 0\nframe 1")).toBe(true);
    expect(summary.stackLines).toBe(100);
    expect(summary).not.toHaveProperty("stack");
    expect(summary).not.toHaveProperty("exception");
  });

  it("cuts a head of very long lines to its character cap", () => {
    const summary = crashSummary({
      kind: "crash",
      at: 1,
      reason: "r",
      stack: "x".repeat(10_000),
      appVersion: "1",
      build: "2",
    });
    expect(summary.stackHead).toHaveLength(STACK_HEAD.chars);
    expect(summary.stackLines).toBe(1);
  });

  it("counts an empty stack as no lines", () => {
    expect(crashSummary({ kind: "hang", at: 1, reason: "r", stack: "", appVersion: "1", build: "2" }).stackLines).toBe(
      0,
    );
  });
});
