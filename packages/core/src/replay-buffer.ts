import type { eventWithTime } from "rrweb";
import { defaultCaptureLoader, type CaptureLoader } from "./loader.ts";
import type { PrivacyOptions } from "./privacy.ts";
import { runInBackground } from "./recorder-turn.ts";
import { eventScrubber, FULL_SNAPSHOT_EVENT, META_EVENT } from "./scrub.ts";
import { privacyRecordOptions, type RrwebRecordOptions } from "./session.ts";

/** Default replay window (60 seconds). */
export const DEFAULT_REPLAY_WINDOW_MS = 60_000;

/** Longest replay window (120 seconds). */
export const MAX_REPLAY_WINDOW_MS = 120_000;

/** Snapshotting a page more often than this costs more than it is worth. */
const MIN_CHECKOUT_MS = 1_000;

/** Roughly how much JSON the buffer holds before it lets go of its oldest
 *  part, whatever the window. A busy page (hundreds of elements animated from
 *  script) makes about 1 MB a second. Under the 16 MB the MCP server reads. */
const MAX_BUFFER_CHARS = 12_000_000;

/** The opt-in replay buffer: how much of the page's recent past to keep. */
export interface ReplayBufferOptions {
  /** The most a report can carry, in milliseconds. Default 60 000, at most
   *  120 000. A very busy page keeps less, to bound memory. */
  windowMs?: number;
  /** How often the page is snapshotted, in milliseconds: a replay starts at a
   *  snapshot, so it covers at least `windowMs - checkoutMs` of what happened.
   *  Shorter covers more and costs more. Default a quarter of `windowMs`; at
   *  least 1000, at most half of `windowMs`. */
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

/** The page's recent past, kept in memory only until someone attaches it. */
export interface ReplayBuffer {
  /** The most `snapshot()` covers, in milliseconds. */
  windowMs: number;
  /** Settles once rrweb is loaded (or `stop()` beat it there), and rejects if
   *  it could not be. Never left unhandled: ignoring it is fine. */
  ready: Promise<void>;
  /** Whether the page has been recorded, so there is something to attach. */
  hasEvents(): boolean;
  /** Subscribe to changes in `hasEvents()`. */
  subscribe(listener: () => void): () => void;
  /** What happened in the last `windowMs`, oldest first. Each part starts with
   *  a full snapshot of the page, so it plays from any of them. After a quiet
   *  spell longer than the window it is one snapshot, of the page as it is. */
  snapshot(): eventWithTime[][];
  /** Forget what was kept, and go on from the page as it changes next. */
  clear(): void;
  /** Stop recording and forget everything. Safe to call more than once. */
  stop(): void;
}

/** From one full snapshot to the next. */
interface Generation {
  startedAt: number;
  events: eventWithTime[];
  /** Rough JSON size, and how much of it is the snapshot. */
  chars: number;
  snapshotChars: number;
}

const hasOwn = Object.prototype.hasOwnProperty;

/** Roughly how long `value` is as JSON, without building it. */
export function roughChars(value: unknown): number {
  if (typeof value === "string") return value.length + 3;
  if (typeof value !== "object" || value === null) return 6;
  let chars = 2;
  if (Array.isArray(value)) {
    for (let i = 0, len = value.length; i < len; i++) chars += 1 + roughChars(value[i]);
    return chars;
  }
  const record = value as Record<string, unknown>;
  for (const key in record) {
    if (hasOwn.call(record, key)) chars += key.length + 4 + roughChars(record[key]);
  }
  return chars;
}

const clamp = (value: number | undefined, fallback: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback));

/** Keep the last `windowMs` of the page in memory, as an rrweb log a report
 *  can carry. Masks what `startSessionRecording` masks, and never asks for the
 *  mic. Steps aside while a session recording runs; when several buffers are
 *  on a page, the first one records. */
export function startReplayBuffer({
  windowMs: askedWindow,
  checkoutMs: askedCheckout,
  privacy,
  rrweb,
  loader = defaultCaptureLoader,
}: StartReplayBufferOptions = {}): ReplayBuffer {
  const windowMs = clamp(askedWindow, DEFAULT_REPLAY_WINDOW_MS, 1, MAX_REPLAY_WINDOW_MS);
  const checkoutMs = clamp(askedCheckout, windowMs / 4, MIN_CHECKOUT_MS, windowMs / 2);
  const listeners = new Set<() => void>();
  /** Oldest first. Only the last one grows. */
  let generations: Generation[] = [];
  /** A snapshot's Meta event, until the snapshot itself arrives. */
  let meta: eventWithTime | null = null;
  let available = false;
  let stopped = false;
  /** Cleared: the next change starts over from a new snapshot. */
  let cleared = false;
  let stopRrweb: (() => void) | undefined;
  let leave: (() => void) | undefined;

  const setAvailable = (next: boolean) => {
    if (next === available) return;
    available = next;
    for (const listener of listeners) listener();
  };

  /** Drop what is older than the window, or too much to hold. The newest
   *  part always stays: it is where the next event goes. */
  const trim = (now: number) => {
    const newest = generations[generations.length - 1];
    if (!newest) return;
    let chars = generations.reduce((sum, g) => sum + g.chars, 0);
    generations = generations.filter((g) => {
      if (g === newest || (g.startedAt >= now - windowMs && chars <= MAX_BUFFER_CHARS)) return true;
      chars -= g.chars;
      return false;
    });
  };

  const run = async () => {
    const { record } = await loader.recorder();
    if (stopped) return;

    /** Start a new generation now. rrweb throws when it isn't recording. */
    const checkout = () => {
      try {
        record.takeFullSnapshot(true);
      } catch {
        /* nothing to snapshot yet: the recorder's own first one is coming */
      }
    };
    takeSnapshot = checkout;

    const scrub = eventScrubber(privacy, (id) => record.mirror?.getNode(id) ?? null);
    const emit = (event: eventWithTime) => {
      scrub(event);
      const type = event.type as number;
      if (type === META_EVENT) {
        meta = event;
        return;
      }
      const chars = roughChars(event);
      if (type === FULL_SNAPSHOT_EVENT) {
        const events = meta ? [meta, event] : [event];
        generations.push({ startedAt: events[0]?.timestamp ?? event.timestamp, events, chars, snapshotChars: chars });
        meta = null;
        cleared = false;
        trim(event.timestamp);
        setAvailable(true);
        return;
      }
      const current = generations[generations.length - 1];
      if (!current) {
        // Before the first snapshot there is no page for an event to change.
        if (cleared) checkout();
        return;
      }
      current.events.push(event);
      current.chars += chars;
      // Too much for one part: start another, so the older ones can go. Never
      // before the events outweigh the snapshot, or a big page would spend
      // its time being snapshotted.
      const grown = current.chars - current.snapshotChars;
      if (grown > Math.max(MAX_BUFFER_CHARS / 4, current.snapshotChars)) checkout();
    };

    leave = runInBackground({
      start() {
        if (stopRrweb) return;
        // a recorder that starts again numbers the page's nodes afresh
        meta = null;
        try {
          stopRrweb = record({
            recordCanvas: false,
            collectFonts: false,
            ...rrweb,
            // The buffer is nothing without the page.
            recordDOM: true,
            checkoutEveryNms: checkoutMs,
            emit,
            ...privacyRecordOptions(privacy),
          });
        } catch (err) {
          console.error("[tellfix] the replay buffer could not start", err);
        }
      },
      stop() {
        const stop = stopRrweb;
        stopRrweb = undefined;
        stop?.();
      },
    });
  };
  let takeSnapshot = () => {};

  const ready = run();
  ready.catch(() => {
    /* reported through `ready`: the page just has no buffer */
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
    snapshot() {
      const recent = () => {
        const from = Date.now() - windowMs;
        return generations.filter((g) => g.startedAt >= from);
      };
      let kept = recent();
      if (kept.length === 0 && stopRrweb) {
        takeSnapshot();
        kept = recent();
      }
      return kept.map((g) => g.events.slice());
    },
    clear() {
      generations = [];
      cleared = true;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      leave?.();
      generations = [];
      setAvailable(false);
      listeners.clear();
    },
  };
}
