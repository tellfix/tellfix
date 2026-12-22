import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent,
  type Ref,
} from "react";
import { Pause, Play, Volume2, VolumeX } from "lucide-react";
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
/** Fallback scrubber width when layout has not measured yet (e.g. jsdom). */
const DEFAULT_SCRUBBER_WIDTH = 400;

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

interface MarkerCluster {
  at: number;
  pct: number;
  tone: "error" | "default";
  label: string;
  title: string | undefined;
}

/**
 * Groups timeline markers whose horizontal centers fall within `minGapPx` of
 * the active cluster's center so rendered 24x24px marker targets never overlap.
 */
function clusterMarkers(
  markers: readonly SessionReplayMarker[] | undefined,
  total: number,
  railWidthPx: number,
  minGapPx = MARKER_TARGET_PX,
): MarkerCluster[] {
  if (!markers || markers.length === 0 || total <= 0) return [];
  const width = railWidthPx > 0 ? railWidthPx : DEFAULT_SCRUBBER_WIDTH;
  const normalized = markers
    .map((marker, index) => {
      const clampedAt = Math.max(0, Math.min(marker.at, total));
      const pct = (clampedAt / total) * 100;
      const px = (clampedAt / total) * width;
      const tone: "error" | "default" = marker.tone ?? "error";
      return { marker, index, clampedAt, pct, px, tone };
    })
    .sort((a, b) => a.clampedAt - b.clampedAt || a.index - b.index);

  const groups: Array<{
    at: number;
    pct: number;
    px: number;
    tone: "error" | "default";
    items: SessionReplayMarker[];
  }> = [];

  for (const entry of normalized) {
    const prev = groups[groups.length - 1];
    if (prev && entry.px - prev.px < minGapPx) {
      prev.items.push(entry.marker);
      if (entry.tone === "error") prev.tone = "error";
    } else {
      groups.push({
        at: entry.marker.at,
        pct: entry.pct,
        px: entry.px,
        tone: entry.tone,
        items: [entry.marker],
      });
    }
  }

  return groups.map((group) => {
    const first = group.items[0];
    if (group.items.length === 1) {
      return {
        at: group.at,
        pct: group.pct,
        tone: group.tone,
        label: first?.label ?? `Jump to ${formatClock(group.at)}`,
        title: first?.label,
      };
    }
    const count = group.items.length;
    const label = first?.label ? `${first.label} (+${count - 1} more)` : `${count} markers at ${formatClock(group.at)}`;
    return {
      at: group.at,
      pct: group.pct,
      tone: group.tone,
      label,
      title: label,
    };
  });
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
  /** Clickable ticks drawn along the scrubber track (e.g. failed requests, console errors). */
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
  const frameRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const scrubberRef = useRef<HTMLDivElement>(null);
  const replayerRef = useRef<Replayer | null>(null);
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
  const timeRef = useRef(0);
  const [total, setTotal] = useState(0);
  const [scrubberWidth, setScrubberWidth] = useState(0);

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

  const clusteredMarkers = useMemo(
    () => clusterMarkers(markers, total, scrubberWidth),
    [markers, total, scrubberWidth],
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
      const height =
        el.clientHeight || Math.min(MAX_FRAME_H, Math.max(MIN_FRAME_H, Math.round(width * (vh / Math.max(vw, 1)))));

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
    [ready, toggle, seek, total, audioUrl, toggleMute, stepSpeed],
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

  const classes = className ? `bb-replay ${className}` : "bb-replay";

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
          style={{ aspectRatio: `${Math.max(vw, 1)} / ${Math.max(vh, 1)}` }}
          aria-busy={!ready}
        >
          <div ref={stageRef} className="bb-replay__stage" />
          {!ready && !error && (
            <span className="bb-replay__status" role="status" aria-live="polite">
              Loading recording
            </span>
          )}
        </div>
        <div className="bb-replay__bar">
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
            {ready && clusteredMarkers.length > 0 && (
              <div className="bb-replay__markers" aria-label="Timeline markers">
                {clusteredMarkers.map((marker, i) => (
                  <button
                    key={`${marker.at}-${i}`}
                    type="button"
                    onClick={() => seek(marker.at)}
                    title={marker.title}
                    aria-label={marker.label}
                    style={{ left: `${marker.pct}%` }}
                    className={
                      marker.tone === "error" ? "bb-replay__marker bb-replay__marker--error" : "bb-replay__marker"
                    }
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
        </div>
      </div>
    </>
  );
}
