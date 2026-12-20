import { describe, expect, it, vi } from "vitest";
import type { CaptureLoader } from "./loader.ts";
import { EDITABLE } from "./privacy.ts";
import {
  DEFAULT_REPLAY_WINDOW_MS,
  MAX_REPLAY_WINDOW_MS,
  micOffsetMs,
  startReplayBuffer as startReplayWith,
  startSessionRecording as startWith,
  type SessionRecordingOptions,
  type StartReplayBufferOptions,
} from "./session.ts";

const stopRecorder = vi.fn();
const record = vi.fn(() => stopRecorder);
/** Hold the rrweb load open to race a Stop against it. */
let recorderGate: Promise<void> = Promise.resolve();
const loader: CaptureLoader = {
  recorder: () =>
    recorderGate.then(() => ({
      record: record as unknown as Awaited<ReturnType<CaptureLoader["recorder"]>>["record"],
    })),
  rasteriser: () => Promise.reject(new Error("not in these tests")),
};
/** Every recording here gets rrweb from the stub above. */
const startSessionRecording = (options: SessionRecordingOptions = {}) => startWith({ loader, ...options });
const startReplayBuffer = (options: StartReplayBufferOptions = {}) => startReplayWith({ loader, ...options });

const startAudio = vi.hoisted(() => vi.fn());
/** Set to make the mic's stop() never settle or return a 0-byte clip. */
const micStop = vi.hoisted(() => ({ hangs: false, empty: false }));
const micControls = vi.hoisted(() => ({
  pause: vi.fn(),
  resume: vi.fn(),
  stops: 0,
  gate: Promise.resolve() as Promise<void>,
}));

const track = () => ({ enabled: true, stop: vi.fn() });
const tracks = [track()];

vi.mock("./audio.ts", () => ({
  startAudioRecording: () => {
    startAudio();
    return micControls.gate.then(() => ({
      stream: { getAudioTracks: () => tracks, getTracks: () => tracks },
      pause: micControls.pause,
      resume: micControls.resume,
      stop: () =>
        ++micControls.stops && micStop.hangs
          ? new Promise<Blob>(() => {})
          : Promise.resolve(micStop.empty ? new Blob() : new Blob(["voice"], { type: "audio/webm" })),
    }));
  },
}));

// jsdom has no Blob.stream(), so send gzipJson down its documented
// no-CompressionStream path rather than reimplementing the browser here.
vi.stubGlobal("CompressionStream", undefined);

/** jsdom's Blob has no text(). */
const readText = (blob: Blob) =>
  new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
  });

/** Let the mic promise settle - it's started eagerly inside the constructor. */
const micUp = () => new Promise((r) => setTimeout(r, 0));

describe("micOffsetMs", () => {
  it("returns how long after session start the mic came up", () => {
    expect(micOffsetMs(1_000, 1_350)).toBe(350);
  });

  it("clamps clock skew to zero", () => {
    expect(micOffsetMs(1_000, 990)).toBe(0);
  });

  it("returns null when the mic never started", () => {
    expect(micOffsetMs(1_000, null)).toBeNull();
  });
});

describe("setMicMuted", () => {
  it("starts unmuted - narration is on by default", async () => {
    const rec = startSessionRecording();
    await micUp();
    expect(rec.micActive()).toBe(true);
    expect(tracks[0]?.enabled).toBe(true);
    await rec.stop();
  });

  it("disables the track rather than stopping it, so the audio stays in sync", async () => {
    const rec = startSessionRecording();
    await micUp();

    rec.setMicMuted(true);
    expect(tracks[0]?.enabled).toBe(false);
    // still recording - a stopped track could never resume mid-session
    expect(tracks[0]?.stop).not.toHaveBeenCalled();
    expect(rec.micActive()).toBe(true);

    rec.setMicMuted(false);
    expect(tracks[0]?.enabled).toBe(true);
    await rec.stop();
  });

  it("applies a mute chosen while the permission prompt was still up", async () => {
    const rec = startSessionRecording();
    rec.setMicMuted(true); // before the mic resolves
    await micUp();
    expect(tracks[0]?.enabled).toBe(false);
    await rec.stop();
  });
});

describe("loading rrweb", () => {
  it("starts the recorder once rrweb arrives and stops it on Stop", async () => {
    record.mockClear();
    stopRecorder.mockClear();
    const rec = startSessionRecording();
    await micUp();
    expect(record).toHaveBeenCalledOnce();
    await rec.stop();
    expect(stopRecorder).toHaveBeenCalledOnce();
  });

  it("never starts the recorder when Stop beats the load", async () => {
    record.mockClear();
    let release = () => {};
    recorderGate = new Promise((r) => (release = r));
    const rec = startSessionRecording();
    const stopped = rec.stop();
    release();
    await stopped;
    expect(record).not.toHaveBeenCalled();
    recorderGate = Promise.resolve();
  });

  it("starts the mic and the clock only once rrweb is recording", async () => {
    let release = () => {};
    recorderGate = new Promise((r) => (release = r));
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    const rec = startSessionRecording();
    await micUp();
    // the capture chunk is still loading - nothing is being recorded yet
    expect(rec.micActive()).toBe(false);

    now.mockReturnValue(5_000);
    release();
    await micUp();
    expect(rec.micActive()).toBe(true);

    const { session } = await rec.stop();
    const payload = JSON.parse(await readText(session)) as { audioOffsetMs?: number };
    // measured from rrweb's start, not from the click that began loading it
    expect(payload.audioOffsetMs).toBe(0);
    now.mockRestore();
    recorderGate = Promise.resolve();
  });

  it("starts the duration cap at start(), with the clock the user sees", async () => {
    vi.useFakeTimers();
    let release = () => {};
    recorderGate = new Promise((r) => (release = r));
    const onAutoStop = vi.fn();
    try {
      const rec = startSessionRecording({ onAutoStop, maxMs: 1_000 });
      await vi.advanceTimersByTimeAsync(900);
      // rrweb arriving late does not buy the recording more time
      release();
      await vi.advanceTimersByTimeAsync(99);
      expect(onAutoStop).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(onAutoStop).toHaveBeenCalledOnce();
      vi.useRealTimers();
      await rec.stop();
    } finally {
      vi.useRealTimers();
      recorderGate = Promise.resolve();
    }
  });

  it("is ready once rrweb records, and says so at once when it can't load", async () => {
    const rec = startSessionRecording();
    await expect(rec.ready).resolves.toBeUndefined();
    await rec.stop();

    const broken: CaptureLoader = {
      ...loader,
      recorder: () => Promise.reject(new Error("Couldn't load widget-capture.js")),
    };
    const failed = startWith({ loader: broken });
    await expect(failed.ready).rejects.toThrow("widget-capture.js");
    // and Stop still reports it rather than handing back an empty log
    await expect(failed.stop()).rejects.toThrow("widget-capture.js");
  });

  it("counts no events when Stop beats the load", async () => {
    let release = () => {};
    recorderGate = new Promise((r) => (release = r));
    const rec = startSessionRecording();
    const stopped = rec.stop();
    release();
    expect((await stopped).events).toBe(0);
    recorderGate = Promise.resolve();
  });

  it("counts the events rrweb emitted", async () => {
    record.mockImplementationOnce(((options: { emit: (e: unknown) => void }) => {
      options.emit({ type: 4 });
      options.emit({ type: 2 });
      return stopRecorder;
    }) as unknown as () => typeof stopRecorder);
    const rec = startSessionRecording();
    await micUp();
    expect((await rec.stop()).events).toBe(2);
  });
});

describe("stop", () => {
  it("sends the session without voice rather than wait forever on the mic", async () => {
    vi.useFakeTimers();
    micStop.hangs = true;
    try {
      const rec = startSessionRecording();
      await vi.advanceTimersByTimeAsync(0);
      expect(rec.micActive()).toBe(true);
      const stopped = rec.stop();
      await vi.advanceTimersByTimeAsync(5_000);
      const { audio } = await stopped;
      expect(audio).toBeNull();
    } finally {
      micStop.hangs = false;
      vi.useRealTimers();
    }
  });

  it("drops a 0-byte narration clip and omits audioOffsetMs", async () => {
    micStop.empty = true;
    try {
      const rec = startSessionRecording();
      await micUp();
      const { audio, session } = await rec.stop();
      expect(audio).toBeNull();
      expect(JSON.parse(await readText(session))).not.toHaveProperty("audioOffsetMs");
    } finally {
      micStop.empty = false;
    }
  });

  it("hands every caller the one result, stopping the recorder and the mic once", async () => {
    stopRecorder.mockClear();
    const rec = startSessionRecording();
    await micUp();
    const first = rec.stop();
    const second = rec.stop();
    expect(second).toBe(first);
    await first;
    expect(rec.stop()).toBe(first);
    expect(stopRecorder).toHaveBeenCalledOnce();
  });
});

/** What the n-th `record()` call was given (the mock is declared without parameters). */
const recordOptions = (n: number) => (record.mock.calls as unknown[][])[n]?.[0];

describe("privacy", () => {
  it("masks rich-text editors and .rr-mask, and no more text unless asked", async () => {
    record.mockClear();
    const rec = startSessionRecording();
    await micUp();
    await rec.stop();
    expect(recordOptions(0)).toMatchObject({ maskTextSelector: EDITABLE, maskTextClass: "rr-mask" });
  });

  it("takes secrets out of the page address in the replay's meta events", async () => {
    record.mockImplementationOnce(((options: { emit: (e: unknown) => void }) => {
      options.emit({ type: 4, data: { href: "https://a.test/reset?token=abc&step=2", width: 1, height: 1 } });
      options.emit({ type: 3, data: { href: "https://a.test/?token=left-alone" } });
      return stopRecorder;
    }) as unknown as () => typeof stopRecorder);
    const rec = startSessionRecording();
    await micUp();
    const { events } = JSON.parse(await readText((await rec.stop()).session));
    expect(events[0].data.href).toBe("https://a.test/reset?token=redacted&step=2");
    // only Meta events carry the page address; nothing else is rewritten
    expect(events[1].data.href).toBe("https://a.test/?token=left-alone");
  });

  it("passes the text masking through to rrweb", async () => {
    record.mockClear();
    for (const privacy of [{ maskTextSelector: ".phi" }, { maskAllText: true, maskTextSelector: ".phi" }]) {
      const rec = startSessionRecording({ privacy });
      await micUp();
      await rec.stop();
    }
    expect(recordOptions(0)).toMatchObject({ maskTextSelector: `${EDITABLE}, .phi`, maskAllInputs: true });
    expect(recordOptions(1)).toMatchObject({ maskTextSelector: "*" });
  });
});

describe("options", () => {
  it("records without the mic when audio is off", async () => {
    startAudio.mockClear();
    const rec = startSessionRecording({ audio: false });
    await micUp();
    expect(startAudio).not.toHaveBeenCalled();
    expect(rec.micActive()).toBe(false);
    const { audio, session } = await rec.stop();
    expect(audio).toBeNull();
    expect(JSON.parse(await readText(session))).not.toHaveProperty("audioOffsetMs");
  });

  it("asks for the mic by default", async () => {
    startAudio.mockClear();
    const rec = startSessionRecording();
    await micUp();
    expect(startAudio).toHaveBeenCalledOnce();
    await rec.stop();
  });

  it("lays the host's rrweb options over the defaults", async () => {
    record.mockClear();
    const sampling = { mousemove: false };
    const rec = startSessionRecording({ rrweb: { recordCanvas: true, sampling } });
    await micUp();
    await rec.stop();
    expect(recordOptions(0)).toMatchObject({ recordCanvas: true, sampling, collectFonts: false });
  });

  it("keeps input masking and the rr- classes whatever the host passes", async () => {
    record.mockClear();
    // what a plain-JS host could hand over despite the type
    const loosened = {
      maskAllInputs: false,
      maskInputFn: (text: string) => text,
      blockClass: "nothing",
      maskTextSelector: ".only-this",
    } as unknown as SessionRecordingOptions["rrweb"];
    const rec = startSessionRecording({ rrweb: loosened, privacy: { maskAllText: true } });
    await micUp();
    await rec.stop();
    expect(recordOptions(0)).toMatchObject({
      maskAllInputs: true,
      maskInputFn: undefined,
      blockClass: "rr-block",
      maskTextSelector: "*",
    });
    expect((recordOptions(0) as { emit?: unknown }).emit).toBeTypeOf("function");
  });

  it("keeps rich-text editors masked whatever the host passes", async () => {
    record.mockClear();
    const loosened = { maskTextSelector: "" } as unknown as SessionRecordingOptions["rrweb"];
    const rec = startSessionRecording({ rrweb: loosened });
    await micUp();
    await rec.stop();
    expect(recordOptions(0)).toMatchObject({ maskTextSelector: EDITABLE });
  });
});

describe("pause and resume", () => {
  it("exposes maxMs, freezes the countdown timer, drops paused events, shifts timestamps, and pauses the mic", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    micControls.pause.mockClear();
    micControls.resume.mockClear();
    let emit: ((e: { type: number; timestamp: number }) => void) | undefined;
    record.mockImplementationOnce(((options: { emit: (e: { type: number; timestamp: number }) => void }) => {
      emit = options.emit;
      return stopRecorder;
    }) as unknown as () => typeof stopRecorder);
    const onAutoStop = vi.fn();
    try {
      const rec = startSessionRecording({ onAutoStop, maxMs: 1_000 });
      expect(rec.maxMs).toBe(1_000);
      expect(rec.isPaused()).toBe(false);
      await vi.advanceTimersByTimeAsync(0);

      emit?.({ type: 4, timestamp: 10_000 });
      await vi.advanceTimersByTimeAsync(400);
      emit?.({ type: 3, timestamp: 10_400 });

      rec.pause();
      expect(rec.isPaused()).toBe(true);
      expect(micControls.pause).toHaveBeenCalledOnce();

      // Advance well past the original 1_000ms cap while paused: cap must stay frozen
      // and events emitted while paused must be dropped.
      await vi.advanceTimersByTimeAsync(2_000);
      emit?.({ type: 3, timestamp: 12_400 });
      expect(onAutoStop).not.toHaveBeenCalled();

      rec.resume();
      expect(rec.isPaused()).toBe(false);
      expect(micControls.resume).toHaveBeenCalledOnce();

      // Subsequent events have their timestamps shifted back by the 2_000ms pause.
      await vi.advanceTimersByTimeAsync(300);
      emit?.({ type: 3, timestamp: 12_700 });
      expect(onAutoStop).not.toHaveBeenCalled();

      // Remaining budget was 600ms; after 300ms + 300ms more, auto-stop fires.
      await vi.advanceTimersByTimeAsync(300);
      expect(onAutoStop).toHaveBeenCalledOnce();

      vi.useRealTimers();
      const { session, events: count } = await rec.stop();
      expect(count).toBe(3);
      const payload = JSON.parse(await readText(session)) as { events: { timestamp: number }[] };
      expect(payload.events.map((e) => e.timestamp)).toEqual([10_000, 10_400, 10_700]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("snapshots the page again on resume when it dropped events while paused, on the replay's timeline", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    let emit: ((e: { type: number; timestamp: number }) => void) | undefined;
    const takeFullSnapshot = vi.fn(() => {
      // rrweb emits a Meta and a FullSnapshot of the page as it is now
      emit?.({ type: 4, timestamp: Date.now() });
      emit?.({ type: 2, timestamp: Date.now() });
    });
    record.mockImplementationOnce(((options: { emit: (e: { type: number; timestamp: number }) => void }) => {
      emit = options.emit;
      return stopRecorder;
    }) as unknown as () => typeof stopRecorder);
    const withSnapshot = Object.assign(record, { takeFullSnapshot });
    try {
      const rec = startSessionRecording();
      await vi.advanceTimersByTimeAsync(0);
      emit?.({ type: 4, timestamp: 10_000 });
      emit?.({ type: 2, timestamp: 10_000 });

      // a pause and resume with nothing dropped needs no new snapshot
      rec.pause();
      await vi.advanceTimersByTimeAsync(100);
      rec.resume();
      expect(takeFullSnapshot).not.toHaveBeenCalled();

      rec.pause();
      await vi.advanceTimersByTimeAsync(1_000);
      // a modal opened while paused: a mutation the log never gets
      emit?.({ type: 3, timestamp: 11_100 });
      rec.resume();
      expect(takeFullSnapshot).toHaveBeenCalledExactlyOnceWith(true);

      vi.useRealTimers();
      const { session } = await rec.stop();
      const payload = JSON.parse(await readText(session)) as { events: { type: number; timestamp: number }[] };
      // the new snapshot sits 1.1 s of paused time earlier, right where the replay left off
      expect(payload.events).toEqual([
        { type: 4, timestamp: 10_000 },
        { type: 2, timestamp: 10_000 },
        { type: 4, timestamp: 10_000 },
        { type: 2, timestamp: 10_000 },
      ]);
    } finally {
      Reflect.deleteProperty(withSnapshot, "takeFullSnapshot");
      vi.useRealTimers();
    }
  });

  it("starts the replay's timeline where a pause began when rrweb loads during it", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    let open = () => {};
    recorderGate = new Promise((r) => (open = r));
    let emit: ((e: { type: number; timestamp: number }) => void) | undefined;
    const takeFullSnapshot = vi.fn(() => {
      emit?.({ type: 4, timestamp: Date.now() });
      emit?.({ type: 2, timestamp: Date.now() });
    });
    record.mockImplementationOnce(((options: { emit: (e: { type: number; timestamp: number }) => void }) => {
      emit = options.emit;
      // rrweb's own first snapshot, made while paused: dropped
      options.emit({ type: 4, timestamp: Date.now() });
      options.emit({ type: 2, timestamp: Date.now() });
      return stopRecorder;
    }) as unknown as () => typeof stopRecorder);
    const withSnapshot = Object.assign(record, { takeFullSnapshot });
    try {
      const rec = startSessionRecording();
      await vi.advanceTimersByTimeAsync(500);
      rec.pause();
      await vi.advanceTimersByTimeAsync(1_500);
      open();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(3_000);
      rec.resume();
      // without this the log would have no full snapshot, and nothing to replay
      expect(takeFullSnapshot).toHaveBeenCalledOnce();

      vi.useRealTimers();
      const { session } = await rec.stop();
      const payload = JSON.parse(await readText(session)) as {
        events: { type: number; timestamp: number }[];
        audioOffsetMs?: number;
      };
      // paused at 1.5 s for 4.5 s: the replay starts at 1.5 s, and so did the mic
      expect(payload.events.map((e) => e.timestamp)).toEqual([1_500, 1_500]);
      expect(payload.audioOffsetMs).toBe(0);
    } finally {
      recorderGate = Promise.resolve();
      Reflect.deleteProperty(withSnapshot, "takeFullSnapshot");
      vi.useRealTimers();
    }
  });

  it("lets the mic go when a paused recording is stopped", async () => {
    micControls.stops = 0;
    const rec = startSessionRecording();
    await micUp();
    rec.pause();
    await rec.stop();
    expect(micControls.stops).toBe(1);
  });

  it("pauses the mic immediately when paused before mic permission resolves", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    micControls.pause.mockClear();
    let releaseMic = () => {};
    micControls.gate = new Promise((r) => (releaseMic = r));
    try {
      const rec = startSessionRecording({ maxMs: 5_000 });
      await vi.advanceTimersByTimeAsync(200);
      rec.pause();
      await vi.advanceTimersByTimeAsync(300);
      releaseMic();
      await vi.advanceTimersByTimeAsync(0);
      expect(micControls.pause).toHaveBeenCalledOnce();
      vi.useRealTimers();
      const { session } = await rec.stop();
      const payload = JSON.parse(await readText(session)) as { audioOffsetMs?: number };
      expect(payload.audioOffsetMs).toBe(200);
    } finally {
      micControls.gate = Promise.resolve();
      vi.useRealTimers();
    }
  });
});

describe("startReplayBuffer", () => {
  it("configures checkoutEveryNms, clamps windowMs to 120s max, and never requests the mic", async () => {
    record.mockClear();
    startAudio.mockClear();
    const buf = startReplayBuffer({ windowMs: 300_000, checkoutMs: 30_000 });
    await buf.ready;
    expect(buf.windowMs).toBe(MAX_REPLAY_WINDOW_MS);
    expect(startAudio).not.toHaveBeenCalled();
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        checkoutEveryNms: 30_000,
        maskAllInputs: true,
        blockClass: "rr-block",
        ignoreClass: "rr-ignore",
        maskTextClass: "rr-mask",
        maskTextSelector: EDITABLE,
      }),
    );
    buf.stop();

    record.mockClear();
    const def = startReplayBuffer();
    await def.ready;
    expect(def.windowMs).toBe(DEFAULT_REPLAY_WINDOW_MS);
    expect(record).toHaveBeenCalledWith(expect.objectContaining({ checkoutEveryNms: DEFAULT_REPLAY_WINDOW_MS }));
    def.stop();
  });

  it("retains at most two full-snapshot generations and scrubs Meta URLs", async () => {
    let emit: ((event: Record<string, unknown>, isCheckout?: boolean) => void) | undefined;
    const customLoader: CaptureLoader = {
      recorder: async () => ({
        record: ((opts: { emit?: typeof emit }) => {
          emit = opts.emit;
          return stopRecorder;
        }) as unknown as Awaited<ReturnType<CaptureLoader["recorder"]>>["record"],
      }),
      rasteriser: () => Promise.reject(new Error("unused")),
    };
    const buf = startReplayWith({ loader: customLoader, privacy: { maskAllText: true } });
    const changes: boolean[] = [];
    buf.subscribe(() => changes.push(buf.hasEvents()));
    await buf.ready;

    // Only Meta so far: not attachable until a FullSnapshot arrives.
    emit?.({ type: 4, timestamp: 100, data: { href: "https://app.test/?token=secret1" } }, false);
    expect(buf.hasEvents()).toBe(false);

    // Generation 1
    emit?.({ type: 2, timestamp: 101, data: { gen: 1 } }, false);
    emit?.({ type: 3, timestamp: 102, data: { inc: 1 } }, false);
    expect(buf.hasEvents()).toBe(true);
    expect(changes).toEqual([true]);

    // Generation 2 (checkout Meta + FullSnapshot pair)
    emit?.({ type: 4, timestamp: 200, data: { href: "https://app.test/?token=secret2" } }, true);
    emit?.({ type: 2, timestamp: 201, data: { gen: 2 } }, true);
    emit?.({ type: 3, timestamp: 202, data: { inc: 2 } }, false);

    // Generation 3 (drops Generation 1)
    emit?.({ type: 4, timestamp: 300, data: { href: "https://app.test/?token=secret3" } }, true);
    emit?.({ type: 2, timestamp: 301, data: { gen: 3 } }, true);
    emit?.({ type: 3, timestamp: 302, data: { inc: 3 } }, false);

    const snap = buf.snapshot(301);
    expect(snap.generations).toHaveLength(2);
    expect(snap.generations[0]).toEqual([
      { type: 4, timestamp: 200, data: { href: "https://app.test/?token=redacted" } },
      { type: 2, timestamp: 201, data: { gen: 2 } },
      { type: 3, timestamp: 202, data: { inc: 2 } },
    ]);
    // Event at timestamp 302 excluded by until=301
    expect(snap.generations[1]).toEqual([
      { type: 4, timestamp: 300, data: { href: "https://app.test/?token=redacted" } },
      { type: 2, timestamp: 301, data: { gen: 3 } },
    ]);

    stopRecorder.mockClear();
    buf.stop();
    expect(stopRecorder).toHaveBeenCalledOnce();
    expect(buf.hasEvents()).toBe(false);
    expect(buf.snapshot().generations).toEqual([]);
  });

  it("ignores mutations while paused and takes a fresh full snapshot on resume", async () => {
    let emit: ((event: Record<string, unknown>, isCheckout?: boolean) => void) | undefined;
    const takeFullSnapshot = vi.fn();
    const recordStub = Object.assign(
      (opts: { emit?: typeof emit }) => {
        emit = opts.emit;
        return stopRecorder;
      },
      { takeFullSnapshot },
    );
    const customLoader: CaptureLoader = {
      recorder: async () => ({
        record: recordStub as unknown as Awaited<ReturnType<CaptureLoader["recorder"]>>["record"],
      }),
      rasteriser: () => Promise.reject(new Error("unused")),
    };
    const buf = startReplayWith({ loader: customLoader });
    await buf.ready;

    emit?.({ type: 2, timestamp: 100, data: { gen: 1 } }, false);
    buf.pause();
    emit?.({ type: 3, timestamp: 150, data: { dropped: true } }, false);
    expect(buf.snapshot(200).generations.flat()).toHaveLength(1);

    buf.resume();
    expect(takeFullSnapshot).toHaveBeenCalledWith(true);
    buf.stop();
  });

  it("never starts rrweb if stop() beats loader.recorder()", async () => {
    record.mockClear();
    let release = () => {};
    recorderGate = new Promise((r) => (release = r));
    const buf = startReplayBuffer();
    buf.stop();
    release();
    await buf.ready;
    expect(record).not.toHaveBeenCalled();
    recorderGate = Promise.resolve();
  });
});
