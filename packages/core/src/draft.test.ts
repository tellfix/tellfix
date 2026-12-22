import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureErrors } from "./metadata.ts";
import { createTellfix, type Tellfix } from "./tellfix.ts";
import type { CaptureLoader } from "./loader.ts";
import type { Mark } from "./marks.ts";
import type { SessionRecordingOptions } from "./session.ts";
import type { Report, Transport } from "./transport.ts";

// jsdom has no screenshotting; the capture module is swapped for promises the
// tests settle by hand so the timing cases can be driven exactly.
const capture = vi.hoisted(() => ({
  captureViewport: vi.fn<() => Promise<Blob>>(),
  captureFullPage: vi.fn<(options: { signal: AbortSignal }) => Promise<Blob>>(),
  bakeMarks: vi.fn<(shot: Blob, marks: Mark[], options?: unknown) => Promise<Blob>>(),
}));
vi.mock("./capture.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./capture.ts")>()),
  captureViewport: capture.captureViewport,
  captureFullPage: capture.captureFullPage,
  bakeMarks: capture.bakeMarks,
}));

const recorder = vi.hoisted(() => ({
  start: vi.fn<(options: SessionRecordingOptions) => void>(),
  /** `events` defaults to a few: a log the recorder actually wrote to. */
  stop: vi.fn<() => Promise<{ session: Blob; audio: Blob | null; events?: number }>>(),
  pause: vi.fn(),
  resume: vi.fn(),
  paused: false,
  /** What each recording's `ready` is; resolved unless a test says otherwise. */
  ready: { current: Promise.resolve() as Promise<void> },
  /** Optional override for gzipJson in size-cap tests. */
  gzipJson: null as ((json: string) => Promise<Blob>) | null,
}));
vi.mock("./session.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./session.ts")>()),
  canSessionRecord: () => true,
  gzipJson: (json: string) =>
    recorder.gzipJson ? recorder.gzipJson(json) : Promise.resolve(new Blob([json], { type: "application/json" })),
  startSessionRecording: (options: SessionRecordingOptions) => {
    recorder.start(options);
    recorder.paused = false;
    return {
      maxMs: options.maxMs ?? 60_000,
      ready: recorder.ready.current,
      stop: () => recorder.stop().then((c) => ({ events: 3, ...c })),
      micActive: () => true,
      setMicMuted: () => {},
      pause: () => {
        recorder.paused = true;
        recorder.pause();
      },
      resume: () => {
        recorder.paused = false;
        recorder.resume();
      },
      isPaused: () => recorder.paused,
    };
  },
}));

/** A promise settled from outside. */
function deferred<T>() {
  let resolve: (v: T) => void = () => {};
  let reject: (e: Error) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const blob = (tag: string) => new Blob([tag], { type: "image/png" });
const box: Mark = { kind: "box", id: "b", color: "#f00", x: 10, y: 20, width: 100, height: 50 };
const flush = () => new Promise((r) => setTimeout(r, 0));

const sent: Report[] = [];
const send = vi.fn(async (report: Report) => {
  sent.push(report);
  return { id: "issue-1" };
});
const transport: Transport = { send };

const originalConsoleError = console.error;
let urls = 0;
const createObjectURL = vi.fn(() => `blob:${++urls}`);
const revokeObjectURL = vi.fn();
let bb: Tellfix;

beforeEach(() => {
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  // jsdom does no layout, so there is nothing under a point; the real thing is
  // covered by selector.test.ts.
  document.elementFromPoint = () => document.body;
  urls = 0;
  sent.length = 0;
  send.mockClear();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  capture.captureViewport.mockReset();
  capture.bakeMarks.mockReset();
  recorder.start.mockReset();
  recorder.stop.mockReset();
  recorder.ready.current = Promise.resolve();
  bb = createTellfix({ transport });
});

afterEach(() => {
  bb.destroy();
});

describe("Draft screenshots", () => {
  it("publishes the shot when it lands and clears pending", async () => {
    const shot = deferred<Blob>();
    capture.captureViewport.mockReturnValue(shot.promise);
    const draft = bb.draft();
    const seen: boolean[] = [];
    draft.subscribe(() => seen.push(draft.getState().screenshotPending));

    draft.captureScreenshot();
    expect(draft.getState().screenshotPending).toBe(true);

    shot.resolve(blob("plain"));
    await flush();
    expect(draft.getState()).toMatchObject({
      screenshotUrl: "blob:1",
      screenshotPending: false,
      screenshotFailed: false,
    });
    expect(seen.at(-1)).toBe(false);
  });

  it("submits the baked shot when the bake is still in flight", async () => {
    capture.captureViewport.mockResolvedValue(blob("plain"));
    const bake = deferred<Blob>();
    capture.bakeMarks.mockReturnValue(bake.promise);
    const baked = blob("baked");
    const draft = bb.draft();

    draft.captureScreenshot();
    await flush();
    draft.markUp([box]);
    expect(draft.getState().screenshotPending).toBe(true);

    const submitted = draft.submit({ text: "hi" });
    bake.resolve(baked);
    await submitted;

    expect(sent[0]?.screenshot).toBe(baked);
    expect(sent[0]?.region).toMatchObject({ x: 10, y: 20, width: 100, height: 50 });
    expect(sent[0]?.region?.selector).toBe("html > body");
    expect(sent[0]?.metadata.selector).toBe("html > body");
    // the plain shot's URL was handed back when the bake replaced it
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:1");
  });

  it("names the React component under the marks, and leaves it out on a page React didn't render", async () => {
    capture.captureViewport.mockResolvedValue(blob("plain"));
    capture.bakeMarks.mockResolvedValue(blob("baked"));
    const draft = bb.draft();
    draft.captureScreenshot();
    await flush();
    draft.markUp([box]);
    await draft.submit({ text: "plain page" });
    expect(sent[0]?.region).not.toHaveProperty("component");
    expect(sent[0]?.metadata).not.toHaveProperty("component");

    function SaveButton() {}
    const fiber = { type: "body", _debugOwner: { type: SaveButton, _debugOwner: null } };
    Object.assign(document.body, { __reactFiber$test: fiber });
    try {
      draft.cancel();
      draft.captureScreenshot();
      await flush();
      draft.markUp([box]);
      await draft.submit({ text: "react page" });
    } finally {
      delete (document.body as unknown as Record<string, unknown>).__reactFiber$test;
    }
    expect(sent[1]?.region?.component).toEqual({ stack: ["SaveButton"] });
    expect(sent[1]?.metadata.component).toEqual({ stack: ["SaveButton"] });
  });

  it("falls back to the plain shot when the bake fails", async () => {
    const plain = blob("plain");
    capture.captureViewport.mockResolvedValue(plain);
    capture.bakeMarks.mockRejectedValue(new Error("no canvas"));
    const draft = bb.draft();

    draft.captureScreenshot();
    await flush();
    draft.markUp([box]);
    await draft.submit({});

    expect(sent[0]?.screenshot).toBe(plain);
    expect(draft.getState().screenshotFailed).toBe(false);
  });

  it("fails closed when baking a draft with a blur mark fails so the unredacted shot is never uploaded", async () => {
    const plain = blob("plain-with-pii");
    const blurMark: Mark = { kind: "blur", id: "r", color: "#f00", x: 10, y: 10, width: 120, height: 30 };
    capture.captureViewport.mockResolvedValue(plain);
    capture.bakeMarks.mockRejectedValue(new Error("canvas unavailable"));
    const draft = bb.draft();

    draft.captureScreenshot();
    await flush();
    expect(draft.getState().screenshotUrl).toBe("blob:1");

    draft.markUp([blurMark]);
    await flush();
    expect(draft.getState()).toMatchObject({
      screenshotUrl: null,
      screenshotFailed: true,
      screenshotPending: false,
    });

    await draft.submit({ text: "billing bug" });
    expect(sent[0]?.screenshot).toBeUndefined();
    expect(sent[0]?.text).toBe("billing bug");
  });

  it("ignores blur marks when computing region if any non-blur mark exists", async () => {
    const blurMark: Mark = { kind: "blur", id: "r", color: "#f00", x: 0, y: 0, width: 400, height: 40 };
    capture.captureViewport.mockResolvedValue(blob("plain"));
    capture.bakeMarks.mockResolvedValue(blob("baked"));
    const draft = bb.draft();

    draft.captureScreenshot();
    await flush();
    draft.markUp([blurMark, box]);
    await draft.submit({ text: "broken button" });

    expect(sent[0]?.region).toMatchObject({ x: 10, y: 20, width: 100, height: 50 });
  });

  it("uses blur marks for region when no non-blur mark exists", async () => {
    const blurMark: Mark = { kind: "blur", id: "r", color: "#f00", x: 5, y: 15, width: 120, height: 30 };
    capture.captureViewport.mockResolvedValue(blob("plain"));
    capture.bakeMarks.mockResolvedValue(blob("baked"));
    const draft = bb.draft();

    draft.captureScreenshot();
    await flush();
    draft.markUp([blurMark]);
    await draft.submit({ text: "redacted only" });

    expect(sent[0]?.region).toMatchObject({ x: 5, y: 15, width: 120, height: 30 });
  });

  it("flags a failed capture but still lets the report go out", async () => {
    capture.captureViewport.mockRejectedValue(new Error("timeout"));
    const draft = bb.draft();

    draft.captureScreenshot();
    await flush();
    expect(draft.getState()).toMatchObject({ screenshotFailed: true, screenshotPending: false });

    await draft.submit({ text: "still worth filing" });
    expect(sent[0]?.screenshot).toBeUndefined();
    expect(sent[0]?.text).toBe("still worth filing");
  });

  it("keeps the newest shot when an older, slower capture lands after it", async () => {
    const slow = deferred<Blob>();
    const fast = deferred<Blob>();
    capture.captureViewport.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    const draft = bb.draft();
    const newest = blob("newest");

    draft.captureScreenshot();
    draft.captureScreenshot();
    fast.resolve(newest);
    await flush();
    slow.resolve(blob("stale"));
    await flush();
    expect(createObjectURL).toHaveBeenCalledTimes(1);

    await draft.submit({});
    expect(sent[0]?.screenshot).toBe(newest);
  });

  it("does not flag a failure for an older capture beside a newer shot", async () => {
    const slow = deferred<Blob>();
    capture.captureViewport.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(blob("good"));
    const draft = bb.draft();

    draft.captureScreenshot();
    draft.captureScreenshot();
    await flush();
    slow.reject(new Error("timeout"));
    await flush();
    expect(draft.getState()).toMatchObject({ screenshotFailed: false, screenshotPending: false });
    expect(draft.getState().screenshotUrl).not.toBeNull();
  });

  it("bakes a second markup onto the plain shot, not onto the first bake", async () => {
    const plain = blob("plain");
    capture.captureViewport.mockResolvedValue(plain);
    capture.bakeMarks.mockImplementation(async () => blob("baked"));
    const draft = bb.draft();
    const arrow: Mark = { ...box, id: "c", x: 300 };

    draft.captureScreenshot();
    draft.markUp([box]);
    await flush();
    draft.markUp([box, arrow]);
    await draft.submit({});

    expect(capture.bakeMarks).toHaveBeenCalledTimes(2);
    expect(capture.bakeMarks.mock.calls[1]?.[0]).toBe(plain);
    expect(capture.bakeMarks.mock.calls[1]?.[1]).toEqual([box, arrow]);
  });

  it("flags a capture that fails under a bake still waiting on it", async () => {
    capture.captureViewport.mockRejectedValue(new Error("timeout"));
    const draft = bb.draft();
    draft.captureScreenshot();
    draft.markUp([box]);
    await flush();
    expect(draft.getState()).toMatchObject({ screenshotFailed: true, screenshotPending: false });
  });

  it("drops a shot that lands after cancel", async () => {
    const shot = deferred<Blob>();
    capture.captureViewport.mockReturnValue(shot.promise);
    const draft = bb.draft();

    draft.captureScreenshot();
    draft.cancel();
    shot.resolve(blob("late"));
    await flush();

    expect(draft.getState().screenshotUrl).toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("hands the object URL back on cancel", async () => {
    capture.captureViewport.mockResolvedValue(blob("plain"));
    const draft = bb.draft();
    draft.captureScreenshot();
    await flush();

    draft.cancel();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:1");
    expect(draft.getState().screenshotUrl).toBeNull();
  });

  it("captures the full page when captureScreenshot({ fullPage: true }) is requested", async () => {
    const full = blob("full-page");
    capture.captureFullPage.mockResolvedValue(full);
    const draft = bb.draft();

    draft.captureScreenshot({ fullPage: true });
    await draft.submit({});

    expect(capture.captureFullPage).toHaveBeenCalledTimes(1);
    expect(capture.captureViewport).not.toHaveBeenCalled();
    expect(sent[0]?.screenshot).toBe(full);
  });

  it("names the element under a mark on a full page, wherever the page is scrolled", async () => {
    capture.captureFullPage.mockResolvedValue(blob("full-page"));
    capture.bakeMarks.mockResolvedValue(blob("baked"));
    const target = document.createElement("button");
    target.id = "far-down";
    document.body.appendChild(target);
    let scrollY = 1500;
    vi.spyOn(window, "scrollY", "get").mockImplementation(() => scrollY);
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation((to: unknown) => {
      scrollY = (to as ScrollToOptions).top ?? 0;
    });
    target.getBoundingClientRect = () => new DOMRect(100, 4000 - scrollY, 60, 40);
    const originalFromPoint = document.elementFromPoint;
    document.elementFromPoint = (_x, y) => (Math.abs(y - (4020 - scrollY)) < 20 && y < innerHeight ? target : null);

    try {
      const draft = bb.draft();
      draft.captureScreenshot({ fullPage: true });
      expect(draft.getState().pageWidth).toBe(window.innerWidth);
      await flush();
      const mark: Mark = { id: "m", kind: "box", color: "#e11d48", x: 96, y: 3996, width: 68, height: 48 };
      draft.markUp([mark]);
      await draft.submit({});

      expect(capture.bakeMarks.mock.calls.at(-1)?.[2]).toMatchObject({ pageWidth: window.innerWidth });
      // The region stays where it is on the page, as on the screenshot.
      expect(sent[0]?.region).toEqual({ x: 96, y: 3996, width: 68, height: 48, selector: "button#far-down" });
      expect(scrollY).toBe(1500);
      expect(scrollTo).toHaveBeenCalled();
    } finally {
      document.elementFromPoint = originalFromPoint;
      target.remove();
      vi.restoreAllMocks();
    }
  });

  it("stops a full-page capture on cancel, and when another screenshot replaces it", () => {
    capture.captureFullPage.mockReturnValue(new Promise(() => {}));
    capture.captureViewport.mockResolvedValue(blob("plain"));
    const draft = bb.draft();
    const signals = () => capture.captureFullPage.mock.calls.map(([options]) => options.signal.aborted);
    capture.captureFullPage.mockClear();

    draft.captureScreenshot({ fullPage: true });
    expect(signals()).toEqual([false]);
    draft.captureScreenshot({ fullPage: true });
    expect(signals()).toEqual([true, false]);
    draft.cancel();
    expect(signals()).toEqual([true, true]);
    expect(draft.getState().pageWidth).toBeNull();
  });

  it("never falls back to the whole screenshot when a crop can't be applied", async () => {
    capture.captureViewport.mockResolvedValue(blob("whole"));
    capture.bakeMarks.mockRejectedValue(new Error("The crop is outside the screenshot"));
    const draft = bb.draft();
    draft.captureScreenshot();
    await flush();

    draft.markUp([], { x: 10, y: 10, width: 150, height: 100 });
    await flush();

    expect(draft.getState()).toMatchObject({ screenshotFailed: true, screenshotUrl: null });
    await draft.submit({ text: "still send text" });
    expect(sent[0]?.screenshot).toBeUndefined();
  });

  it("names the marked element of a cropped report, but sends no region: it is measured on the whole shot", async () => {
    const plain = blob("plain");
    const cropped = blob("cropped");
    capture.captureViewport.mockResolvedValue(plain);
    capture.bakeMarks.mockResolvedValue(cropped);

    const target = document.createElement("button");
    target.id = "checkout-btn";
    target.getBoundingClientRect = () => new DOMRect(100, 50, 60, 40);
    document.body.appendChild(target);
    const originalFromPoint = document.elementFromPoint;
    const elementFromPoint = vi.fn(() => target);
    document.elementFromPoint = elementFromPoint;

    try {
      const draft = bb.draft();
      draft.captureScreenshot();
      await flush();

      const crop = { x: 40, y: 10, width: 200, height: 120 };
      const mark: Mark = { id: "m-crop", kind: "box", color: "#e11d48", x: 100, y: 50, width: 60, height: 40 };
      draft.markUp([mark], crop);
      await draft.submit({});

      expect(capture.bakeMarks).toHaveBeenCalledWith(plain, [mark], expect.objectContaining({ crop }));
      expect(sent[0]?.screenshot).toBe(cropped);
      // Sampled at the original uncropped mark center (130, 70), not shifted by crop (40, 10)
      expect(elementFromPoint).toHaveBeenCalledWith(130, 70);
      expect(sent[0]?.region).toBeUndefined();
      expect(sent[0]?.metadata.selector).toBe("button#checkout-btn");
    } finally {
      document.elementFromPoint = originalFromPoint;
      target.remove();
    }
  });

  it("preserves fail-closed blur handling when baking a cropped shot with blur fails", async () => {
    const plain = blob("plain-sensitive");
    capture.captureViewport.mockResolvedValue(plain);
    capture.bakeMarks.mockRejectedValue(new Error("tainted canvas"));
    const draft = bb.draft();

    draft.captureScreenshot();
    await flush();

    const blurMark: Mark = { id: "b1", kind: "blur", color: "#e11d48", x: 20, y: 20, width: 80, height: 30 };
    const crop = { x: 10, y: 10, width: 150, height: 100 };
    draft.markUp([blurMark], crop);
    await flush();

    expect(draft.getState()).toMatchObject({ screenshotFailed: true, screenshotUrl: null });
    await draft.submit({ text: "still send text" });
    expect(sent[0]?.screenshot).toBeUndefined();
  });
});

describe("Draft recordings", () => {
  it("attaches the session and voice, clears its marks, and takes a thumbnail", async () => {
    const events = blob("events");
    const voice = blob("voice");
    const thumb = blob("thumb");
    recorder.stop.mockResolvedValue({ session: events, audio: voice });
    capture.captureViewport.mockResolvedValue(thumb);
    const draft = bb.draft();

    const rec = draft.startRecording();
    rec.annotations.show(box);
    expect(document.querySelectorAll("[data-tellfix-highlight]")).toHaveLength(1);

    const baked = blob("baked");
    capture.bakeMarks.mockResolvedValue(baked);
    await rec.stop();

    expect(document.querySelectorAll("[data-tellfix-highlight]")).toHaveLength(0);
    // the marks in view are painted onto the last frame, not left to the DOM
    expect(capture.bakeMarks).toHaveBeenCalledWith(thumb, [box], {});
    expect(draft.getState()).toMatchObject({
      hasSession: true,
      hasVoice: true,
      voice,
      screenshotUrl: "blob:1",
    });
    await draft.submit({});
    expect(sent[0]?.session).toBe(events);
    expect(sent[0]?.audio).toBe(voice);
    expect(sent[0]?.screenshot).toBe(baked);
    // the marks in view are the report's region, as on a screenshot
    expect(sent[0]?.region).toMatchObject({ x: 10, y: 20, width: 100, height: 50 });
  });

  it("drops the recording's voice on clearVoice, keeping the session", async () => {
    const events = blob("events");
    recorder.stop.mockResolvedValue({ session: events, audio: blob("voice") });
    capture.captureViewport.mockResolvedValue(blob("thumb"));
    capture.bakeMarks.mockResolvedValue(blob("thumb"));
    const draft = bb.draft();
    await draft.startRecording().stop();

    draft.clearVoice();
    expect(draft.getState()).toMatchObject({ hasSession: true, hasVoice: false, voice: null });
    await draft.submit({ text: "typed instead" });
    expect(sent[0]?.session).toBe(events);
    expect(sent[0]?.audio).toBeUndefined();
  });

  it("sends a voice note recorded after clearVoice in the clip's place", async () => {
    recorder.stop.mockResolvedValue({ session: blob("events"), audio: blob("voice") });
    capture.captureViewport.mockResolvedValue(blob("thumb"));
    capture.bakeMarks.mockResolvedValue(blob("thumb"));
    const draft = bb.draft();
    await draft.startRecording().stop();

    draft.clearVoice();
    const note = blob("note");
    await draft.submit({ audio: note });
    expect(sent[0]?.audio).toBe(note);
  });

  it("forgets the recording's voice on cancel", async () => {
    recorder.stop.mockResolvedValue({ session: blob("events"), audio: blob("voice") });
    capture.captureViewport.mockResolvedValue(blob("thumb"));
    capture.bakeMarks.mockResolvedValue(blob("thumb"));
    const draft = bb.draft();
    await draft.startRecording().stop();

    draft.cancel();
    expect(draft.getState()).toMatchObject({ hasVoice: false, voice: null });
  });

  it("leaves the region out when nothing drawn is in view", async () => {
    recorder.stop.mockResolvedValue({ session: blob("events"), audio: null });
    capture.captureViewport.mockResolvedValue(blob("thumb"));
    const draft = bb.draft();

    const rec = draft.startRecording();
    rec.annotations.show({ ...box, y: window.innerHeight + 100 });
    await rec.stop();

    await draft.submit({});
    expect(sent[0]?.region).toBeUndefined();
  });

  it("clears its marks even when the recording is rejected", async () => {
    recorder.stop.mockResolvedValue({ session: new Blob([new Uint8Array(16 * 1024 * 1024)]), audio: null });
    const draft = bb.draft();
    const rec = draft.startRecording();
    rec.annotations.show(box);

    await expect(rec.stop()).rejects.toThrow("too large");
    expect(document.querySelectorAll("[data-tellfix-highlight]")).toHaveLength(0);
  });

  it("rejects a recording over the size cap", async () => {
    const huge = new Blob([new Uint8Array(16 * 1024 * 1024)]);
    recorder.stop.mockResolvedValue({ session: huge, audio: null });
    const draft = bb.draft();

    await expect(draft.startRecording().stop()).rejects.toThrow("too large");
    expect(draft.getState().hasSession).toBe(false);
  });

  it("stops once however often stop() is called", async () => {
    recorder.stop.mockResolvedValue({ session: blob("events"), audio: null });
    capture.captureViewport.mockResolvedValue(blob("thumb"));
    const draft = bb.draft();
    const rec = draft.startRecording();
    const first = rec.stop();
    expect(rec.stop()).toBe(first);
    await first;
    expect(recorder.stop).toHaveBeenCalledTimes(1);
  });

  it("refuses a second recording while the first runs, so nothing leaks", async () => {
    recorder.stop.mockResolvedValue({ session: blob("events"), audio: null });
    capture.captureViewport.mockResolvedValue(blob("thumb"));
    const draft = bb.draft();
    const rec = draft.startRecording();
    expect(() => draft.startRecording()).toThrow("already running");
    expect(recorder.start).toHaveBeenCalledTimes(1);

    await rec.stop();
    // stopped: the next one may start
    expect(() => draft.startRecording()).not.toThrow();
  });

  it("attaches no session when Stop beat the recorder to its first event", async () => {
    recorder.stop.mockResolvedValue({ session: blob("{v:1,events:[]}"), audio: null, events: 0 });
    capture.captureViewport.mockRejectedValue(new Error("no frame"));
    const draft = bb.draft();
    await draft.startRecording().stop();

    expect(draft.getState().hasSession).toBe(false);
    await expect(draft.submit({})).rejects.toThrow("Nothing to send");
    expect(send).not.toHaveBeenCalled();
  });

  it("tracks the thumbnail like any screenshot, so a submit waits for it", async () => {
    recorder.stop.mockResolvedValue({ session: blob("events"), audio: null });
    const thumb = deferred<Blob>();
    capture.captureViewport.mockReturnValue(thumb.promise);
    capture.bakeMarks.mockImplementation(async (shot) => shot);
    const draft = bb.draft();
    const stopped = draft.startRecording().stop();
    await flush();
    expect(draft.getState()).toMatchObject({ hasSession: true, screenshotPending: true });

    const submitted = draft.submit({});
    const frame = blob("frame");
    thumb.resolve(frame);
    await Promise.all([stopped, submitted]);
    expect(sent[0]?.screenshot).toBe(frame);
    expect(draft.getState().screenshotPending).toBe(false);
  });

  it("passes on a recorder that could not load, as soon as it fails", async () => {
    const failed = Promise.reject(new Error("Couldn't load widget-capture.js"));
    failed.catch(() => {});
    recorder.ready.current = failed;
    recorder.stop.mockRejectedValue(new Error("Couldn't load widget-capture.js"));
    const draft = bb.draft();
    await expect(draft.startRecording().ready).rejects.toThrow("widget-capture.js");
  });

  it("cancel stops an in-flight recording and removes its marks", async () => {
    recorder.stop.mockResolvedValue({ session: blob("events"), audio: null });
    const draft = bb.draft();
    const rec = draft.startRecording();
    rec.annotations.show(box);

    draft.cancel();

    expect(recorder.stop).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll("[data-tellfix-highlight]")).toHaveLength(0);
    // the late result from the stopped recorder does not revive the run
    await flush();
    expect(draft.getState().hasSession).toBe(false);
  });
});

describe("Draft submit", () => {
  it("refuses an empty report", async () => {
    const draft = bb.draft();
    await expect(draft.submit({ text: "   " })).rejects.toThrow("Nothing to send");
    expect(send).not.toHaveBeenCalled();
  });

  it("sends a voice note on its own", async () => {
    const draft = bb.draft();
    const note = blob("note");
    const result = await draft.submit({ audio: note });
    expect(result).toEqual({ id: "issue-1" });
    expect(sent[0]?.audio).toBe(note);
  });

  it("carries the instance's identity and console errors in the metadata", async () => {
    const other = createTellfix({ transport });
    bb.identify({ id: "u1", email: "a@b.c" });
    console.error("seen-by-both");
    other.destroy();
    console.error("seen-by-bb-only");

    await bb.draft().submit({ text: "x" });

    expect(sent[0]?.metadata.identity).toEqual({ id: "u1", email: "a@b.c" });
    expect(sent[0]?.metadata.consoleErrors).toEqual(["seen-by-both", "seen-by-bb-only"]);
  });

  it("keeps the errors of a log started before it, and stops that log when destroyed", async () => {
    bb.destroy();
    const early = captureErrors();
    console.error("before the engine");
    bb = createTellfix({ transport, consoleErrors: early });
    console.error("after it");

    await bb.draft().submit({ text: "x" });
    bb.destroy();

    expect(sent[0]?.metadata.consoleErrors).toEqual(["before the engine", "after it"]);
    expect(console.error).toBe(originalConsoleError);
  });

  it("carries the app's latest fields, and leaves an empty list out", async () => {
    bb.setFields([{ label: "Clinic", value: "Acme Vet" }]);
    bb.setFields([{ label: "Clinic", value: "Northside Vet" }]);
    await bb.draft().submit({ text: "x" });
    bb.setFields([]);
    await bb.draft().submit({ text: "y" });

    expect(sent[0]?.metadata.fields).toEqual([{ label: "Clinic", value: "Northside Vet" }]);
    expect(sent[1]?.metadata).not.toHaveProperty("fields");
  });

  it("sends a feature request with its importance, a screenshot only if taken, and no console errors", async () => {
    console.error("unrelated page error");
    await bb.draft().submit({ text: "Export to CSV", kind: "feature", importance: "important" });

    expect(sent[0]).toMatchObject({ kind: "feature", importance: "important", text: "Export to CSV" });
    expect(sent[0]?.screenshot).toBeUndefined();
    expect(sent[0]?.metadata.consoleErrors).toEqual([]);
  });

  it("refuses a feature request with no words, even with a screenshot", async () => {
    capture.captureViewport.mockResolvedValue(blob("shot"));
    const draft = bb.draft();
    draft.captureScreenshot();
    await expect(draft.submit({ text: " ", kind: "feature" })).rejects.toThrow("say or type what you'd like");
    expect(send).not.toHaveBeenCalled();
  });

  it("leaves kind and importance off a bug report", async () => {
    await bb.draft().submit({ text: "broken", importance: "critical" });
    expect(sent[0]).not.toHaveProperty("kind");
    expect(sent[0]).not.toHaveProperty("importance");
  });

  it("sends once when submit is called twice", async () => {
    const draft = bb.draft();
    const first = draft.submit({ text: "x" });
    await expect(draft.submit({ text: "x" })).rejects.toThrow("already being sent");
    await first;
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("will not send the same report again until it is cancelled", async () => {
    const draft = bb.draft();
    await draft.submit({ text: "x" });
    await expect(draft.submit({ text: "x" })).rejects.toThrow("already sent");
    expect(send).toHaveBeenCalledTimes(1);

    draft.cancel();
    await draft.submit({ text: "the next one" });
    expect(sent[1]?.text).toBe("the next one");
  });

  it("can be tried again after the transport fails", async () => {
    send.mockRejectedValueOnce(new Error("offline"));
    const draft = bb.draft();
    await expect(draft.submit({ text: "x" })).rejects.toThrow("offline");
    await draft.submit({ text: "x" });
    expect(sent).toHaveLength(1);
  });

  it("keeps a guest submission separate from an account identified while capture is pending", async () => {
    const shot = deferred<Blob>();
    capture.captureViewport.mockReturnValue(shot.promise);
    const draft = bb.draft();
    draft.captureScreenshot();
    const submitted = draft.submit({ text: "x", name: "Guest", email: "guest@example.com" });
    bb.identify({ id: "next-account" });
    shot.resolve(blob("late"));
    await submitted;
    expect(sent[0]?.metadata.identity).toEqual({ name: "Guest", email: "guest@example.com" });
  });

  it("sends nothing, and fires no onSubmitted, when cancelled while waiting on the screenshot", async () => {
    const onSubmitted = vi.fn();
    const withHook = createTellfix({ transport, onSubmitted });
    const shot = deferred<Blob>();
    capture.captureViewport.mockReturnValue(shot.promise);
    const draft = withHook.draft();
    draft.captureScreenshot();

    const submitted = draft.submit({ text: "x" });
    draft.cancel();
    shot.resolve(blob("late"));
    await expect(submitted).rejects.toThrow("cancelled");
    expect(send).not.toHaveBeenCalled();
    expect(onSubmitted).not.toHaveBeenCalled();
    withHook.destroy();
  });

  it("sends nothing when the instance is destroyed while beforeSend runs", async () => {
    const gate = deferred<void>();
    const slow = createTellfix({
      transport,
      beforeSend: async (report) => {
        await gate.promise;
        return report;
      },
    });
    const submitted = slow.draft().submit({ text: "x" });
    await flush();
    slow.destroy();
    gate.resolve();
    await expect(submitted).rejects.toThrow("cancelled");
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses to send while a recording is still running", async () => {
    recorder.stop.mockResolvedValue({ session: blob("events"), audio: null });
    capture.captureViewport.mockResolvedValue(blob("thumb"));
    const draft = bb.draft();
    const rec = draft.startRecording();
    await expect(draft.submit({ text: "x" })).rejects.toThrow("Stop the recording");

    // nor while it is still stopping
    const stopped = rec.stop();
    await expect(draft.submit({ text: "x" })).rejects.toThrow("Stop the recording");
    await stopped;
    await draft.submit({ text: "x" });
    expect(sent[0]?.session).toBeDefined();
  });

  it("stays sent when the host's onSubmitted throws", async () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const throwing = createTellfix({
      transport,
      onSubmitted: () => {
        throw new Error("analytics down");
      },
    });
    try {
      const draft = throwing.draft();
      await expect(draft.submit({ text: "x" })).resolves.toEqual({ id: "issue-1" });
      expect(quiet).toHaveBeenCalledWith("[tellfix] onSubmitted threw", expect.any(Error));
      // a retry would be a duplicate: the report already went out
      await expect(draft.submit({ text: "x" })).rejects.toThrow("already sent");
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      throwing.destroy();
      quiet.mockRestore();
    }
  });

  it("reports a successful submit to the instance", async () => {
    const onSubmitted = vi.fn();
    const withHook = createTellfix({ transport, onSubmitted });
    await withHook.draft().submit({ text: "x" });
    expect(onSubmitted).toHaveBeenCalledWith({ id: "issue-1" });
    withHook.destroy();
  });
});

describe("Draft trail", () => {
  let clock = 1_000;
  beforeEach(() => {
    clock = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    // stubbed before the trail starts, so the trail wraps the stubs
    bb.destroy();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 500 })),
    );
    vi.spyOn(console, "warn").mockImplementation(() => {});
    bb = createTellfix({ transport });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("carries the console and requests up to the moment the page was captured", async () => {
    capture.captureViewport.mockResolvedValue(blob("shot"));
    console.warn("before");
    await fetch("/api/pay");
    clock = 2_000;
    const draft = bb.draft();
    draft.captureScreenshot();
    clock = 3_000;
    // what happens while the user writes the report isn't the bug
    console.warn("while composing");
    await fetch("/fonts/inter.woff2");
    await draft.submit({ text: "pay fails" });

    const { console: logged, requests } = sent[0]!.metadata;
    expect(logged?.map((m) => m.text)).toEqual(["before"]);
    expect(requests).toMatchObject([{ method: "GET", url: `${location.origin}/api/pay`, status: 500, at: 1_000 }]);
  });

  it("keeps the bug's requests however many the page makes while the user writes", async () => {
    capture.captureViewport.mockResolvedValue(blob("shot"));
    await fetch("/api/pay");
    const draft = bb.draft();
    draft.captureScreenshot();
    clock = 2_000;
    // an app that polls every second, for a minute of typing
    for (let i = 0; i < 60; i++) await fetch("/api/status");
    await draft.submit({ text: "pay fails" });
    expect(sent[0]?.metadata.requests?.map((r) => new URL(r.url).pathname)).toEqual(["/api/pay"]);
  });

  it("names no clicked control the engine's privacy hides", async () => {
    const button = document.createElement("button");
    button.id = "patient";
    button.textContent = "Ana Lima";
    document.body.append(button);
    bb.destroy();
    for (const maskAllText of [false, true]) {
      bb = createTellfix({ transport, privacy: { maskAllText } });
      button.click();
      await bb.draft().submit({ text: "x" });
      bb.destroy();
    }
    button.remove();
    expect(sent.map((r) => r.metadata.actions)).toEqual([
      [{ at: 1_000, type: "click", target: "button#patient", label: "Ana Lima" }],
      [{ at: 1_000, type: "click", target: "button#patient" }],
    ]);
  });

  it("for a recording, carries what happened until Stop", async () => {
    recorder.stop.mockResolvedValue({ session: blob("session"), audio: null });
    capture.captureViewport.mockResolvedValue(blob("last frame"));
    const draft = bb.draft();
    const recording = draft.startRecording();
    clock = 2_000;
    console.warn("during the recording");
    const stopped = recording.stop();
    clock = 3_000;
    console.warn("after Stop");
    await stopped;
    await draft.submit({ text: "x" });
    expect(sent[0]?.metadata.console?.map((m) => m.text)).toEqual(["during the recording"]);
  });

  it("starts over after cancel, and leaves the trail out of a feature request", async () => {
    capture.captureViewport.mockResolvedValue(blob("shot"));
    const draft = bb.draft();
    draft.captureScreenshot();
    draft.cancel();
    clock = 2_000;
    console.warn("after the cancel");
    await draft.submit({ text: "x" });
    expect(sent[0]?.metadata.console?.map((m) => m.text)).toEqual(["after the cancel"]);

    await bb.draft().submit({ text: "Export to CSV", kind: "feature" });
    expect(sent[1]?.metadata).not.toHaveProperty("console");
    expect(sent[1]?.metadata).not.toHaveProperty("requests");
  });

  it("keeps no trail when turned off, and no console with consoleErrors off", async () => {
    bb.destroy();
    bb = createTellfix({ transport, trail: false });
    await bb.draft().submit({ text: "x" });
    expect(sent[0]?.metadata).not.toHaveProperty("requests");

    bb.destroy();
    const warn = console.warn;
    bb = createTellfix({ transport, consoleErrors: false });
    expect(console.warn).toBe(warn);
    await fetch("/api/cart");
    await bb.draft().submit({ text: "y" });
    expect(sent[1]?.metadata).not.toHaveProperty("console");
    expect(sent[1]?.metadata.requests).toHaveLength(1);
  });

  it("carries the slow interactions over by the moment the page was captured, never in a feature request", async () => {
    bb.destroy();
    const asked: (number | undefined)[] = [];
    const log = {
      snapshot: () => [],
      hold: (until?: number) => {
        asked.push(until);
        return () => [{ at: 500, type: "click" as const, ms: 400 }];
      },
      stop: vi.fn(),
    };
    bb = createTellfix({ transport, slowInteractions: log });
    capture.captureViewport.mockResolvedValue(blob("shot"));
    const draft = bb.draft();
    clock = 2_000;
    draft.captureScreenshot();
    clock = 3_000;
    await draft.submit({ text: "froze on save" });
    expect(asked).toEqual([2_000]);
    expect(sent[0]?.metadata.slowInteractions).toEqual([{ at: 500, type: "click", ms: 400 }]);

    await bb.draft().submit({ text: "Dark mode", kind: "feature" });
    expect(sent[1]?.metadata).not.toHaveProperty("slowInteractions");
    bb.destroy();
    expect(log.stop).toHaveBeenCalled();
  });

  it("keeps no slow interactions when turned off", async () => {
    bb.destroy();
    bb = createTellfix({ transport, slowInteractions: false });
    await bb.draft().submit({ text: "x" });
    expect(sent[0]?.metadata).not.toHaveProperty("slowInteractions");
  });

  it("asks for every console level when told", async () => {
    bb.destroy();
    vi.spyOn(console, "log").mockImplementation(() => {});
    bb = createTellfix({ transport, trail: { console: "all", network: false } });
    console.log("plain log");
    await bb.draft().submit({ text: "x" });
    expect(sent[0]?.metadata.console?.map((m) => m.level)).toEqual(["log"]);
    expect(sent[0]?.metadata).not.toHaveProperty("requests");
  });
});

describe("Draft privacy", () => {
  it("lets beforeSend scrub the report on its way to the transport", async () => {
    const scrubbing = createTellfix({
      transport,
      beforeSend: async (report) => ({
        ...report,
        metadata: {
          ...report.metadata,
          url: report.metadata.url.split("?")[0] ?? "",
          consoleErrors: [],
          identity: undefined,
        },
      }),
    });
    scrubbing.identify({ email: "patient@clinic.example" });
    console.error("MRN 12345 not found");
    await scrubbing.draft().submit({ text: "x" });
    scrubbing.destroy();

    expect(sent[0]?.text).toBe("x");
    expect(sent[0]?.metadata.consoleErrors).toEqual([]);
    expect(sent[0]?.metadata.identity).toBeUndefined();
    expect(sent[0]?.metadata.url).not.toContain("?");
  });

  it("sends nothing, and says so, when beforeSend drops the report", async () => {
    const onSubmitted = vi.fn();
    const dropping = createTellfix({ transport, beforeSend: () => null, onSubmitted });
    await expect(dropping.draft().submit({ text: "x" })).rejects.toThrow("not sent");
    dropping.destroy();
    expect(send).not.toHaveBeenCalled();
    expect(onSubmitted).not.toHaveBeenCalled();
  });

  it("hands the privacy options to every screenshot", async () => {
    const privacy = { maskAllText: true, maskScreenshots: true };
    const masked = createTellfix({ transport, privacy });
    capture.captureViewport.mockResolvedValue(blob("shot"));
    const exclude = document.createElement("div");
    masked.draft({ exclude }).captureScreenshot();
    masked.destroy();
    expect(capture.captureViewport).toHaveBeenCalledWith(expect.objectContaining({ exclude, privacy }));
  });
});

describe("Tellfix destroy", () => {
  it("restores console.error and cancels live drafts", async () => {
    const shot = deferred<Blob>();
    capture.captureViewport.mockReturnValue(shot.promise);
    const draft = bb.draft();
    draft.captureScreenshot();
    expect(console.error).not.toBe(originalConsoleError);

    bb.destroy();

    expect(console.error).toBe(originalConsoleError);
    shot.resolve(blob("late"));
    await flush();
    expect(draft.getState().screenshotUrl).toBeNull();
  });
});

describe("Tellfix after destroy", () => {
  it("hands out no more drafts, and ignores the rest", () => {
    const loader: CaptureLoader = {
      recorder: vi.fn(() => new Promise<never>(() => {})),
      rasteriser: vi.fn(() => new Promise<never>(() => {})),
    };
    const gone = createTellfix({ transport, loader });
    gone.destroy();
    expect(() => gone.draft()).toThrow("destroyed");
    gone.preloadCapture();
    expect(loader.recorder).not.toHaveBeenCalled();
    expect(() => {
      gone.identify({ id: "u1" });
      gone.setFields([]);
      gone.destroy();
    }).not.toThrow();
  });

  it("restores console.error once however often it is destroyed", () => {
    const other = createTellfix({ transport });
    other.destroy();
    other.destroy();
    // bb's own hook is still installed: the second destroy released nothing
    expect(console.error).not.toBe(originalConsoleError);
  });
});

describe("Tellfix identity", () => {
  it("forgets the user when identified with null", async () => {
    bb.identify({ id: "u1" });
    bb.identify(null);
    await bb.draft().submit({ text: "x" });
    expect(sent[0]?.metadata.identity).toBeUndefined();
  });
});

describe("Tellfix options", () => {
  const loader: CaptureLoader = {
    recorder: vi.fn(() => new Promise<never>(() => {})),
    rasteriser: vi.fn(() => new Promise<never>(() => {})),
  };
  beforeEach(() => {
    recorder.stop.mockResolvedValue({ session: blob("session"), audio: null });
  });

  it("leaves console.error alone with consoleErrors off, and sends none", async () => {
    bb.destroy();
    bb = createTellfix({ transport, consoleErrors: false });
    expect(console.error).toBe(originalConsoleError);
    console.error = () => {}; // keep the test output clean
    try {
      window.dispatchEvent(new ErrorEvent("error", { message: "boom" }));
    } finally {
      console.error = originalConsoleError;
    }
    await bb.draft().submit({ text: "x" });
    expect(sent[0]?.metadata.consoleErrors).toEqual([]);
  });

  it("hands the screenshot tuning and the loader to every capture and bake", async () => {
    const screenshot = { maxScale: 1, assetTimeoutMs: 2000, maxBytes: 1024 };
    const tuned = createTellfix({ transport, screenshot, loader });
    capture.captureViewport.mockResolvedValue(blob("plain"));
    capture.bakeMarks.mockResolvedValue(blob("baked"));
    const draft = tuned.draft();
    draft.captureScreenshot();
    draft.markUp([box]);
    await flush();
    tuned.destroy();
    expect(capture.captureViewport).toHaveBeenCalledWith({ ...screenshot, loader });
    expect(capture.bakeMarks).toHaveBeenCalledWith(expect.any(Blob), [box], { maxBytes: 1024 });
  });

  it("records without audio and with the host's rrweb options when asked", () => {
    const rrweb = { recordCanvas: true };
    const quiet = createTellfix({ transport, recording: { audio: false, rrweb }, loader });
    quiet.draft().startRecording({ maxMs: 5_000 });
    // one recording can still ask for the mic
    quiet.draft().startRecording({ audio: true });
    quiet.destroy();
    expect(recorder.start.mock.calls[0]?.[0]).toMatchObject({
      audio: false,
      rrweb,
      maxMs: 5_000,
      loader,
    });
    expect(recorder.start.mock.calls[1]?.[0]).toMatchObject({ audio: true, rrweb });
  });

  it("records with the mic by default", () => {
    bb.draft().startRecording();
    // left unset, so startSessionRecording's own default (on) applies
    expect(recorder.start.mock.calls[0]?.[0].audio).toBeUndefined();
  });

  it("preloads through the instance's loader", () => {
    const preloading = createTellfix({ transport, loader });
    preloading.preloadCapture();
    preloading.destroy();
    expect(loader.recorder).toHaveBeenCalled();
    expect(loader.rasteriser).toHaveBeenCalled();
  });
});

describe("Draft Sentry", () => {
  const ID = (c: string) => c.repeat(32);
  let lastEvent: string | undefined;
  const sdk = {
    lastEventId: () => lastEvent,
    getReplay: () => undefined,
    getClient: () => ({ getOptions: () => ({ dsn: "https://k@o1.ingest.sentry.io/2" }) }),
    captureFeedback: vi.fn(),
  };

  beforeEach(() => {
    lastEvent = ID("a");
    sdk.captureFeedback.mockReset();
  });
  afterEach(() => {
    Reflect.deleteProperty(window, "Sentry");
  });

  it("holds the last event as it was when the page was captured", async () => {
    capture.captureViewport.mockResolvedValue(blob("plain"));
    const tellfix = createTellfix({ transport, sentry: sdk });
    const draft = tellfix.draft();
    draft.captureScreenshot();
    // an error the composer itself caused is not the bug
    lastEvent = ID("b");
    await draft.submit({ text: "broken" });
    expect(sent[0]?.metadata.sentry).toEqual({
      eventId: ID("a"),
      orgId: "1",
      projectId: "2",
      host: "o1.ingest.sentry.io",
    });
    tellfix.destroy();
  });

  it("reads window.Sentry by default, and nothing once turned off", async () => {
    Reflect.set(window, "Sentry", sdk);
    await bb.draft().submit({ text: "one" });
    expect(sent[0]?.metadata.sentry?.eventId).toBe(ID("a"));
    bb.setSentry(false);
    await bb.draft().submit({ text: "two" });
    expect(sent[1]?.metadata.sentry).toBeUndefined();
  });

  it("takes ids passed by hand through setSentry", async () => {
    bb.setSentry({ eventId: ID("d"), replayId: ID("e") });
    await bb.draft().submit({ text: "hi" });
    expect(sent[0]?.metadata.sentry).toEqual({ eventId: ID("d"), replayId: ID("e") });
  });

  it("leaves Sentry off a feature request", async () => {
    bb.setSentry(sdk);
    await bb.draft().submit({ text: "dark mode", kind: "feature" });
    expect(sent[0]?.metadata.sentry).toBeUndefined();
  });

  it("files Sentry User Feedback only when asked to", async () => {
    bb.setSentry(sdk);
    await bb.draft().submit({ text: "hi" });
    expect(sdk.captureFeedback).not.toHaveBeenCalled();

    const tellfix = createTellfix({ transport, sentry: sdk, sentryFeedback: true });
    await tellfix.draft().submit({ text: "hi" });
    expect(sdk.captureFeedback).toHaveBeenCalledWith(
      expect.objectContaining({ message: "hi", associatedEventId: ID("a"), tags: { tellfix_report: "issue-1" } }),
    );
    tellfix.destroy();
  });
});

describe("Draft comments", () => {
  it("sends what the comment points at, framed on the shot, for an agent when asked", async () => {
    document.body.innerHTML = `<button id="buy">Buy now</button>`;
    const button = document.querySelector("button")!;
    button.getBoundingClientRect = () => ({ left: 10, top: 20, width: 80, height: 30 }) as DOMRect;
    capture.captureViewport.mockResolvedValue(blob("plain"));
    const baked = blob("baked");
    capture.bakeMarks.mockResolvedValue(baked);
    const draft = bb.draft();

    draft.captureScreenshot();
    expect(draft.pointAt(button)?.comment).toEqual({ element: 'button "Buy now"' });
    await draft.submit({ text: "Should say Buy", forAgent: true });

    // a box just outside the element, baked onto the shot
    expect(capture.bakeMarks.mock.calls[0]?.[1]).toEqual([
      expect.objectContaining({ kind: "box", x: 6, y: 16, width: 88, height: 38 }),
    ]);
    expect(sent[0]?.screenshot).toBe(baked);
    expect(sent[0]?.text).toBe("Should say Buy");
    expect(sent[0]?.region).toEqual({ x: 10, y: 20, width: 80, height: 30, selector: "button#buy" });
    expect(sent[0]?.metadata).toMatchObject({
      selector: "button#buy",
      comment: { element: 'button "Buy now"' },
      forAgent: true,
    });
  });

  it("leaves the comment and the agent flag off other reports, and off the next one", async () => {
    document.body.innerHTML = `<p>Total</p>`;
    capture.captureViewport.mockResolvedValue(blob("plain"));
    capture.bakeMarks.mockResolvedValue(blob("baked"));
    const draft = bb.draft();

    draft.captureScreenshot();
    draft.pointAt(document.querySelector("p")!);
    await draft.submit({ text: "first", forAgent: false });
    expect(sent[0]?.metadata.forAgent).toBeUndefined();
    expect(sent[0]?.metadata.comment).toBeDefined();

    draft.cancel();
    draft.captureScreenshot();
    await draft.submit({ text: "second" });
    expect(sent[1]?.metadata.comment).toBeUndefined();
    expect(sent[1]?.region).toBeUndefined();
  });
});

describe("Draft markup re-editing and recording controls", () => {
  it("keeps baseScreenshotUrl unmarked and restores base screenshot + clears region on markUp([])", async () => {
    const plain = blob("plain");
    const baked = blob("baked");
    capture.captureViewport.mockResolvedValue(plain);
    capture.bakeMarks.mockResolvedValue(baked);
    const draft = bb.draft();

    draft.captureScreenshot();
    await flush();
    expect(draft.getState().baseScreenshotUrl).toBe("blob:1");
    expect(draft.getState().screenshotUrl).toBe("blob:1");

    draft.markUp([box]);
    await flush();
    expect(draft.getState().screenshotUrl).not.toBeNull();
    expect(draft.getState().baseScreenshotUrl).not.toBeNull();
    expect(draft.getState().baseScreenshotUrl).not.toBe(draft.getState().screenshotUrl);

    // Clearing all marks restores the unmarked base screenshot and clears region.
    draft.markUp([]);
    await flush();
    expect(draft.getState().screenshotUrl).toBe(draft.getState().baseScreenshotUrl);

    await draft.submit({ text: "no marks left" });
    expect(sent[0]?.screenshot).toBe(plain);
    expect(sent[0]?.region).toBeUndefined();
  });

  it("forwards maxMs, pause, resume, and isPaused on Recording", async () => {
    recorder.pause.mockClear();
    recorder.resume.mockClear();
    recorder.stop.mockResolvedValue({ session: blob("s"), audio: null });
    const draft = bb.draft();

    const rec = draft.startRecording({ maxMs: 30_000 });
    expect(rec.maxMs).toBe(30_000);
    expect(rec.isPaused()).toBe(false);
    rec.pause();
    expect(rec.isPaused()).toBe(true);
    expect(recorder.pause).toHaveBeenCalledOnce();
    rec.resume();
    expect(rec.isPaused()).toBe(false);
    expect(recorder.resume).toHaveBeenCalledOnce();

    draft.cancel();
  });
});

describe("Rolling replay buffer & Draft.attachReplay", () => {
  it("does not invoke loader.recorder() when replayBuffer is disabled (default)", () => {
    const loader: CaptureLoader = {
      recorder: vi.fn(() => Promise.reject(new Error("should not load"))),
      rasteriser: vi.fn(() => Promise.reject(new Error("should not load"))),
    };
    const instance = createTellfix({ transport, loader });
    expect(loader.recorder).not.toHaveBeenCalled();
    expect(instance.hasReplay?.()).toBe(false);
    expect(instance.replayWindowMs?.()).toBeUndefined();
    instance.destroy();
  });

  it("starts a rolling rrweb buffer when replayBuffer is true, attaches replay + thumbnail, and stops on destroy", async () => {
    vi.stubGlobal("CompressionStream", undefined);
    const stopObserver = vi.fn();
    let emit: ((event: Record<string, unknown>, isCheckout?: boolean) => void) | undefined;
    const recordFn = vi.fn((opts: { emit?: typeof emit }) => {
      emit = opts.emit;
      return stopObserver;
    });
    const loader: CaptureLoader = {
      recorder: vi.fn(async () => ({
        record: recordFn as unknown as Awaited<ReturnType<CaptureLoader["recorder"]>>["record"],
      })),
      rasteriser: vi.fn(() => Promise.reject(new Error("unused"))),
    };
    capture.captureViewport.mockResolvedValue(blob("thumb"));

    const sentryEventId = "0123456789abcdef0123456789abcdef";
    const instance = createTellfix({
      transport,
      loader,
      replayBuffer: true,
      sentry: { eventId: sentryEventId },
    });
    try {
      await flush();
      expect(loader.recorder).toHaveBeenCalledOnce();
      expect(recordFn).toHaveBeenCalledWith(expect.objectContaining({ checkoutEveryNms: 60_000 }));
      expect(instance.hasReplay?.()).toBe(false);

      emit?.({ type: 4, timestamp: Date.now() - 2_000, data: { href: "https://app.test/?token=abc" } }, false);
      emit?.({ type: 2, timestamp: Date.now() - 1_500, data: { node: "snap1" } }, false);
      emit?.({ type: 3, timestamp: Date.now() - 500, data: { source: 1 } }, false);
      expect(instance.hasReplay?.()).toBe(true);

      const draft = instance.draft();
      await draft.attachReplay();
      expect(draft.getState().hasSession).toBe(true);
      expect(draft.getState().screenshotUrl).toBe("blob:1");

      await draft.submit({ text: "unexpected error" });
      expect(sent).toHaveLength(1);
      expect(sent[0]?.session).toBeInstanceOf(Blob);
      expect(sent[0]?.screenshot).toBeInstanceOf(Blob);
      expect(sent[0]?.metadata.sentry?.eventId).toBe(sentryEventId);
    } finally {
      instance.destroy();
      vi.unstubAllGlobals();
    }
    expect(stopObserver).toHaveBeenCalledOnce();
  });

  it("pauses rolling buffer during forward recording and resumes on stop or cancel", async () => {
    const stopObserver = vi.fn();
    let emit: ((event: Record<string, unknown>, isCheckout?: boolean) => void) | undefined;
    const takeFullSnapshot = vi.fn();
    const recordFn = Object.assign(
      vi.fn((opts: { emit?: typeof emit }) => {
        emit = opts.emit;
        return stopObserver;
      }),
      { takeFullSnapshot },
    );
    const loader: CaptureLoader = {
      recorder: vi.fn(async () => ({
        record: recordFn as unknown as Awaited<ReturnType<CaptureLoader["recorder"]>>["record"],
      })),
      rasteriser: vi.fn(() => Promise.reject(new Error("unused"))),
    };
    recorder.stop.mockResolvedValue({ session: blob("s"), audio: null });
    capture.captureViewport.mockResolvedValue(blob("thumb"));

    const instance = createTellfix({ transport, loader, replayBuffer: true });
    await flush();
    emit?.({ type: 2, timestamp: 100, data: { node: "base" } }, false);

    const draft = instance.draft();
    const rec = draft.startRecording();
    // Mutations emitted while forward recording is active are ignored by the rolling buffer.
    emit?.({ type: 3, timestamp: 200, data: { duringForward: true } }, false);
    await rec.stop();
    expect(takeFullSnapshot).toHaveBeenCalledWith(true);

    // Also resumes cleanly when cancelled mid-recording.
    takeFullSnapshot.mockClear();
    draft.startRecording();
    emit?.({ type: 3, timestamp: 300, data: { duringCancelled: true } }, false);
    draft.cancel();
    expect(takeFullSnapshot).toHaveBeenCalledWith(true);

    instance.destroy();
  });

  it("prunes to the newest full-snapshot generation when two generations exceed MAX_SESSION_BYTES", async () => {
    let emit: ((event: Record<string, unknown>, isCheckout?: boolean) => void) | undefined;
    const loader: CaptureLoader = {
      recorder: vi.fn(async () => ({
        record: ((opts: { emit?: typeof emit }) => {
          emit = opts.emit;
          return () => {};
        }) as unknown as Awaited<ReturnType<CaptureLoader["recorder"]>>["record"],
      })),
      rasteriser: vi.fn(() => Promise.reject(new Error("unused"))),
    };
    capture.captureViewport.mockResolvedValue(blob("thumb"));

    const sizedBlob = (json: string, fakeSize: number) => {
      const b = new Blob([json], { type: "application/gzip" });
      Object.defineProperty(b, "size", { value: fakeSize });
      return b;
    };

    const instance = createTellfix({ transport, loader, replayBuffer: true });
    try {
      await flush();

      emit?.({ type: 2, timestamp: 100, data: { gen: 1 } }, false);
      emit?.({ type: 2, timestamp: 200, data: { gen: 2 } }, true);

      // Combined 2 generations report 18 MiB (> 15 MiB), single newest generation reports 8 MiB (<= 15 MiB).
      recorder.gzipJson = async (json) => {
        const parsed = JSON.parse(json) as { events: { data: { gen: number } }[] };
        const fakeSize = parsed.events.length > 1 ? 18 * 1024 * 1024 : 8 * 1024 * 1024;
        return sizedBlob(json, fakeSize);
      };

      const draft = instance.draft();
      await draft.attachReplay();
      expect(draft.getState().hasSession).toBe(true);
      await draft.submit({ text: "pruned" });
      expect(sent[0]?.session).toBeInstanceOf(Blob);
      expect(sent[0]!.session!.size).toBe(8 * 1024 * 1024);

      // Single generation > 15 MiB rejects with a clear error.
      recorder.gzipJson = async (json) => sizedBlob(json, 16 * 1024 * 1024);
      const draft2 = instance.draft();
      await expect(draft2.attachReplay()).rejects.toThrow("Replay too large");
    } finally {
      recorder.gzipJson = null;
      instance.destroy();
    }
  });

  it("rejects attachReplay when buffer is disabled or empty", async () => {
    const draft = bb.draft();
    await expect(draft.attachReplay()).rejects.toThrow("Replay buffer is not enabled");

    const loader: CaptureLoader = {
      recorder: vi.fn(async () => ({
        record: (() => () => {}) as unknown as Awaited<ReturnType<CaptureLoader["recorder"]>>["record"],
      })),
      rasteriser: vi.fn(() => Promise.reject(new Error("unused"))),
    };
    const instance = createTellfix({ transport, loader, replayBuffer: true });
    await flush();
    await expect(instance.draft().attachReplay()).rejects.toThrow("No recent activity captured yet");
    instance.destroy();
  });
});
