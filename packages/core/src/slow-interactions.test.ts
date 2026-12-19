import { afterEach, describe, expect, it, vi } from "vitest";
import { captureMetadata, captureSlowInteractions, type SlowInteractionLog } from "./metadata.ts";

// A stand-in for the browser's Event Timing: `emit` delivers entries the way
// a PerformanceObserver callback gets them.
type Entry = { name: string; interactionId: number; startTime: number; duration: number; target: unknown };
let observers: { callback: (list: { getEntries(): Entry[] }) => void; options: unknown; on: boolean }[] = [];
const emit = (...entries: Entry[]) => {
  for (const o of observers) if (o.on) o.callback({ getEntries: () => entries });
};

function supportEventTiming({ interactionId = true } = {}) {
  observers = [];
  class FakeObserver {
    static supportedEntryTypes = ["event", "paint"];
    private readonly o;
    constructor(callback: (list: { getEntries(): Entry[] }) => void) {
      this.o = { callback, options: undefined as unknown, on: false };
      observers.push(this.o);
    }
    observe(options: unknown) {
      this.o.options = options;
      this.o.on = true;
    }
    disconnect() {
      this.o.on = false;
    }
  }
  // Only its prototype is read, for whether entries carry interactionId.
  const FakeEventTiming = { prototype: interactionId ? { interactionId: 0 } : {} };
  vi.stubGlobal("PerformanceObserver", FakeObserver);
  vi.stubGlobal("PerformanceEventTiming", FakeEventTiming);
  // The page has been open 10 s; `timeOrigin` is left as it is, since a
  // laptop's sleep can put it out of step with the wall clock.
  vi.spyOn(Date, "now").mockReturnValue(WALL + 10_000);
  vi.spyOn(performance, "now").mockReturnValue(10_000);
}

/** The wall clock when the page's monotonic clock read 0. */
const WALL = 1_765_000_000_000;
/** Epoch ms for a monotonic `startTime`. */
const at = (t: number) => Math.round(WALL + t);

const live: SlowInteractionLog[] = [];
const start = (options?: Parameters<typeof captureSlowInteractions>[0]) => {
  const log = captureSlowInteractions(options);
  live.push(log);
  return log;
};
const entry = (over: Partial<Entry>): Entry => ({
  name: "click",
  interactionId: 1,
  startTime: 1_000,
  duration: 300,
  target: null,
  ...over,
});

afterEach(() => {
  for (const log of live.splice(0)) log.stop();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("captureSlowInteractions", () => {
  it("asks for event timing at 200 ms, including what came before it started", () => {
    supportEventTiming();
    start();
    expect(observers[0]?.options).toEqual({ type: "event", durationThreshold: 200, buffered: true });
  });

  it("keeps the worst latency of each interaction, named by its element", () => {
    supportEventTiming();
    document.body.innerHTML = `<button id="save">Save</button>`;
    const save = document.getElementById("save");
    const log = start();
    emit(
      entry({ name: "pointerdown", startTime: 1_000, duration: 216, target: save }),
      entry({ name: "pointerup", startTime: 1_040, duration: 480, target: save }),
      entry({ name: "click", startTime: 1_041, duration: 472, target: save }),
      entry({ name: "keydown", interactionId: 2, startTime: 5_000.4, duration: 240.6, target: null }),
    );
    expect(log.snapshot()).toEqual([
      { at: at(1_000), type: "click", target: "button#save", ms: 480 },
      { at: at(5_000.4), type: "keypress", ms: 241 },
    ]);
  });

  it("leaves out events that aren't interactions, and ones under the threshold", () => {
    supportEventTiming();
    const log = start({ threshold: 300 });
    emit(entry({ name: "mouseover", interactionId: 0 }), entry({ duration: 299 }));
    expect(log.snapshot()).toEqual([]);
  });

  it("keeps only the last 10", () => {
    supportEventTiming();
    const log = start();
    for (let id = 1; id <= 12; id++) emit(entry({ interactionId: id, startTime: id }));
    const kept = log.snapshot() ?? [];
    expect(kept).toHaveLength(10);
    expect(kept[0]?.at).toBe(at(3));
  });

  it("keeps no more than ingest takes, however many it was asked for", () => {
    supportEventTiming();
    const log = start({ max: 30 });
    for (let id = 1; id <= 30; id++) emit(entry({ interactionId: id, startTime: id }));
    expect(log.snapshot()).toHaveLength(20);
  });

  it("leaves out Tellfix's own UI and the buttons that open it", () => {
    supportEventTiming();
    document.body.innerHTML = `<div data-tellfix-host><b></b></div><button data-tellfix>Feedback</button>`;
    const log = start();
    emit(
      entry({ interactionId: 1, target: document.querySelector("b") }),
      entry({ interactionId: 2, target: document.querySelector("button") }),
    );
    expect(log.snapshot()).toEqual([]);
  });

  it("leaves out an element inside the widget's shadow root", () => {
    supportEventTiming();
    document.body.innerHTML = `<div data-tellfix-host></div>`;
    const shadow = document.querySelector("div")?.attachShadow({ mode: "open" });
    const button = document.createElement("button");
    shadow?.appendChild(document.createElement("div")).appendChild(button);
    const log = start();
    emit(entry({ target: button }));
    expect(log.snapshot()).toEqual([]);
  });

  it("holds those over by `until`, so later ones can't push them out, and takes in a late one", () => {
    supportEventTiming();
    const log = start();
    emit(entry({ interactionId: 1, startTime: 0, duration: 300 }));
    const read = log.hold(at(1_000));
    // reported a moment after the hold, though it was over before `until`
    emit(entry({ interactionId: 2, startTime: 400, duration: 500 }));
    // one still running at `until` isn't the bug's
    emit(entry({ interactionId: 3, startTime: 900, duration: 300 }));
    expect(read()?.map((e) => e.at)).toEqual([at(0), at(400)]);
    for (let id = 4; id <= 20; id++) emit(entry({ interactionId: id, startTime: 2_000 + id }));
    expect(log.snapshot(at(1_000))).toEqual([]);
    expect(read()?.map((e) => e.at)).toEqual([at(0)]);
  });

  it("gives only those over by `until`, so the click that opened Tellfix isn't one", () => {
    supportEventTiming();
    const log = start();
    emit(entry({ interactionId: 1, startTime: 0, duration: 300 }), entry({ interactionId: 2, startTime: 1_000 }));
    const until = at(1_100);
    expect(log.snapshot(until)?.map((e) => e.ms)).toEqual([300]);
    expect(log.snapshot()).toHaveLength(2);
  });

  it("stops listening on stop()", () => {
    supportEventTiming();
    const log = start();
    log.stop();
    emit(entry({}));
    expect(log.snapshot()).toEqual([]);
  });

  it("does nothing where interactions can't be timed (Safari)", () => {
    supportEventTiming({ interactionId: false });
    const log = start();
    expect(observers[0]?.on ?? false).toBe(false);
    expect(log.snapshot()).toBeUndefined();
    expect(() => log.stop()).not.toThrow();
  });

  it("does nothing without PerformanceObserver at all", () => {
    vi.stubGlobal("PerformanceObserver", undefined);
    const log = start();
    expect(log.snapshot()).toBeUndefined();
    expect(() => log.stop()).not.toThrow();
  });
});

describe("captureMetadata slow interactions", () => {
  it("carries them when given, and leaves the key out when not", () => {
    const slow = [{ at: 1, type: "click" as const, ms: 300 }];
    expect(captureMetadata({ slowInteractions: slow }).slowInteractions).toEqual(slow);
    expect(captureMetadata()).not.toHaveProperty("slowInteractions");
  });
});
