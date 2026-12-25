import type { eventWithTime } from "rrweb";
import { afterEach, expect, it, vi } from "vitest";
import type { CaptureLoader } from "./loader.ts";
import { EDITABLE } from "./privacy.ts";
import { roughChars, startReplayBuffer, type ReplayBuffer, type StartReplayBufferOptions } from "./replay-buffer.ts";

// A stand-in for rrweb, to say exactly which events come when. How the buffer
// gets on with the real one is in session.rrweb.test.ts.

type Emit = (event: eventWithTime) => void;
const META = 4;
const FULL = 2;
const CHANGE = 3;
const event = (type: number, data: unknown = {}, timestamp = Date.now()) =>
  ({ type, data, timestamp }) as unknown as eventWithTime;

function fakeRrweb() {
  let emit: Emit = () => {};
  const stop = vi.fn();
  const snapshotPage = vi.fn(() => {
    emit(event(META, { href: "https://app.test/?token=secret" }));
    emit(event(FULL, { node: "page" }));
  });
  const record = Object.assign(
    vi.fn((options: { emit: Emit }) => {
      emit = options.emit;
      snapshotPage();
      return stop;
    }),
    { takeFullSnapshot: snapshotPage },
  );
  const loader: CaptureLoader = {
    recorder: async () => ({ record: record as unknown as Awaited<ReturnType<CaptureLoader["recorder"]>>["record"] }),
    rasteriser: () => Promise.reject(new Error("unused")),
  };
  return { loader, record, stop, snapshotPage, emit: (e: eventWithTime) => emit(e) };
}

let buffer: ReplayBuffer | undefined;
const start = (options: StartReplayBufferOptions) => {
  buffer = startReplayBuffer(options);
  return buffer;
};
afterEach(() => {
  buffer?.stop();
  buffer = undefined;
});

it("masks what a recording masks, whatever the host's rrweb options say", async () => {
  const { loader, record } = fakeRrweb();
  const rrweb = { sampling: { scroll: 150 }, maskAllInputs: false, recordDOM: false };
  await start({ loader, rrweb }).ready;
  expect(record).toHaveBeenCalledWith(
    expect.objectContaining({
      sampling: { scroll: 150 },
      recordDOM: true,
      maskAllInputs: true,
      blockClass: "rr-block",
      ignoreClass: "rr-ignore",
      maskTextClass: "rr-mask",
      maskTextSelector: EDITABLE,
    }),
  );
});

it.each([
  [{}, 60_000, 15_000],
  [{ windowMs: 300_000 }, 120_000, 30_000],
  [{ windowMs: 60_000, checkoutMs: 60_000 }, 60_000, 30_000],
  [{ windowMs: 60_000, checkoutMs: 1 }, 60_000, 1_000],
  [{ windowMs: Number.NaN, checkoutMs: -1 }, 60_000, 15_000],
])("%j keeps %d ms and snapshots every %d", async (options, windowMs, checkoutEveryNms) => {
  const { loader, record } = fakeRrweb();
  const kept = start({ loader, ...options });
  await kept.ready;
  expect(kept.windowMs).toBe(windowMs);
  expect(record).toHaveBeenCalledWith(expect.objectContaining({ checkoutEveryNms }));
});

it("says when there is something to attach, and scrubs the page's address", async () => {
  const { loader } = fakeRrweb();
  const kept = start({ loader });
  const heard = vi.fn(() => kept.hasEvents());
  kept.subscribe(heard);
  expect(kept.hasEvents()).toBe(false);
  await kept.ready;
  expect(heard).toHaveReturnedWith(true);
  expect(kept.snapshot().flat()[0]?.data).toEqual({ href: "https://app.test/?token=redacted" });
  kept.stop();
  expect(kept.hasEvents()).toBe(false);
  expect(kept.snapshot()).toEqual([]);
});

it("lets go of its oldest part when a busy page fills it, and keeps the latest", async () => {
  const { loader, emit, snapshotPage } = fakeRrweb();
  const kept = start({ loader });
  await kept.ready;
  // 40 MB of changes inside one checkout interval
  const text = "x".repeat(100_000);
  for (let i = 0; i < 400; i++) emit(event(CHANGE, { i, text }));

  const parts = kept.snapshot();
  const size = JSON.stringify(parts).length;
  expect(size).toBeLessThan(16_000_000);
  expect(size).toBeGreaterThan(8_000_000);
  // whole parts went: each still starts with the page
  for (const part of parts) expect(part.slice(0, 2).map((e) => e.type as number)).toEqual([META, FULL]);
  expect(parts.flat().at(-1)?.data).toMatchObject({ i: 399 });
  expect(snapshotPage.mock.calls.length).toBeLessThan(20);
});

it("never snapshots a big page for less change than the page itself", async () => {
  const { loader, emit, snapshotPage } = fakeRrweb();
  const kept = start({ loader });
  await kept.ready;
  emit(event(FULL, { node: "x".repeat(8_000_000) }));
  snapshotPage.mockClear();
  for (let i = 0; i < 70; i++) emit(event(CHANGE, { text: "x".repeat(100_000) }));
  expect(snapshotPage).not.toHaveBeenCalled();
});

it("never starts rrweb when it was stopped before rrweb loaded", async () => {
  const { loader, record } = fakeRrweb();
  const kept = start({ loader });
  kept.stop();
  await kept.ready;
  expect(record).not.toHaveBeenCalled();
});

it("leaves the page alone when rrweb can't be loaded", async () => {
  const kept = start({
    loader: {
      recorder: () => Promise.reject(new Error("offline")),
      rasteriser: () => Promise.reject(new Error("offline")),
    },
  });
  await expect(kept.ready).rejects.toThrow("offline");
  expect(kept.hasEvents()).toBe(false);
});

it.each([
  ["empty string", "", 3],
  ["string", "hello", 8],
  ["number", 42, 6],
  ["boolean", true, 6],
  ["undefined", undefined, 6],
  ["null", null, 6],
  ["empty array", [], 2],
  ["empty object", {}, 2],
])("estimates %s size with roughChars", (_label, value, expected) => {
  expect(roughChars(value)).toBe(expected);
});

it("estimates nested arrays and plain objects close to JSON length", () => {
  const snapshot = {
    type: 2,
    timestamp: 1_700_000_000_000,
    data: {
      node: {
        type: 0,
        id: 1,
        childNodes: [
          {
            type: 2,
            id: 2,
            tagName: "div",
            attributes: { class: "card", "data-id": "item-1" },
            childNodes: [{ type: 3, id: 3, textContent: "Hello world" }, [1, "two", null, [true, { nested: "value" }]]],
          },
        ],
      },
    },
  };
  const estimated = roughChars(snapshot);
  const actual = JSON.stringify(snapshot).length;
  expect(estimated).toBeGreaterThanOrEqual(actual * 0.8);
  expect(estimated).toBeLessThanOrEqual(actual * 1.5);
});

it("ignores inherited prototype properties and handles null-prototype objects in roughChars", () => {
  const proto = { inherited: "x".repeat(10_000) };
  const derived = Object.assign(Object.create(proto) as Record<string, unknown>, { own: "ok" });
  expect(roughChars(derived)).toBe(roughChars({ own: "ok" }));

  const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, { own: "ok" });
  expect(roughChars(nullProto)).toBe(roughChars({ own: "ok" }));
});
