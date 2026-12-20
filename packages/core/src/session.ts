import type { eventWithTime, recordOptions } from "rrweb";
import { startAudioRecording, type AudioRecorder } from "./audio.ts";
import { defaultCaptureLoader, type CaptureLoader } from "./loader.ts";
import { BLOCK_CLASS, IGNORE_CLASS, MASK_CLASS, recordMaskOptions, type PrivacyOptions } from "./privacy.ts";
import { redactUrl } from "./redact.ts";

export interface SessionCapture {
  session: Blob;
  audio: Blob | null;
  /** How many rrweb events the log holds. 0 when Stop beat rrweb's load, or
   *  the load failed: the log is empty and there is nothing to replay. */
  events: number;
}

/** rrweb `record()` options a host may add or override (`sampling`,
 *  `slimDOMOptions`, `recordCanvas`, `blockSelector`, ...). `emit` belongs to
 *  the engine, and input and text masking go through `privacy`, so those
 *  cannot be loosened from here. */
export type RrwebRecordOptions = Omit<
  recordOptions<eventWithTime>,
  | "emit"
  | "maskAllInputs"
  | "maskInputOptions"
  | "maskInputFn"
  | "maskTextFn"
  | "maskTextSelector"
  | "maskTextClass"
  | "blockClass"
  | "ignoreClass"
>;

/** How recordings are made, for every draft of an instance. */
export interface RecordingOptions {
  /** Ask for the mic and record narration with the session. Default true;
   *  false never shows the permission prompt. */
  audio?: boolean;
  /** Extra rrweb options, laid over the engine's defaults. */
  rrweb?: RrwebRecordOptions;
}

export interface SessionRecordingOptions extends RecordingOptions {
  /** Fires at the `maxMs` cap, so the caller can finish with `stop()`. */
  onAutoStop?: () => void;
  /** The longest a recording runs. Default 60 000 ms. */
  maxMs?: number;
  /** Mask more text than `.rr-mask`. */
  privacy?: PrivacyOptions;
  /** Where rrweb comes from. Default `defaultCaptureLoader`. */
  loader?: CaptureLoader;
}

/** A recording in progress. */
export interface SessionRecording {
  /** Maximum duration of this recording in milliseconds. */
  maxMs: number;
  /** Finish: the gzipped rrweb event log and the narration, if any. Safe to
   *  call more than once: every call gets the same result. */
  stop: () => Promise<SessionCapture>;
  /** Pause the recording: freezes the duration cap, drops rrweb events, and
   *  pauses the mic until `resume()`, which snapshots the page afresh. */
  pause: () => void;
  /** Resume a paused recording, shifting subsequent replay timestamps so the
   *  paused interval is omitted from playback. */
  resume: () => void;
  /** Whether the recording is currently paused. */
  isPaused: () => boolean;
  /** Settles once rrweb is recording (or Stop beat it there), and rejects if
   *  rrweb could not be loaded, so a UI can say so at once rather than at
   *  Stop. Never left unhandled: ignoring it is fine. */
  ready: Promise<void>;
  /** Whether the mic came up (the permission prompt can take a while). */
  micActive: () => boolean;
  /** Mute/unmute narration mid-recording. Implemented by disabling the audio
   *  track rather than stopping the recorder: the track keeps producing (now
   *  silent) frames, so the audio stays the same length as the replay and
   *  `audioOffsetMs` still lines the two up. Stopping and restarting would
   *  punch a hole in the timeline. */
  setMicMuted: (muted: boolean) => void;
}

/** rrweb's `EventType.FullSnapshot`. */
const FULL_SNAPSHOT_EVENT = 2;

/** rrweb's `EventType.Meta`. A type-only import keeps rrweb out of the loader
 *  chunk, so the number is written here. */
const META_EVENT = 4;

/** Default rolling replay window (60 seconds). */
export const DEFAULT_REPLAY_WINDOW_MS = 60_000;

/** Maximum rolling replay window (120 seconds). */
export const MAX_REPLAY_WINDOW_MS = 120_000;

/** Configuration for the opt-in rolling rrweb replay buffer. */
export interface ReplayBufferOptions {
  /** How much recent activity to keep, in milliseconds. Default 60 000 ms, max 120 000 ms. */
  windowMs?: number;
  /** Interval between rrweb full-snapshot checkouts, in milliseconds. Defaults to `windowMs`. */
  checkoutMs?: number;
}

export interface StartReplayBufferOptions extends ReplayBufferOptions {
  /** Mask more text than `.rr-mask`. */
  privacy?: PrivacyOptions;
  /** Extra rrweb options, laid over the engine's defaults. */
  rrweb?: RrwebRecordOptions;
  /** Where rrweb comes from. Default `defaultCaptureLoader`. */
  loader?: CaptureLoader;
}

/** A point-in-time snapshot of the rolling replay buffer, split by full-snapshot generation. */
export interface ReplayBufferSnapshot {
  /** Generations in chronological order; each begins with a full snapshot (optionally preceded by Meta). */
  generations: eventWithTime[][];
  /** Configured rolling window in milliseconds. */
  windowMs: number;
}

/** A continuously running rolling rrweb ring buffer retaining at most two full-snapshot generations. */
export interface ReplayBuffer {
  /** Configured rolling window in milliseconds. */
  windowMs: number;
  /** Settles once rrweb is recording (or `stop()` beat it there), and rejects if rrweb could not load. */
  ready: Promise<void>;
  /** Whether the buffer currently holds at least one full snapshot and can be attached to a report. */
  hasEvents(): boolean;
  /** Subscribe to changes in `hasEvents()`. */
  subscribe(listener: () => void): () => void;
  /** Snapshot buffered generations up to `until` (epoch ms, default now). */
  snapshot(until?: number): ReplayBufferSnapshot;
  /** Ignore mutations while a forward recording is active. Reference-counted. */
  pause(): void;
  /** Resume buffering after a forward recording finishes. */
  resume(): void;
  /** Stop the rrweb observer and release all buffered events. Safe to call more than once. */
  stop(): void;
}

/** The longest `stop()` waits for the voice track before sending the session
 *  without it. */
const MIC_STOP_TIMEOUT_MS = 5_000;

/** Scrub sensitive URL parameters from rrweb Meta events. */
function scrubEvent(event: eventWithTime): void {
  // A Meta event carries the page address; it gets the same scrub as the
  // report's own URL, or the replay would hand the secret over anyway.
  if ((event.type as number) === META_EVENT) {
    const data = event.data as { href?: unknown } | undefined;
    if (typeof data?.href === "string") data.href = redactUrl(data.href);
  }
}

/** Mandatory privacy options spread after any host rrweb options so input and
 *  text masking cannot be loosened. */
function privacyRecordOptions(privacy?: PrivacyOptions) {
  return {
    maskAllInputs: true,
    maskInputOptions: { password: true, email: true, tel: true },
    maskInputFn: undefined,
    maskTextFn: undefined,
    blockClass: BLOCK_CLASS,
    ignoreClass: IGNORE_CLASS,
    maskTextClass: MASK_CLASS,
    ...recordMaskOptions(privacy),
  };
}

/** Clamp a caller-supplied duration to `[1, MAX_REPLAY_WINDOW_MS]`, falling back to `fallback`. */
function clampWindowMs(value: number | undefined, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.min(MAX_REPLAY_WINDOW_MS, Math.max(1, Math.floor(value)));
}

function hasFullSnapshot(events: readonly eventWithTime[]): boolean {
  return events.some((event) => (event.type as number) === FULL_SNAPSHOT_EVENT);
}

/** Start a rolling rrweb ring buffer that keeps at most two full-snapshot
 *  generations in memory using `checkoutEveryNms`. Never requests microphone
 *  access. Applies the same privacy and URL redaction rules as
 *  `startSessionRecording`. */
export function startReplayBuffer({
  windowMs: rawWindowMs,
  checkoutMs: rawCheckoutMs,
  privacy,
  rrweb,
  loader = defaultCaptureLoader,
}: StartReplayBufferOptions = {}): ReplayBuffer {
  const windowMs = clampWindowMs(rawWindowMs, DEFAULT_REPLAY_WINDOW_MS);
  const checkoutMs = clampWindowMs(rawCheckoutMs, windowMs);
  const generations: eventWithTime[][] = [];
  const listeners = new Set<() => void>();
  let available = false;
  let stopped = false;
  let pauseCount = 0;
  let missed = false;
  let stopFn: (() => void) | undefined;
  let rrwebRecord: { takeFullSnapshot?: (isCheckout?: boolean) => void } | null = null;

  const notify = () => {
    const next = !stopped && generations.some(hasFullSnapshot);
    if (next === available) return;
    available = next;
    for (const listener of listeners) listener();
  };

  const recorder = loader.recorder().then(({ record }) => {
    if (stopped) return undefined;
    rrwebRecord = record;
    stopFn = record({
      recordCanvas: false,
      collectFonts: false,
      ...rrweb,
      checkoutEveryNms: checkoutMs,
      emit(event, isCheckout) {
        if (stopped) return;
        if (pauseCount > 0) {
          missed = true;
          return;
        }
        scrubEvent(event);
        const type = event.type as number;
        const current = generations[generations.length - 1];
        if (isCheckout && type === META_EVENT) {
          generations.push([event]);
        } else if (isCheckout && type === FULL_SNAPSHOT_EVENT) {
          if (current && current.length === 1 && (current[0]?.type as number) === META_EVENT) {
            current.push(event);
          } else {
            generations.push([event]);
          }
        } else if (!current) {
          generations.push([event]);
        } else {
          current.push(event);
        }
        // Keep at most two full-snapshot generations so memory stays bounded.
        while (generations.length > 2 && hasFullSnapshot(generations[generations.length - 1] ?? [])) {
          generations.shift();
        }
        notify();
      },
      ...privacyRecordOptions(privacy),
    });
    return stopFn;
  });

  const ready = recorder.then(() => {});
  ready.catch(() => {
    /* background load failure leaves the buffer unavailable without crashing the page */
  });

  return {
    windowMs,
    ready,
    hasEvents: () => available,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot(until = Date.now()): ReplayBufferSnapshot {
      if (stopped) return { generations: [], windowMs };
      const kept: eventWithTime[][] = [];
      for (const gen of generations) {
        const filtered = gen.filter((event) => typeof event.timestamp !== "number" || event.timestamp <= until);
        if (hasFullSnapshot(filtered)) kept.push(filtered);
      }
      return { generations: kept, windowMs };
    },
    pause() {
      if (stopped) return;
      pauseCount += 1;
    },
    resume() {
      if (stopped || pauseCount === 0) return;
      pauseCount -= 1;
      if (pauseCount === 0 && missed && rrwebRecord) {
        missed = false;
        try {
          rrwebRecord.takeFullSnapshot?.(true);
        } catch {
          /* rrweb not recording after all: nothing to bring up to date */
        }
      }
    },
    stop() {
      if (stopped) return;
      stopped = true;
      generations.length = 0;
      notify();
      listeners.clear();
      const stop = stopFn;
      stopFn = undefined;
      rrwebRecord = null;
      stop?.();
    },
  };
}

/** rrweb DOM recording works wherever MutationObserver exists (universal). */
export function canSessionRecord(): boolean {
  return typeof MutationObserver === "function";
}

/** Record the host app's DOM as an rrweb session - captures only this page.
 *  Private by default: input values and rich-text editor contents are masked
 *  before anything leaves the browser, and the page address loses its
 *  secrets (`redactUrl`); customers can add `.rr-block` / `.rr-mask` / `.rr-ignore`, or mask
 *  more text through `privacy`.
 *  Voice narration via the mic is best-effort: the user may deny the prompt
 *  (or dismiss it) and the DOM recording carries on without audio.
 *  `onAutoStop` fires at the max-duration cap so the caller finalizes via stop(). */
export function startSessionRecording({
  onAutoStop = () => {},
  maxMs = 60_000,
  privacy,
  audio: withAudio = true,
  rrweb,
  loader = defaultCaptureLoader,
}: SessionRecordingOptions = {}): SessionRecording {
  const events: unknown[] = [];
  let startedAt = 0;

  let settling = false;
  const fire = () => {
    if (settling) return;
    settling = true;
    onAutoStop();
  };
  let stopped = false;
  let paused = false;
  let pausedAt: number | null = null;
  let totalPausedMs = 0;
  let remainingMs = maxMs;
  let timerStartedAt = Date.now();
  // The duration cap runs from the call, the moment the UI starts its clock,
  // so the user never watches the clock pass the cap. Loading rrweb comes out
  // of the recording's budget.
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(fire, remainingMs);
  // rrweb loads on first use (loader.ts). The session's clock and the mic
  // start with the recorder, not before it: the replay's timeline begins at
  // rrweb's first event, and `audioOffsetMs` is measured against it. A Stop
  // that beats the load never starts the recorder at all.
  /** rrweb's `record`, once it is recording: a resume takes a fresh full
   *  snapshot through it. */
  let rrwebRecord: { takeFullSnapshot?: (isCheckout?: boolean) => void } | null = null;
  /** An event was dropped while paused: the log no longer describes the page
   *  as it is, so the resume has to snapshot it again. */
  let missed = false;
  const recorder = loader.recorder().then(({ record }) => {
    if (stopped) return undefined;
    // On the replay's timeline, which leaves paused time out: loaded during
    // a pause, the replay starts where the pause did.
    startedAt = (paused && pausedAt !== null ? pausedAt : Date.now()) - totalPausedMs;
    rrwebRecord = record;
    return record({
      recordCanvas: false,
      collectFonts: false,
      ...rrweb,
      emit(event) {
        if (paused) {
          missed = true;
          return;
        }
        if (totalPausedMs > 0 && typeof event.timestamp === "number") {
          event.timestamp -= totalPausedMs;
        }
        scrubEvent(event);
        events.push(event);
      },
      // privacy: never let typed values (passwords, emails, PII) leave as
      // plaintext. Spread after the host's options, so a key the type leaves
      // out cannot slip in from plain JS either.
      ...privacyRecordOptions(privacy),
    });
  });

  let mic: AudioRecorder | null = null;
  let micStartedAt: number | null = null;
  let muted = false;
  const applyMute = () => {
    mic?.stream.getAudioTracks().forEach((t) => (t.enabled = !muted));
  };
  const micReady = recorder
    .then((started) => (started && withAudio ? startAudioRecording() : null))
    .then((r) => {
      if (!r) return;
      // permission granted after Stop was already pressed - release the mic
      if (stopped) void r.stop();
      else {
        mic = r;
        // Adjust for any paused time so voice stays aligned with shifted rrweb timestamps.
        const effectiveNow = paused && pausedAt !== null ? pausedAt : Date.now();
        micStartedAt = effectiveNow - totalPausedMs;
        // the user may have muted or paused while the permission prompt was still up
        applyMute();
        if (paused) mic.pause?.();
      }
    })
    .catch(() => {
      /* denied or no mic - session recording continues without voice */
    });

  const pause = () => {
    if (paused || stopped || settling) return;
    paused = true;
    const now = Date.now();
    pausedAt = now;
    clearTimeout(timer);
    timer = undefined;
    remainingMs = Math.max(0, remainingMs - (now - timerStartedAt));
    mic?.pause?.();
  };

  const resume = () => {
    if (!paused || stopped || settling) return;
    paused = false;
    const now = Date.now();
    if (pausedAt !== null) {
      totalPausedMs += Math.max(0, now - pausedAt);
      pausedAt = null;
    }
    timerStartedAt = now;
    timer = setTimeout(fire, remainingMs);
    mic?.resume?.();
    // What changed on the page while paused never reached the log, and the
    // events after this would point at nodes the replay hasn't seen (or, if
    // paused before rrweb loaded, there is no first snapshot at all): start
    // again from the page as it is now.
    if (missed && rrwebRecord) {
      missed = false;
      try {
        rrwebRecord.takeFullSnapshot?.(true);
      } catch {
        /* rrweb not recording after all: nothing to bring up to date */
      }
    }
  };

  const ready = recorder.then(() => {});
  ready.catch(() => {
    /* reported through `ready` itself, and again by stop() */
  });

  const finish = async (): Promise<SessionCapture> => {
    clearTimeout(timer);
    timer = undefined;
    settling = true;
    stopped = true;
    paused = false;
    (await recorder)?.();
    // don't block the upload on a permission dialog the user never answered
    await Promise.race([micReady, new Promise((r) => setTimeout(r, 150))]);
    // Bounded too: a voice track that never hands over must not leave the UI
    // stuck finishing the recording. The session goes out without it.
    const rawAudio = mic
      ? await Promise.race([
          mic.stop().catch(() => null),
          new Promise<null>((r) => setTimeout(() => r(null), MIC_STOP_TIMEOUT_MS)),
        ])
      : null;
    const audio = rawAudio && rawAudio.size > 0 ? rawAudio : null;
    const offset = audio ? micOffsetMs(startedAt, micStartedAt) : null;
    const payload = offset === null ? { v: 1, events } : { v: 1, events, audioOffsetMs: offset };
    return { session: await gzipJson(JSON.stringify(payload)), audio, events: events.length };
  };
  // A second Stop (the cap firing as the user clicks) gets the first one's
  // result: the recorder and the mic only stop once, so a fresh attempt would
  // wait forever on a MediaRecorder that never fires `stop` again.
  let stopping: Promise<SessionCapture> | null = null;

  return {
    maxMs,
    ready,
    micActive: () => mic !== null,
    setMicMuted: (next: boolean) => {
      muted = next;
      applyMute();
    },
    pause,
    resume,
    isPaused: () => paused,
    stop: () => {
      stopping ??= finish();
      return stopping;
    },
  };
}

/** How far into the session the mic actually started (the permission prompt
 *  delays it) - stored in the log so the dashboard can sync voice to replay. */
export function micOffsetMs(sessionStartedAt: number, micStartedAt: number | null): number | null {
  if (micStartedAt === null) return null;
  return Math.max(0, micStartedAt - sessionStartedAt);
}

/** Gzip the event log so the upload stays small (rrweb JSON compresses ~10x). */
export async function gzipJson(json: string): Promise<Blob> {
  const raw = new Blob([json], { type: "application/json" });
  if (typeof CompressionStream === "undefined") return raw;
  const stream = raw.stream().pipeThrough(new CompressionStream("gzip"));
  const compressed = await new Response(stream).blob();
  return new Blob([compressed], { type: "application/gzip" });
}
