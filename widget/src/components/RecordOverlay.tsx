import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  Mic,
  MicOff,
  MousePointer2,
  Pause,
  Pencil,
  Play,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
} from "./icons.tsx";
import { boundsOf, colorName, DEFAULT_COLOR, nextColor, type Annotations, type Mark, type Tool } from "@tellfix/core";
import { EnsureDismissLayerProvider } from "../lib/dismiss-stack.tsx";
import { placeNote } from "../lib/note-placement.ts";
import { useDismissLayer } from "../lib/use-dismiss-layer.ts";
import { isDragTool, isTwoPointTool, nextMarkId, useDrawing, type TwoPointTool } from "../lib/use-drawing.ts";
import { useKeyboardReticle } from "../lib/use-keyboard-reticle.ts";
import { describeMark } from "../lib/mark-label.ts";
import { useStatus } from "../lib/use-status.ts";
import { fmtDuration } from "../lib/time.ts";
import { DiscardStrip } from "./DiscardStrip.tsx";
import { KeyboardReticle } from "./KeyboardReticle.tsx";
import { useLiveAnnouncer } from "../lib/live-announcer-context.ts";
import { MarkShape, MarkTextInput } from "./MarkShape.tsx";

/** `null` means "hands off - the user is driving their own app". Everything
 *  else arms the drawing surface. */
type RecordTool = Exclude<Tool, "crop"> | null;

function recordCanvasAriaLabel(tool: Exclude<RecordTool, null>): string {
  switch (tool) {
    case "box":
      return "Recording annotation canvas, Box tool. Use arrow keys to move reticle, Enter or Space to place corners, Escape to cancel.";
    case "arrow":
      return "Recording annotation canvas, Arrow tool. Use arrow keys to move reticle, Enter or Space to place endpoints, Escape to cancel.";
    case "text":
      return "Recording annotation canvas, Text tool. Use arrow keys to move reticle, Enter or Space to place text note.";
    case "blur":
      return "Recording annotation canvas, Blur tool. Use arrow keys to move reticle, Enter or Space to place corners, Escape to cancel.";
    case "pen":
      return "Recording annotation canvas, Draw tool.";
    case "select":
      return "Recording annotation canvas, Select tool.";
  }
}

function recordAnchorStatus(tool: TwoPointTool): string {
  if (tool === "arrow") {
    return "Arrow start point set. Move to endpoint and click or press Enter to finish, or Escape to cancel.";
  }
  const name = tool === "blur" ? "Blur" : "Box";
  return `${name} start point set. Move to opposite corner and click or press Enter to finish, or Escape to cancel.`;
}

const TOOLS: { tool: Exclude<RecordTool, null | "select">; label: string; Icon: typeof Square }[] = [
  { tool: "box", label: "Box", Icon: Square },
  { tool: "arrow", label: "Arrow", Icon: ArrowUpRight },
  { tool: "pen", label: "Draw", Icon: Pencil },
  { tool: "text", label: "Text", Icon: Type },
];

/** The bar shown while a session records: the clock, the mic, and tools to
 *  draw on the live page. Each prop comes off a core `Recording`. */
export interface RecordOverlayProps {
  /** The recording's marks on the host page - drawn here, cleared by core. */
  annotations: Annotations;
  /** Finish the recording; the built-in flow then shows the composer. */
  onStop: () => void;
  /** Discard the recording immediately without entering the composer. */
  onCancel?: () => void;
  /** The recording's duration cap in milliseconds, the `maxMs` given to
   *  `startRecording`. With it the clock reads elapsed / cap and warns in the
   *  last ten seconds; without it the clock only counts up, since a guessed
   *  cap would be wrong for a recording started with a different one. */
  maxMs?: number;
  /** Whether the mic came up. Polled, since the permission prompt can be
   *  answered seconds in. */
  micActive: () => boolean;
  onMuteChange: (muted: boolean) => void;
  /** Whether the recording is currently paused. */
  paused?: boolean;
  /** Toggle pause/resume on the recording. */
  onPauseToggle?: () => void;
}

export function RecordOverlay({
  annotations,
  onStop,
  onCancel,
  maxMs,
  micActive,
  onMuteChange,
  paused = false,
  onPauseToggle,
}: RecordOverlayProps) {
  const [secs, setSecs] = useState(0);
  const maxSecs = maxMs === undefined ? null : Math.max(1, Math.round(maxMs / 1000));
  const elapsedSecs = maxSecs === null ? secs : Math.min(secs, maxSecs);
  const endingSoon = maxSecs !== null && maxSecs - elapsedSecs <= 10;
  const [tool, setTool] = useState<RecordTool>(null);
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [typing, setTyping] = useState<{ x: number; y: number; value: string } | null>(null);
  const [statusMessage, setStatusMessage] = useStatus();
  const { announce, hasProvider } = useLiveAnnouncer();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  /** Marks drawn so far this recording, per kind, so the second box drawn is
   *  "Box 2" whatever came before it. */
  const drawn = useRef<Record<Mark["kind"], number>>({ box: 0, arrow: 0, pen: 0, text: 0, blur: 0 });
  /** Whether the open text box was placed from the keyboard reticle. */
  const typedByKeyboard = useRef(false);
  const [micOn, setMicOn] = useState(false);
  const [muted, setMuted] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const discardBtnRef = useRef<HTMLButtonElement>(null);
  /** Marks left on the page. They persist now, so the user needs a way back.
   *  Mirrors the recording's own list rather than counting separately - core
   *  clears it too, and two tallies of the same thing drift. */
  const [onPage, setOnPage] = useState(() => annotations.count());
  /** The marks in view right now, in viewport coordinates, so each can carry
   *  its own remove button. Re-read on scroll: the marks ride the page. */
  const [inView, setInView] = useState<Mark[]>([]);
  const sync = useCallback(() => {
    setOnPage(annotations.count());
    setInView(annotations.inView());
  }, [annotations]);
  // App passes inline arrows - keep them out of the effects' deps via refs.
  const micRef = useRef(micActive);
  useEffect(() => {
    micRef.current = micActive;
  }, [micActive]);
  const muteRef = useRef(onMuteChange);
  useEffect(() => {
    muteRef.current = onMuteChange;
  }, [onMuteChange]);

  /** Time recorded before the current stretch, so a pause and resume never
   *  loses the part-second since the last tick: the clock stays with the
   *  recording's own cap, which counts the same way. */
  const recordedMs = useRef(0);
  useEffect(() => {
    setMicOn(micRef.current());
    if (paused) return;
    const from = Date.now();
    const t = setInterval(() => {
      setSecs(Math.floor((recordedMs.current + Date.now() - from) / 1000));
      // the mic can arrive seconds in, once the permission prompt is answered
      setMicOn(micRef.current());
    }, 250);
    return () => {
      clearInterval(t);
      recordedMs.current += Date.now() - from;
    };
  }, [paused]);

  useEffect(() => {
    muteRef.current(muted);
  }, [muted]);

  // Said once when recording starts, leaving the ticking timer outside live regions.
  useEffect(() => {
    if (hasProvider) return announce("Recording started", "polite");
    setStatusMessage("Recording started");
    return undefined;
  }, [announce, hasProvider, setStatusMessage]);

  // Said once, as the clock crosses into the last ten seconds.
  useEffect(() => {
    if (endingSoon) setStatusMessage("Recording ending soon.");
  }, [endingSoon, setStatusMessage]);

  // A finished mark goes straight to the host page, where rrweb records it as
  // ordinary mutations. It stays there until the user takes it away, so the
  // count below is only here to know whether undo/clear have anything to do.
  const commit = useCallback(
    (m: Mark) => {
      annotations.show(m);
      sync();
      drawn.current[m.kind] += 1;
      setStatusMessage(`${describeMark(m, drawn.current[m.kind])} created.`);
    },
    [annotations, setStatusMessage, sync],
  );

  const undo = useCallback(() => {
    if (annotations.undo()) setStatusMessage("Last mark undone.");
    sync();
  }, [annotations, setStatusMessage, sync]);

  const clearAll = useCallback(() => {
    annotations.clear();
    sync();
    setStatusMessage("All marks cleared.");
  }, [annotations, setStatusMessage, sync]);

  // One mark at a time: the user moved on to another screen and that box now
  // points at nothing, but the others still matter.
  // Optional on `Annotations`: a host's own, written before it existed, gets
  // no remove buttons rather than buttons that throw.
  const removeMark = annotations.remove?.bind(annotations);
  const remove = useCallback(
    (id: string) => {
      if (removeMark?.(id)) setStatusMessage("Mark deleted.");
      sync();
    },
    [removeMark, setStatusMessage, sync],
  );

  useEffect(() => {
    let frame = 0;
    const onMove = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(sync);
    };
    window.addEventListener("scroll", onMove, { passive: true });
    window.addEventListener("resize", onMove);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onMove);
      window.removeEventListener("resize", onMove);
    };
  }, [sync]);

  const onAnchor = useCallback(
    (_point: { x: number; y: number }, t: TwoPointTool) => {
      setStatusMessage(recordAnchorStatus(t));
    },
    [setStatusMessage],
  );

  const {
    draft,
    anchor,
    begin,
    extend,
    finish,
    placePoint,
    previewTo,
    cancel: cancelDrawing,
  } = useDrawing({ color, onCommit: commit, onAnchor });

  const commitTyping = useCallback(() => {
    if (!typing) return;
    const text = typing.value.trim();
    setTyping(null);
    if (text) {
      const mark: Mark = {
        kind: "text",
        id: nextMarkId(),
        color,
        x: typing.x,
        y: typing.y,
        text,
      };
      annotations.show(mark);
      sync();
      setStatusMessage(`${describeMark(mark, 1)} added.`);
    }
  }, [annotations, color, setStatusMessage, sync, typing]);

  const reticleActive = !typing && (tool === "box" || tool === "arrow" || tool === "text");

  /** Where a note asked for at `point` can be typed: on screen, clear of the bar. */
  const noteAt = useCallback((point: { x: number; y: number }) => {
    const bar = barRef.current?.getBoundingClientRect();
    return placeNote(point, { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }, bar ? [bar] : []);
  }, []);

  const handleReticleActivate = useCallback(
    (point: { x: number; y: number }) => {
      if (typing || !tool) return;
      if (tool === "text") {
        typedByKeyboard.current = true;
        setTyping({ ...noteAt(point), value: "" });
        setStatusMessage("Text input opened.");
        return;
      }
      if (isTwoPointTool(tool)) {
        placePoint(tool, point);
      }
    },
    [noteAt, placePoint, setStatusMessage, tool, typing],
  );

  const reticle = useKeyboardReticle({
    active: reticleActive,
    onMove: previewTo,
    onActivate: handleReticleActivate,
  });

  /** The text box unmounts with focus in it: hand focus back to the canvas,
   *  showing the reticle again only if the box came from the keyboard. */
  const { markPointerInteraction, clearPointerInteraction } = reticle;
  const refocusSurface = useCallback(() => {
    if (!typedByKeyboard.current) markPointerInteraction();
    typedByKeyboard.current = false;
    surfaceRef.current?.focus();
    clearPointerInteraction();
  }, [clearPointerInteraction, markPointerInteraction]);

  // Esc backs out of drawing rather than stopping the recording - stopping is a
  // deliberate act and shouldn't share a key with "put the pen down".
  const handleToolEscape = useCallback(() => {
    if (typing) {
      setTyping(null);
      refocusSurface();
    } else if (anchor) {
      cancelDrawing();
      setStatusMessage("Placement cancelled.");
    } else {
      setTool(null);
    }
  }, [anchor, cancelDrawing, refocusSurface, setStatusMessage, typing]);

  const shouldConfirmDiscard = elapsedSecs > 3 || onPage > 0 || !!typing?.value.trim();
  const requestDiscard = () => {
    if (!onCancel) return;
    if (shouldConfirmDiscard) setConfirmDiscard(true);
    else onCancel();
  };
  const keepRecording = useCallback(() => {
    setConfirmDiscard(false);
    discardBtnRef.current?.focus();
  }, []);
  const confirmDiscardRecording = () => {
    setConfirmDiscard(false);
    onCancel?.();
  };

  return (
    <EnsureDismissLayerProvider>
      <RecordToolDismissLayer active={tool !== null} onDismiss={handleToolEscape} />
      {tool && (
        <div
          ref={surfaceRef}
          role="application"
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- WCAG G202 keyboard-operable drawing surface
          tabIndex={0}
          aria-label={recordCanvasAriaLabel(tool)}
          className={`fixed inset-0 z-[2147483646] touch-none select-none focus-ring-none ${
            tool === "text" ? "cursor-text" : "cursor-crosshair"
          }`}
          onFocus={reticle.onFocus}
          onBlur={reticle.onBlur}
          onKeyDown={reticle.onKeyDown}
          onPointerDown={(e) => {
            reticle.markPointerInteraction();
            if (typing) {
              commitTyping();
              return;
            }
            if (tool === "text") {
              typedByKeyboard.current = false;
              setTyping({ ...noteAt({ x: e.clientX, y: e.clientY }), value: "" });
              setStatusMessage("Text input opened.");
              return;
            }
            if (isDragTool(tool)) begin(tool, e);
          }}
          onPointerMove={extend}
          onPointerUp={(e) => {
            reticle.clearPointerInteraction();
            finish(e);
          }}
          onPointerCancel={(e) => {
            reticle.clearPointerInteraction();
            finish(e);
          }}
        >
          {/* Only the stroke in progress renders here. Once it's committed it
              belongs to the host page, so it appears in the replay - drawing it
              twice would double it up on screen. */}
          <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
            {draft && <MarkShape mark={draft} />}
            <KeyboardReticle position={reticle.position} visible={reticle.visible} anchor={anchor} color={color} />
          </svg>

          {typing && (
            <MarkTextInput
              at={typing}
              color={color}
              onChange={(value) => setTyping({ ...typing, value })}
              onCommit={() => {
                commitTyping();
                refocusSurface();
              }}
              onCancel={() => {
                setTyping(null);
                refocusSurface();
              }}
            />
          )}
        </div>
      )}

      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {statusMessage}
      </div>

      {/* A remove button just outside each mark's top-right corner, so it
          doesn't sit on the thing the mark points at. They live here, in the
          widget's shadow root, which recordings leave out - the mark going
          away is in the replay, the button that did it isn't. Above the
          drawing surface, so they work whichever tool is armed. */}
      {removeMark && inView.length > 0 && (
        <div className="pointer-events-none fixed inset-0 z-[2147483647]">
          {inView.map((m) => {
            const b = boundsOf(m);
            const left = Math.min(Math.max(b.x + b.width + 2, 4), window.innerWidth - 28);
            const top = Math.min(Math.max(b.y - 24, 4), window.innerHeight - 28);
            return (
              <button
                key={m.id}
                type="button"
                title="Remove mark"
                aria-label="Remove mark"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => remove(m.id)}
                className="pointer-events-auto absolute flex h-[24px] w-[24px] items-center justify-center rounded-full border border-default bg-elevated text-emphasis shadow-3xl focus-ring hover:bg-interactive-hover active:bg-interactive-hover pointer-coarse:before:absolute pointer-coarse:before:-inset-[11px] pointer-coarse:before:content-['']"
                style={{ left, top }}
              >
                <X className="h-3 w-3" />
              </button>
            );
          })}
        </div>
      )}

      {/* Bottom-centre, same as the markup toolbar. Both are the same kind of
          thing - a bar of drawing tools over a full-screen surface - so they
          belong in the same place. The corner `position` config is for the
          launcher, which sits in the customer's page; this doesn't. On a phone
          the bar is wider than the screen, so under 37rem it wraps onto two
          rows, without the gaps between groups, rather than pushing the clock
          and Stop off the edges. Under a finger its buttons are 44px, so there
          it wraps at any width it doesn't fit. Squared off, not a pill, since it
          holds words; no border, its shadow sets it off the page. */}
      <div className="pointer-events-none fixed inset-x-0 bottom-[calc(1.5rem+env(safe-area-inset-bottom,0px))] z-[2147483647] flex flex-col items-center gap-2">
        {confirmDiscard && onCancel && (
          <DiscardStrip
            message="Discard recording?"
            keepLabel="Keep"
            discardLabel="Discard"
            onKeep={keepRecording}
            onDiscard={confirmDiscardRecording}
            dismissPriority={35}
            className="pointer-events-auto shadow-3xl max-[37rem]:max-w-[calc(100%-1rem)]"
          />
        )}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          ref={barRef}
          className="pointer-events-auto flex items-center gap-1 rounded-2xl bg-elevated px-3 py-2 shadow-3xl max-[37rem]:max-w-[calc(100%-1rem)] max-[37rem]:flex-wrap max-[37rem]:justify-center pointer-coarse:max-w-[calc(100%-1rem)] pointer-coarse:flex-wrap pointer-coarse:justify-center"
        >
          {/* Capture status in one group: the dot, the clock and whether voice is
            going in all answer the same question - "what is being recorded right
            now?" - so they shouldn't be at opposite ends of the bar. Voice is a
            control too, but it's read far more often than it's clicked. */}
          {/* A steady red dot: recording is the one state red marks here, and
            the dot holds still, as nothing in the widget moves. */}
          <span className={`ml-1 flex items-center gap-2 text-sm ${endingSoon ? "text-error" : "text-emphasis"}`}>
            <span
              aria-hidden="true"
              className={`h-2.5 w-2.5 rounded-full ${paused ? "bg-interactive-hover" : "bg-red-9"}`}
            />
            <span className="sr-only">{paused ? "Recording paused" : "Recording"}</span>
            <span className="tabular-nums">
              {fmtDuration(elapsedSecs)}
              {maxSecs !== null && ` / ${fmtDuration(maxSecs)}`}
            </span>
            {/* Read out through the overlay's status region (a live region
              mounted with its text already in it is often not spoken). */}
            {endingSoon && <span className="text-xs font-bold text-error">Ending soon</span>}
          </span>

          {/* Voice is on by default, so this has to *say* so rather than being an
            icon the user has to interpret. Someone narrating a bug report needs
            to know they're being heard, and someone who didn't realise needs an
            obvious way out - a silent mic glyph gave them neither. */}
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            disabled={!micOn}
            title={
              !micOn
                ? "No mic - the recording has no voice"
                : muted
                  ? "Voice off - click to record narration again"
                  : "Voice on - click to mute"
            }
            aria-pressed={!muted && micOn}
            className={`flex h-8 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center gap-1.5 rounded-md px-2.5 text-xs focus-ring disabled:opacity-40 ${
              micOn && !muted
                ? "bg-interactive-hover text-emphasis active:opacity-80"
                : "text-muted hover:bg-interactive-hover hover:text-emphasis active:bg-interactive-hover active:text-emphasis"
            }`}
          >
            {micOn && !muted ? <Mic className="h-3.5 w-3.5" /> : <MicOff className="h-3.5 w-3.5" />}
            {micOn && !muted ? "Voice on" : "Voice off"}
          </button>

          <span aria-hidden="true" className="w-2 shrink-0 max-[37rem]:hidden" />

          {/* Hands-off is a tool like any other, and it's the default: the user is
            recording their app, not drawing on it, most of the time. */}
          <ToolButton
            label="Use the page"
            active={tool === null}
            onClick={() => {
              commitTyping();
              cancelDrawing();
              setTool(null);
            }}
          >
            <MousePointer2 className="h-4 w-4" />
          </ToolButton>

          {TOOLS.map(({ tool: t, label, Icon }) => (
            <ToolButton
              key={t}
              label={label}
              active={tool === t}
              onClick={() => {
                commitTyping();
                cancelDrawing();
                setTool(t);
              }}
            >
              <Icon className="h-4 w-4" />
            </ToolButton>
          ))}

          <button
            type="button"
            title={`Colour: ${colorName(color)}`}
            aria-label={`Colour: ${colorName(color)}`}
            onClick={() => setColor(nextColor)}
            className="flex h-8 w-8 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center justify-center rounded-full focus-ring hover:bg-interactive-hover active:bg-interactive-hover"
          >
            <span className="h-4 w-4 rounded-full border border-default" style={{ background: color }} />
          </button>

          <IconButton label="Undo last mark" disabled={onPage === 0} onClick={undo}>
            <Undo2 className="h-4 w-4" />
          </IconButton>
          <IconButton label="Clear all marks" disabled={onPage === 0} onClick={clearAll}>
            <Trash2 className="h-4 w-4" />
          </IconButton>

          <span aria-hidden="true" className="w-2 shrink-0 max-[37rem]:hidden" />

          {onPauseToggle && (
            <button
              type="button"
              onClick={onPauseToggle}
              aria-label={paused ? "Resume recording" : "Pause recording"}
              title={paused ? "Resume recording" : "Pause recording"}
              className="ml-1 flex min-h-[24px] min-w-[24px] pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center gap-1.5 rounded-md border border-default px-2.5 py-1 text-xs text-default focus-ring hover:bg-interactive-hover hover:text-emphasis active:bg-interactive-hover active:text-emphasis"
            >
              {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
              {paused ? "Resume" : "Pause"}
            </button>
          )}

          {onCancel && (
            <button
              ref={discardBtnRef}
              type="button"
              title="Discard recording"
              aria-label="Discard recording"
              onClick={requestDiscard}
              className="ml-1 flex min-h-[24px] min-w-[24px] pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center gap-1 rounded-md px-2 py-1 text-xs text-muted focus-ring hover:bg-interactive-hover hover:text-emphasis active:bg-interactive-hover active:text-emphasis"
            >
              <X className="h-3.5 w-3.5" />
              Discard
            </button>
          )}

          <button
            type="button"
            onClick={onStop}
            className="ml-1 flex min-h-[24px] min-w-[24px] pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center gap-1.5 rounded-md bg-brand px-3 py-1 text-xs font-bold text-on-brand focus-ring hover:bg-brand-hover active:bg-brand-hover"
          >
            <Square className="h-3 w-3" /> Stop
          </button>
        </div>
      </div>
    </EnsureDismissLayerProvider>
  );
}

function RecordToolDismissLayer({ active, onDismiss }: { active: boolean; onDismiss: () => void }) {
  useDismissLayer(active, onDismiss, 20);
  return null;
}

function ToolButton({
  label,
  active,
  onClick,
  children,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      onClick={onClick}
      className={`flex h-8 w-8 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center justify-center rounded-full focus-ring ${
        active
          ? "bg-brand text-on-brand active:bg-brand-hover"
          : "text-default hover:bg-interactive-hover hover:text-emphasis active:bg-interactive-hover active:text-emphasis"
      }`}
    >
      {children}
    </button>
  );
}

function IconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-8 w-8 pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] items-center justify-center rounded-full text-default focus-ring hover:bg-interactive-hover hover:text-emphasis active:bg-interactive-hover active:text-emphasis disabled:opacity-30 disabled:hover:bg-transparent disabled:active:bg-transparent"
    >
      {children}
    </button>
  );
}
