import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, Pause, Play, Square, Trash2, X } from "./icons.tsx";
import { startAudioRecording, type AudioRecorder } from "@tellfix/core";
import { downsample, peakLevel } from "../lib/multiband.ts";
import { useMultibandVolume } from "../lib/use-multiband.ts";
import { fmtDuration } from "../lib/time.ts";
import { BarRow } from "./BarVisualizer.tsx";

/** Bars in the meter. More, thinner bars read as a waveform; a couple of dozen
 *  fat ones read as a row of pills. */
const BARS = 32;
/** Hard cap so a forgotten recording can't grow unbounded. */
const MAX_SECS = 120;
/** Static 32-bar waveform used for pre-recorded clips that have no live envelope. */
const STATIC_WAVEFORM = [
  0.26, 0.47, 0.74, 0.42, 0.89, 0.63, 0.37, 0.79, 1.0, 0.68, 0.53, 0.84, 0.58, 0.37, 0.74, 0.95,
  0.47, 0.63, 0.79, 0.42, 0.68, 0.89, 0.58, 0.32, 0.53, 0.74, 0.47, 0.37, 0.63, 0.42, 0.26, 0.21,
] as const;

/** Where the voice note is. `requesting`: the mic permission prompt is up,
 *  which can stay up for as long as the user ignores it; clicking the mic
 *  again gives up on it. `stopping`: the recorder is handing over the clip
 *  (bounded: core resolves it within a couple of seconds). */
export type VoiceNotePhase = "idle" | "requesting" | "recording" | "stopping" | "recorded";
type Phase = VoiceNotePhase;

/** What went wrong, for a form deciding how to fall back. `mic`: the mic
 *  could not be opened (access denied or blocked by the page, no device, the
 *  device busy, an insecure page), so typing is the way forward. `clip`: a
 *  recording was lost (nothing captured, or the recorder failed), and the mic
 *  is worth another try. */
export type VoiceNoteErrorKind = "mic" | "clip";

export interface VoiceNoteProps {
  /** The recorded clip once the user stops, or null when they delete it. */
  onChange: (b: Blob | null) => void;
  /** The idle label, asking for what the form's textarea asks for. */
  prompt?: string;
  /** Each change of phase. A form holds Send while `recording` or
   *  `stopping`, or the voice the user is still speaking would be left out,
   *  but not while `requesting`: a prompt the user never answers must not
   *  trap what they typed. A form that sends while `requesting` remounts the
   *  VoiceNote (a new `key`); the mic, if it is granted later, is let go. */
  onPhaseChange?: (phase: VoiceNotePhase) => void;
  /** Mark the primary mic button for initial modal focus when voice leads the form. */
  autoFocus?: boolean;
  /** An already-recorded clip URL (owned by the caller, never revoked here),
   *  such as voice captured during a session recording. */
  initialUrl?: string;
  /** Called when the user deletes the `initialUrl` clip. */
  onDiscardInitial?: () => void;
  /** Called when the mic can't be opened or a recording is lost, with the
   *  message shown and which of the two it was, so a form can reveal a
   *  typing fallback. */
  onError?: (message: string, kind: VoiceNoteErrorKind) => void;
  /** False while the form is put away with its draft (the host closed the
   *  widget): a recording stops and keeps its clip, a mic prompt still up is
   *  given up on, and playback pauses. Nothing listens while no one can see. */
  active?: boolean;
}

/** Voice capture as the primary way to file a report: one big mic target, bars
 *  that track the speaker's voice per frequency band, and playback before
 *  sending - people won't submit audio they can't hear back. */
export function VoiceNote({
  onChange,
  prompt = "Say what went wrong",
  onPhaseChange,
  autoFocus,
  initialUrl,
  onDiscardInitial,
  onError,
  active = true,
}: VoiceNoteProps) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [discardedInitial, setDiscardedInitial] = useState(false);
  const hasInitial = Boolean(initialUrl) && !discardedInitial;
  const effectivePhase: Phase = phase === "idle" && hasInitial ? "recorded" : phase;
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [envelope, setEnvelope] = useState<number[]>([]);
  const [secs, setSecs] = useState(0);
  const [err, setErr] = useState("");
  const [clipUrl, setClipUrl] = useState("");
  const [playing, setPlaying] = useState(false);
  const [played, setPlayed] = useState(0);
  const recRef = useRef<AudioRecorder | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** Banked in a ref, not state: this accumulates ~30x a second and is only ever
   *  read once, when recording stops. */
  const envelopeRef = useRef<number[]>([]);
  /** Cleared on unmount, so a mic that comes up after the form has gone is
   *  let go at once instead of recording into nothing. */
  const mountedRef = useRef(true);
  /** The id of the mic request still wanted, 0 for none. Set before the
   *  first await, so two clicks can't open two recorders; cleared when the
   *  user gives up on the prompt, so a late grant is let go. */
  const requestRef = useRef(0);
  const requestSeq = useRef(0);
  const onErrorRef = useRef(onError);
  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  // Live bands drive the bars while recording.
  const bands = useMultibandVolume(phase === "recording" ? stream : null, { bands: BARS });

  const stop = useCallback(async () => {
    const rec = recRef.current;
    if (!rec) return;
    recRef.current = null;
    setStream(null);
    setPhase("stopping");
    try {
      const blob = await rec.stop();
      if (blob.size === 0) {
        const message = "No audio recorded - try again";
        envelopeRef.current = [];
        setEnvelope([]);
        setSecs(0);
        setClipUrl("");
        setErr(message);
        setPhase("idle");
        onChange(null);
        onErrorRef.current?.(message, "clip");
        return;
      }
      setEnvelope(envelopeRef.current);
      setClipUrl(URL.createObjectURL(blob));
      setPhase("recorded");
      onChange(blob);
    } catch {
      const message = "Recording failed - try again";
      setErr(message);
      setPhase("idle");
      onErrorRef.current?.(message, "clip");
    }
  }, [onChange]);

  const start = async () => {
    // A ref, not `phase`: two clicks can land before a render shows the
    // request, and each would open a recorder of its own.
    if (requestRef.current || recRef.current) return;
    const id = ++requestSeq.current;
    requestRef.current = id;
    setErr("");
    setPhase("requesting");
    const wanted = () => mountedRef.current && requestRef.current === id;
    try {
      const rec = await startAudioRecording();
      if (!wanted()) {
        void rec.stop().catch(() => {});
        return;
      }
      requestRef.current = 0;
      recRef.current = rec;
      envelopeRef.current = [];
      setStream(rec.stream);
      setEnvelope([]);
      setSecs(0);
      setPlayed(0);
      setPhase("recording");
    } catch {
      if (!wanted()) return;
      requestRef.current = 0;
      const message = "Mic blocked - allow microphone access, or type instead";
      setErr(message);
      setPhase("idle");
      onErrorRef.current?.(message, "mic");
    }
  };

  /** Give up on a permission prompt the user hasn't answered. */
  const cancelRequest = () => {
    requestRef.current = 0;
    setPhase("idle");
  };

  const discard = () => {
    const wasInitial = hasInitial && !clipUrl;
    setErr("");
    audioRef.current?.pause();
    setPlaying(false);
    setPlayed(0);
    if (wasInitial) setDiscardedInitial(true);
    setClipUrl("");
    envelopeRef.current = [];
    setEnvelope([]);
    setSecs(0);
    setPhase("idle");
    if (wasInitial) onDiscardInitial?.();
    onChange(null);
  };

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      // A failure from an earlier try goes once playback works.
      setErr("");
      void el.play().catch(() => setErr("Playback unavailable"));
    }
    else el.pause();
  };

  // Put away: let go of the mic, keeping what was said so far.
  useEffect(() => {
    if (active) return;
    audioRef.current?.pause();
    if (recRef.current) void stop();
    else if (requestRef.current) {
      requestRef.current = 0;
      setPhase("idle");
    }
  }, [active, stop]);

  // Bank each band update into the envelope history. Ref-only, so a talking user
  // doesn't trigger a second render per frame on top of the meter's own.
  useEffect(() => {
    if (phase !== "recording") return;
    envelopeRef.current.push(peakLevel(bands));
  }, [bands, phase]);

  // Elapsed clock, plus the runaway-recording cap.
  useEffect(() => {
    if (phase !== "recording") return;
    const startedAt = Date.now();
    const id = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      setSecs(elapsed);
      if (elapsed >= MAX_SECS) void stop();
    }, 250);
    return () => clearInterval(id);
  }, [phase, stop]);

  // Revokes the previous clip when it's replaced, and the last one on unmount.
  useEffect(() => {
    if (!clipUrl) return;
    return () => URL.revokeObjectURL(clipUrl);
  }, [clipUrl]);

  // An abandoned recording must release the mic, including one still
  // waiting on the permission prompt (see `start`).
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const rec = recRef.current;
      recRef.current = null;
      if (rec) void rec.stop().catch(() => {});
    };
  }, []);

  // Tell the form where the voice note is. A ref, so a parent's inline
  // arrow doesn't re-run this every render.
  const onPhaseRef = useRef(onPhaseChange);
  useEffect(() => {
    onPhaseRef.current = onPhaseChange;
  }, [onPhaseChange]);
  useEffect(() => {
    onPhaseRef.current?.(effectivePhase);
  }, [effectivePhase]);

  const recorded = effectivePhase === "recorded";
  const live = effectivePhase === "recording" || effectivePhase === "stopping";
  const audioSrc = clipUrl || (hasInitial && phase === "idle" ? (initialUrl ?? "") : "");
  const label =
    effectivePhase === "requesting"
      ? "Waiting for the microphone - click to cancel"
      : recorded
        ? playing
          ? "Pause"
          : "Play voice note"
        : "Record a voice note";

  return (
    <div className="flex flex-col gap-1.5 px-3 py-2.5">
      <div className="flex items-center gap-3">
        <button
          onClick={
            effectivePhase === "recording"
              ? () => void stop()
              : effectivePhase === "requesting"
                ? cancelRequest
                : recorded
                  ? togglePlay
                  : start
          }
          disabled={effectivePhase === "stopping"}
          data-autofocus={autoFocus ? "" : undefined}
          aria-label={live ? "Stop recording" : label}
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-[3px] focus-visible:ring-focus disabled:opacity-60 ${
            live
              ? "bg-error text-error ring-2 ring-error"
              : "bg-brand text-on-brand shadow-button hover:bg-brand-hover"
          }`}
        >
          {live ? (
            <Square className="h-3.5 w-3.5 fill-current" />
          ) : recorded ? (
            playing ? (
              <Pause className="h-3.5 w-3.5 fill-current" />
            ) : (
              <Play className="h-3.5 w-3.5 fill-current" />
            )
          ) : effectivePhase === "requesting" ? (
            // a click here cancels the wait, so it must not still look like "record"
            <X className="h-4 w-4" />
          ) : (
            <Mic className="h-4 w-4" />
          )}
        </button>

        {effectivePhase === "idle" || effectivePhase === "requesting" ? (
          // Verb + object, and no gesture verb: "Tap" is wrong on desktop and the
          // mic icon already carries the interaction. Mirrors the textarea's
          // "Describe what went wrong" so both inputs ask for the same thing. A
          // mic failure takes the label's place, wrapping rather than being cut
          // off, and so does the wait for the permission prompt: static words
          // in place of a spinner.
          <span
            className={`min-w-0 flex-1 text-left text-sm ${err ? "leading-snug" : "truncate"}`}
          >
            {err ? (
              <span role="alert" aria-live="assertive" className="text-error">
                {err}
              </span>
            ) : effectivePhase === "requesting" ? (
              <span className="text-muted">Waiting for the microphone…</span>
            ) : (
              <span className="text-emphasis">{prompt}</span>
            )}
          </span>
        ) : (
          <>
            <BarRow
              levels={
                recorded
                  ? envelope.length > 0
                    ? downsample(envelope, BARS)
                    : STATIC_WAVEFORM
                  : bands
              }
              dimFrom={recorded && playing ? Math.round(played * BARS) : undefined}
            />
            <span className="shrink-0 text-xs text-default tabular-nums">{fmtDuration(secs)}</span>
          </>
        )}

        {recorded && (
          <button
            onClick={discard}
            aria-label="Delete voice note"
            className="shrink-0 rounded-md text-muted outline-none hover:text-error focus-visible:ring-[3px] focus-visible:ring-focus"
          >
            <Trash2 className="h-4 w-4" />
          </button>
        )}
      </div>

      {effectivePhase !== "idle" && effectivePhase !== "requesting" && err && (
        <p role="alert" aria-live="assertive" className="text-xs leading-snug text-error">
          {err}
        </p>
      )}

      {audioSrc && (
        <audio
          ref={audioRef}
          src={audioSrc}
          className="hidden"
          onLoadedMetadata={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setSecs(d);
          }}
          onDurationChange={(e) => {
            const d = e.currentTarget.duration;
            if (Number.isFinite(d) && d > 0) setSecs(d);
          }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setPlayed(0);
          }}
          onTimeUpdate={(e) => {
            // MediaRecorder webm often reports duration as Infinity, so scrub
            // against the length we measured while recording.
            const el = e.currentTarget;
            const total = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : secs;
            if (total > 0) setPlayed(Math.min(1, el.currentTime / total));
          }}
        />
      )}
    </div>
  );
}
