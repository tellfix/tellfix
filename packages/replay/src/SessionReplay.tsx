import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent,
  type Ref,
} from "react";
import { Maximize2, Minimize2, Pause, Play, Volume2, VolumeX } from "lucide-react";
import type { Replayer } from "@rrweb/replay";

import { formatClock } from "./format.ts";
import { parseSessionPayload } from "./session.ts";

type ReplayerEvents = ConstructorParameters<typeof Replayer>[0];

export type ReplaySpeed = 1 | 1.5 | 2;

const SPEEDS: readonly ReplaySpeed[] = [1, 1.5, 2];
/** Arrow keys on the player jump 5 s; on the focused scrubber they nudge 1 s. */
const SEEK_STEP_MS = 5000;
const SCRUB_STEP_MS = 1000;
/** The frame's height bounds; between them it keeps the recorded aspect ratio
 *  (set in styles.css as min/max-height, mirrored here for the scale). */
const MIN_FRAME_H = 240;
const MAX_FRAME_H = 560;
/** Minimum pointer target width/spacing for timeline marker buttons (WCAG 2.2 SC 2.5.8). */
const MARKER_TARGET_PX = 24;
/** Minimum touch target width/spacing for timeline marker buttons on coarse pointers. */
const COARSE_MARKER_TARGET_PX = 44;
/** How far a coarse-pointer marker may reach past the rail's ends: the bar's gap
 *  there (styles.css), so the first one never covers the edge of Play. */
const COARSE_MARKER_OVERHANG_PX = 8;
/** What Tab stops on inside the player. */
const TAB_STOPS = "button:not([disabled]), input:not([disabled])";
/** Fallback scrubber width when layout has not measured yet (e.g. jsdom). */
const DEFAULT_SCRUBBER_WIDTH = 400;

function getCoarsePointerQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return window.matchMedia("(pointer: coarse)");
}

function subscribeCoarsePointer(onChange: () => void): () => void {
  const mq = getCoarsePointerQuery();
  if (!mq) return () => {};
  mq.addEventListener?.("change", onChange);
  return () => mq.removeEventListener?.("change", onChange);
}

function getCoarsePointerSnapshot(): boolean {
  return getCoarsePointerQuery()?.matches ?? false;
}

const getCoarsePointerServerSnapshot = () => false;

/** A speed from outside the list (plain JS, a stale value) plays at 1x. */
const toSpeed = (value: number | undefined): ReplaySpeed => SPEEDS.find((s) => s === value) ?? 1;

// The mic starts `offsetMs` into the session (permission-prompt lag), so the
// voice track's zero sits at replay time `offsetMs`. Called every frame while
// playing: starts/stops the audio at its window edges and corrects drift.
function syncVoice(a: HTMLAudioElement | null, replayMs: number, offsetMs: number, speed: ReplaySpeed): void {
  if (!a) return;
  if (a.playbackRate !== speed) a.playbackRate = speed;
  const at = (replayMs - offsetMs) / 1000;
  const dur = Number.isFinite(a.duration) ? a.duration : Infinity;
  if (at >= 0 && at < dur) {
    if (a.paused) {
      a.currentTime = at;
      void a.play().catch(() => {
        /* autoplay blocked - replay continues silently */
      });
    } else if (Math.abs(a.currentTime - at) > 0.4) {
      a.currentTime = at;
    }
  } else if (!a.paused) {
    a.pause();
  }
}

/** Whether the log is gzipped, by how it starts: a shared report's URL doesn't
 *  end in `.gz`, and a server may have unzipped one that does. */
function isGzip(buf: ArrayBuffer): boolean {
  const head = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  return head[0] === 0x1f && head[1] === 0x8b;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "SELECT") return true;
  return target instanceof HTMLInputElement && target.type !== "range";
}

interface MarkerTick {
  at: number;
  pct: number;
  tone: "error" | "default";
  label: string | undefined;
}

interface MarkerTarget {
  /** Where the button starts and how wide it is, in px along the rail. */
  left: number;
  width: number;
  ticks: MarkerTick[];
}

/** Names listed for a target before "+N more". */
const MARKER_NAMES = 5;

/** Every marker's tick, in time order. */
function markerTicks(markers: readonly SessionReplayMarker[] | undefined, total: number): MarkerTick[] {
  if (!markers || total <= 0) return [];
  return markers
    .map((marker) => {
      const at = Math.max(0, Math.min(marker.at, total));
      return { at, pct: (at / total) * 100, tone: marker.tone ?? "error", label: marker.label };
    })
    .sort((a, b) => a.at - b.at);
}

/**
 * The buttons over the ticks. The rail is cut into cells of at least `targetPx`
 * (24px on fine pointers, 44px on coarse pointers), and the ticks in one cell
 * share a button. A button reaches into an empty cell beside it, so a lone tick
 * near an edge can be hit from both sides; two never meet there, as each takes
 * at most half.
 */
function markerTargets(ticks: readonly MarkerTick[], railWidthPx: number, coarse: boolean): MarkerTarget[] {
  const targetPx = coarse ? COARSE_MARKER_TARGET_PX : MARKER_TARGET_PX;
  const width = railWidthPx > 0 ? railWidthPx : DEFAULT_SCRUBBER_WIDTH;
  const count = Math.max(1, Math.floor(width / targetPx));
  const cell = width / count;
  const cells = new Map<number, MarkerTick[]>();
  for (const tick of ticks) {
    const i = Math.min(count - 1, Math.floor((tick.pct / 100) * count));
    const inCell = cells.get(i);
    if (inCell) inCell.push(tick);
    else cells.set(i, [tick]);
  }
  return [...cells].map(([i, inCell]) => {
    const px = (tick: MarkerTick | undefined) => ((tick?.pct ?? 0) / 100) * width;
    const reach = targetPx / 2;
    const overhang = coarse ? COARSE_MARKER_OVERHANG_PX : reach;
    const left = cells.has(i - 1) ? i * cell : Math.min(i * cell, Math.max(px(inCell[0]) - reach, -overhang));
    const right = cells.has(i + 1)
      ? (i + 1) * cell
      : Math.max((i + 1) * cell, Math.min(px(inCell.at(-1)) + reach, width + overhang));
    return { left, width: right - left, ticks: inCell };
  });
}

/** What a target's button is called: every marker it reaches, in time order. */
function targetNames(ticks: readonly MarkerTick[]): string[] {
  const names = ticks.slice(0, MARKER_NAMES).map((t) => t.label ?? `Jump to ${formatClock(t.at)}`);
  return ticks.length > MARKER_NAMES ? [...names, `+${ticks.length - MARKER_NAMES} more`] : names;
}

export interface SessionReplayMeta {
  /** Recording start epoch in milliseconds (from the first rrweb event). */
  startTime: number;
  /** Total recording duration in milliseconds. */
  totalTime: number;
}

export interface SessionReplayMarker {
  /** Offset in ms from recording start. */
  at: number;
  /** Optional tooltip and accessible label. */
  label?: string;
  /** Visual tone; defaults to "error" (red failure tick). */
  tone?: "error" | "default";
}

export interface SessionReplayHandle {
  /** Jump playback to `ms` from the start of the recording. */
  seek(ms: number): void;
}

export interface SessionReplayProps {
  /** The rrweb log the widget uploaded as the `session` part. */
  url: string;
  /** The voice track, if the recording had one. */
  audioUrl?: string;
  /** The recorded viewport, from the report's metadata. */
  vw: number;
  vh: number;
  /** Passed to `fetch` for the log. Use "include" when the file sits behind
   *  a session cookie. */
  credentials?: RequestCredentials;
  className?: string;
  /** Imperative handle for seeking from an external timeline. */
  ref?: Ref<SessionReplayHandle>;
  /** Called once the recording metadata (start epoch and total duration) is ready. */
  onMeta?: (meta: SessionReplayMeta) => void;
  /** Called as the playback clock advances or seeks. */
  onTimeChange?: (ms: number) => void;
  /** Clickable ticks drawn above the scrubber (e.g. failed requests, console errors).
   *  An empty list keeps their row, for ticks still to come; leave it out for none. */
  markers?: readonly SessionReplayMarker[];
  /** Playback speed to start at: 1, 1.5 or 2 (default 1). Read once, on
   *  mount; after that the viewer's choice holds, across recordings too. */
  defaultSpeed?: ReplaySpeed;
}

// rrweb-player's shipped dist is broken (its Player never constructs a Replayer),
// so we drive @rrweb/replay directly with our own play/seek controls.
export function SessionReplay({
  url,
  audioUrl,
  vw,
  vh,
  credentials = "same-origin",
  className,
  ref,
  onMeta,
  onTimeChange,
  markers,
  defaultSpeed = 1,
}: SessionReplayProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const scrubberRef = useRef<HTMLDivElement>(null);
  const fullscreenBtnRef = useRef<HTMLButtonElement>(null);
  const replayerRef = useRef<Replayer | null>(null);
  const syncLayoutRef = useRef<(() => void) | null>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const audioOffsetRef = useRef(0);
  const onMetaRef = useRef(onMeta);
  const onTimeChangeRef = useRef(onTimeChange);
  useEffect(() => {
    onMetaRef.current = onMeta;
  }, [onMeta]);
  useEffect(() => {
    onTimeChangeRef.current = onTimeChange;
  }, [onTimeChange]);
  // One load per recording. What a load found (it failed, or the replayer is
  // up) is kept with the recording it belongs to, so handing over another
  // `url` starts clean instead of staying stuck on the last one's error.
  const [attempt, setAttempt] = useState(0);
  const load = `${url}\n${audioUrl ?? ""}\n${vw}x${vh}\n${credentials}\n${attempt}`;
  // `retry` is false when loading again can't help: the recording itself is
  // the problem, not the fetch.
  const [failure, setFailure] = useState<{ load: string; message: string; retry: boolean } | null>(null);
  const [readyFor, setReadyFor] = useState<string | null>(null);
  const [speed, setSpeed] = useState<ReplaySpeed>(() => toSpeed(defaultSpeed));
  const speedRef = useRef<ReplaySpeed>(speed);
  const [skipInactive, setSkipInactive] = useState(!audioUrl);
  // A new recording forgets the last one's outcome, including a failure of
  // this same url from an earlier visit: it is about to be loaded again.
  const [shown, setShown] = useState(load);
  if (shown !== load) {
    setShown(load);
    setFailure(null);
    setReadyFor(null);
    setSkipInactive(!audioUrl);
  }
  const error = failure?.load === load ? failure.message : null;
  const retryable = failure?.load === load && failure.retry;
  const ready = readyFor === load;
  const [playing, setPlaying] = useState(false);
  // Held on the scrubber: playback stands still under the thumb, so the frame
  // follows the finger and the voice doesn't stutter through every position
  // passed. The ref holds where the thumb is, read within the same gesture
  // before a re-render.
  const [scrubbing, setScrubbing] = useState(false);
  const scrubRef = useRef<{ at: number } | null>(null);
  const running = playing && !scrubbing;
  const [muted, setMuted] = useState(false);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [overlay, setOverlay] = useState(false);
  const overlayActive = overlay && error === null;
  const expanded = (nativeFullscreen && error === null) || overlayActive;
  const expandedRef = useRef(expanded);
  const timeRef = useRef(0);
  const [total, setTotal] = useState(0);
  const [scrubberWidth, setScrubberWidth] = useState(0);
  const coarsePointer = useSyncExternalStore(
    subscribeCoarsePointer,
    getCoarsePointerSnapshot,
    getCoarsePointerServerSnapshot,
  );

  useEffect(() => {
    const el = scrubberRef.current;
    if (!el) return;
    const syncWidth = () => {
      setScrubberWidth(el.clientWidth);
    };
    syncWidth();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(syncWidth);
      observer.observe(el);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", syncWidth);
    return () => window.removeEventListener("resize", syncWidth);
  }, []);

  const ticks = useMemo(() => markerTicks(markers, total), [markers, total]);
  const targets = useMemo(
    () => markerTargets(ticks, scrubberWidth, coarsePointer),
    [ticks, scrubberWidth, coarsePointer],
  );
  const totalRef = useRef(0);
  const rangeRef = useRef<HTMLInputElement>(null);
  const clockRef = useRef<HTMLSpanElement>(null);
  const lastRenderedClockRef = useRef<{ sec: number; total: number }>({ sec: 0, total: 0 });

  const syncTimeDom = useCallback((ms: number, currentTotal: number) => {
    const rangeEl = rangeRef.current;
    if (rangeEl) {
      rangeEl.value = String(Math.max(0, Math.min(ms, currentTotal)));
    }
    const sec = Math.max(0, Math.floor(ms / 1000));
    const prev = lastRenderedClockRef.current;
    if (sec !== prev.sec || currentTotal !== prev.total) {
      lastRenderedClockRef.current = { sec, total: currentTotal };
      const currentText = formatClock(ms);
      const totalText = formatClock(currentTotal);
      if (clockRef.current) {
        clockRef.current.textContent = `${currentText} / ${totalText}`;
      }
      if (rangeEl) {
        rangeEl.setAttribute("aria-valuetext", `${currentText} of ${totalText}`);
      }
    }
  }, []);

  const updateTime = useCallback(
    (ms: number) => {
      timeRef.current = ms;
      syncTimeDom(ms, totalRef.current);
      onTimeChangeRef.current?.(ms);
    },
    [syncTimeDom],
  );

  useLayoutEffect(() => {
    totalRef.current = total;
    syncTimeDom(timeRef.current, total);
  }, [total, syncTimeDom]);

  useEffect(() => {
    speedRef.current = speed;
    if (audioRef.current) audioRef.current.playbackRate = speed;
  }, [speed, audioUrl]);

  useEffect(() => {
    let cancelled = false;
    const el = frameRef.current;
    const stageEl = stageRef.current;
    if (!el || !stageEl) return;

    // The frame's height comes from CSS (aspect-ratio, clamped), never from
    // here: writing the size of the element being observed would set off
    // "ResizeObserver loop completed with undelivered notifications".
    const syncLayout = () => {
      const width = el.clientWidth || 640;
      const aspectHeight = Math.max(MIN_FRAME_H, Math.round(width * (vh / Math.max(vw, 1))));
      const height = el.clientHeight || (expandedRef.current ? aspectHeight : Math.min(MAX_FRAME_H, aspectHeight));

      const r = replayerRef.current;
      if (!r) return;
      const { wrapper, iframe } = r;
      const fw = iframe.offsetWidth || vw;
      const fh = iframe.offsetHeight || vh;
      const scale = Math.min(width / Math.max(fw, 1), height / Math.max(fh, 1));
      wrapper.style.position = "absolute";
      wrapper.style.left = "50%";
      wrapper.style.top = "50%";
      wrapper.style.transformOrigin = "0 0";
      wrapper.style.transform = `scale(${scale}) translate(-50%, -50%)`;
    };

    syncLayoutRef.current = syncLayout;
    syncLayout();

    let disconnectObserver: () => void;
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(syncLayout);
      observer.observe(el);
      disconnectObserver = () => observer.disconnect();
    } else {
      window.addEventListener("resize", syncLayout);
      disconnectObserver = () => window.removeEventListener("resize", syncLayout);
    }

    // Never rejects: every failure lands in the catch below.
    void (async () => {
      try {
        const res = await fetch(url, { credentials });
        if (!res.ok) throw new Error(`Session fetch failed (${res.status})`);
        const buf = await res.arrayBuffer();
        let text: string;
        if (isGzip(buf) && typeof DecompressionStream !== "undefined") {
          const ds = new Response(buf).body?.pipeThrough(new DecompressionStream("gzip"));
          text = await new Response(ds).text();
        } else {
          text = new TextDecoder().decode(buf);
        }
        const { events, audioOffsetMs } = parseSessionPayload(text);
        if (cancelled) return;
        if (events.length < 2) {
          setFailure({ load, message: "Recording too short to replay", retry: false });
          return;
        }

        const { Replayer: ReplayerCtor } = await import("@rrweb/replay");
        if (cancelled) return;
        // only once this load is still the one shown: a superseded one
        // finishing late would shift the next recording's voice
        audioOffsetRef.current = audioOffsetMs;
        const replayer = new ReplayerCtor(events as ReplayerEvents, {
          root: stageEl,
          speed: speedRef.current,
          // fast-forwarding idle stretches would run ahead of the voice track
          skipInactive: !audioUrl,
          showWarning: false,
        });
        replayerRef.current = replayer;
        const meta = replayer.getMetaData();
        totalRef.current = meta.totalTime;
        setTotal(meta.totalTime);
        onMetaRef.current?.({ startTime: meta.startTime, totalTime: meta.totalTime });
        replayer.pause(0); // render the first frame

        syncLayout();
        replayer.on("resize", syncLayout);
        replayer.on("finish", () => setPlaying(false));
        setFailure(null);
        setReadyFor(load);
      } catch (e) {
        if (!cancelled) {
          setFailure({ load, message: e instanceof Error ? e.message : "Could not load recording", retry: true });
        }
      }
    })();

    return () => {
      cancelled = true;
      syncLayoutRef.current = null;
      disconnectObserver();
      try {
        replayerRef.current?.pause();
      } catch {
        /* replayer may never have initialized */
      }
      replayerRef.current = null;
      stageEl.innerHTML = "";
      scrubRef.current = null;
      setScrubbing(false);
      setPlaying(false);
      updateTime(0);
    };
  }, [load, url, audioUrl, vw, vh, credentials, updateTime]);

  // progress clock while playing; keeps the voice track glued to the replay
  useEffect(() => {
    if (!running) return;
    const voice = audioRef.current;
    let raf = 0;
    const tick = () => {
      const r = replayerRef.current;
      if (r) {
        const t = Math.min(r.getCurrentTime(), r.getMetaData().totalTime);
        updateTime(t);
        // Skip idle fast-forwards far past the voice's 2x: hold the voice
        // through the skip and pick it up where the replay lands.
        if (r.speedService.state.matches("skipping")) voice?.pause();
        else syncVoice(voice, t, audioOffsetRef.current, speedRef.current);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      voice?.pause();
    };
  }, [running, updateTime]);

  const toggle = useCallback(() => {
    const r = replayerRef.current;
    if (!r) return;
    // a press here (a second finger) settles any scrub still held
    scrubRef.current = null;
    setScrubbing(false);
    if (playing) {
      r.pause();
      updateTime(r.getCurrentTime());
      setPlaying(false);
    } else {
      const current = timeRef.current;
      r.play(current >= total ? 0 : current);
      setPlaying(true);
    }
  }, [playing, total, updateTime]);

  const seek = useCallback(
    (ms: number) => {
      const r = replayerRef.current;
      if (!r) return;
      const clamped = total > 0 ? Math.max(0, Math.min(ms, total)) : Math.max(0, ms);
      updateTime(clamped);
      const scrub = scrubRef.current;
      if (scrub) {
        scrub.at = clamped;
        r.pause(clamped);
      } else if (playing) r.play(clamped);
      else r.pause(clamped);
    },
    [playing, total, updateTime],
  );

  useImperativeHandle(ref, () => ({ seek }), [seek]);

  /** Goes to the first of these, and pressed again to the next one along. */
  function seekToNext(among: readonly MarkerTick[]) {
    const next = among.find((tick) => tick.at > timeRef.current) ?? among[0];
    if (next) seek(next.at);
  }

  const applySpeed = useCallback((next: ReplaySpeed) => {
    setSpeed(next);
    speedRef.current = next;
    replayerRef.current?.setConfig({ speed: next });
    if (audioRef.current) audioRef.current.playbackRate = next;
  }, []);

  const cycleSpeed = useCallback(() => {
    const idx = SPEEDS.indexOf(speed);
    const next = SPEEDS[(idx + 1) % SPEEDS.length] ?? 1;
    applySpeed(next);
  }, [speed, applySpeed]);

  const stepSpeed = useCallback(
    (delta: -1 | 1) => {
      const idx = SPEEDS.indexOf(speed);
      const nextIdx = Math.min(SPEEDS.length - 1, Math.max(0, idx + delta));
      const next = SPEEDS[nextIdx] ?? 1;
      if (next !== speed) applySpeed(next);
    },
    [speed, applySpeed],
  );

  const toggleSkipInactive = useCallback(() => {
    const next = !skipInactive;
    setSkipInactive(next);
    replayerRef.current?.setConfig({ skipInactive: next });
  }, [skipInactive]);

  const toggleMute = useCallback(() => {
    const next = !muted;
    setMuted(next);
    if (audioRef.current) audioRef.current.muted = next;
  }, [muted]);

  useEffect(() => {
    let wasActive = false;
    const onFullscreenChange = () => {
      const active = rootRef.current !== null && document.fullscreenElement === rootRef.current;
      setNativeFullscreen(active);
      if (wasActive && !active) {
        const btn = fullscreenBtnRef.current;
        if (btn && btn.isConnected) btn.focus();
      }
      wasActive = active;
    };
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!overlayActive) return;
    const btn = fullscreenBtnRef.current;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setOverlay(false);
        return;
      }
      // The overlay covers the page, so Tab stays on what can be seen.
      const player = rootRef.current;
      if (e.key !== "Tab" || !player) return;
      const stops = player.querySelectorAll<HTMLElement>(TAB_STOPS);
      const first = stops[0];
      const last = stops[stops.length - 1];
      const at = document.activeElement;
      const outside = !player.contains(at);
      if (e.shiftKey && (outside || at === first || at === player)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && (outside || at === last)) {
        e.preventDefault();
        first?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      if (btn && btn.isConnected) btn.focus();
    };
  }, [overlayActive]);

  useEffect(() => {
    if (error === null) return;
    if (rootRef.current !== null && document.fullscreenElement === rootRef.current) {
      try {
        void document.exitFullscreen?.()?.catch(() => {});
      } catch {
        /* ignore exit errors when already leaving fullscreen */
      }
    }
  }, [error]);

  useLayoutEffect(() => {
    expandedRef.current = expanded;
    syncLayoutRef.current?.();
  }, [expanded]);

  const toggleExpanded = useCallback(() => {
    const el = rootRef.current;
    if (!el) return;
    if (overlayActive) {
      setOverlay(false);
      return;
    }
    if (nativeFullscreen || document.fullscreenElement === el) {
      try {
        const result = document.exitFullscreen?.();
        if (result && typeof result.catch === "function") {
          void result.catch(() => {});
        }
      } catch {
        setNativeFullscreen(false);
      }
      return;
    }
    if (document.fullscreenEnabled && typeof el.requestFullscreen === "function") {
      try {
        const result = el.requestFullscreen();
        if (result && typeof result.catch === "function") {
          void result.catch(() => {
            setOverlay(true);
          });
        }
      } catch {
        setOverlay(true);
      }
      return;
    }
    setOverlay(true);
  }, [overlayActive, nativeFullscreen]);

  const onKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLDivElement>) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (isEditableTarget(e.target)) return;

      const isRange = e.target instanceof HTMLInputElement && e.target.type === "range";
      const isButton = e.target instanceof HTMLElement && e.target.closest("button") !== null;

      if (e.key === " ") {
        if (isButton) return;
        e.preventDefault();
        if (ready) toggle();
        return;
      }
      // The scrubber steps by 1 ms so the thumb glides and reaches the end;
      // its arrow keys are taken over here to move a usable second instead.
      const back = e.key === "ArrowLeft" || (isRange && e.key === "ArrowDown");
      const forward = e.key === "ArrowRight" || (isRange && e.key === "ArrowUp");
      if (back || forward) {
        e.preventDefault();
        if (!ready) return;
        const stepMs = (isRange ? SCRUB_STEP_MS : SEEK_STEP_MS) * (back ? -1 : 1);
        seek(Math.min(total, Math.max(0, timeRef.current + stepMs)));
        return;
      }
      if (e.key.toLowerCase() === "m") {
        if (!audioUrl) return;
        e.preventDefault();
        toggleMute();
        return;
      }
      if (e.key.toLowerCase() === "f") {
        e.preventDefault();
        // held down, it would flicker in and out
        if (!e.repeat) toggleExpanded();
        return;
      }
      if (e.key === "[") {
        e.preventDefault();
        if (ready) stepSpeed(-1);
        return;
      }
      if (e.key === "]") {
        e.preventDefault();
        if (ready) stepSpeed(1);
      }
    },
    [ready, toggle, seek, total, audioUrl, toggleMute, toggleExpanded, stepSpeed],
  );

  const startScrub = useCallback(
    (e: PointerEvent<HTMLInputElement>) => {
      const r = replayerRef.current;
      // the main button of the main pointer; a right-click is not a scrub
      if (!r || scrubRef.current || e.button !== 0 || e.isPrimary === false) return;
      scrubRef.current = { at: timeRef.current };
      setScrubbing(true);
      if (playing) r.pause();
    },
    [playing],
  );

  // Let go, wherever that happens: off the bar, outside the window, or the
  // window losing focus mid-drag. A playing replay plays on from where the
  // thumb landed.
  useEffect(() => {
    if (!scrubbing) return;
    const end = () => {
      const scrub = scrubRef.current;
      scrubRef.current = null;
      setScrubbing(false);
      const r = replayerRef.current;
      if (!scrub || !r || !playing) return;
      if (scrub.at >= total) setPlaying(false);
      else r.play(scrub.at);
    };
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", end);
    window.addEventListener("blur", end);
    return () => {
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      window.removeEventListener("blur", end);
    };
  }, [scrubbing, playing, total]);

  const classes = ["bb-replay", overlayActive ? "bb-replay--expanded" : "", className ?? ""].filter(Boolean).join(" ");

  // The player stays mounted, hidden, under an error: its frame is where the
  // next `url` loads into.
  return (
    <>
      {error && (
        <div role="alert" aria-live="assertive" className="bb-replay__error">
          <p className="bb-replay__error-text">{error}</p>
          {retryable && (
            <button type="button" className="bb-replay__retry" onClick={() => setAttempt((n) => n + 1)}>
              Try again
            </button>
          )}
        </div>
      )}
      <div
        ref={rootRef}
        className={classes}
        hidden={error !== null}
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- focusable media player region for scoped keyboard shortcuts
        tabIndex={0}
        role="region"
        aria-label="Session replay"
        onKeyDown={onKeyDown}
      >
        <div
          ref={frameRef}
          className="bb-replay__frame"
          style={expanded ? undefined : { aspectRatio: `${Math.max(vw, 1)} / ${Math.max(vh, 1)}` }}
          aria-busy={!ready}
        >
          <div ref={stageRef} className="bb-replay__stage" />
          {!ready && !error && (
            <span className="bb-replay__status" role="status" aria-live="polite">
              Loading recording
            </span>
          )}
        </div>
        <div className={markers ? "bb-replay__bar bb-replay__bar--markers" : "bb-replay__bar"}>
          {/* Nothing to play until the replayer is up: a Play that flips to
              Pause over a frame still loading would say it is playing. */}
          <button
            type="button"
            onClick={toggle}
            disabled={!ready}
            aria-label={!ready ? "Loading recording" : playing ? "Pause" : "Play"}
            className="bb-replay__btn bb-replay__btn--primary"
          >
            {playing ? <Pause size={14} /> : <Play size={14} />}
          </button>
          <div ref={scrubberRef} className="bb-replay__scrubber">
            {markers && (
              <div className="bb-replay__markers" role="group" aria-label="Timeline markers">
                {ready &&
                  ticks.map((tick, i) => (
                    <span
                      key={i}
                      aria-hidden
                      style={{ left: `${tick.pct}%` }}
                      className={tick.tone === "error" ? "bb-replay__tick bb-replay__tick--error" : "bb-replay__tick"}
                    />
                  ))}
                {ready &&
                  targets.map((target) => (
                    <button
                      key={target.ticks[0]?.at}
                      type="button"
                      onClick={() => seekToNext(target.ticks)}
                      title={targetNames(target.ticks).join("\n")}
                      aria-label={targetNames(target.ticks).join(", ")}
                      style={{ left: target.left, width: target.width }}
                      className="bb-replay__marker"
                    />
                  ))}
              </div>
            )}
            <input
              ref={rangeRef}
              type="range"
              min={0}
              max={Math.max(total, 1)}
              step={1}
              defaultValue={0}
              disabled={!ready}
              aria-label="Session timeline"
              aria-valuetext="0:00 of 0:00"
              onChange={(e) => seek(Number(e.target.value))}
              onPointerDown={startScrub}
              className="bb-replay__range"
            />
          </div>
          <span ref={clockRef} className="bb-replay__clock">
            0:00 / 0:00
          </span>
          <button
            type="button"
            onClick={cycleSpeed}
            disabled={!ready}
            aria-label={`Playback speed ${speed}x`}
            className="bb-replay__text-btn bb-replay__text-btn--speed"
          >
            {speed}x
          </button>
          <button
            type="button"
            onClick={toggleSkipInactive}
            disabled={!ready}
            aria-pressed={skipInactive}
            className="bb-replay__text-btn"
          >
            Skip idle
          </button>
          {audioUrl && (
            <>
              <button
                type="button"
                onClick={toggleMute}
                aria-label={muted ? "Unmute voice" : "Mute voice"}
                className="bb-replay__btn"
              >
                {muted ? <VolumeX size={16} /> : <Volume2 size={16} />}
              </button>
              <audio ref={audioRef} src={audioUrl} preload="auto" muted={muted}>
                <track kind="captions" />
              </audio>
            </>
          )}
          <button
            ref={fullscreenBtnRef}
            type="button"
            onClick={toggleExpanded}
            aria-label={expanded ? "Exit fullscreen" : "Enter fullscreen"}
            aria-pressed={expanded}
            className="bb-replay__btn"
          >
            {expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </button>
        </div>
      </div>
    </>
  );
}
