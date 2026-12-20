import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ImageOff } from "./icons.tsx";
import {
  boundsOf,
  hitTest,
  DEFAULT_COLOR,
  isDegenerate,
  isTyping,
  nextColor,
  pixelateRegion,
  shortcutEventKey,
  type Mark,
  type Tool,
} from "@tellfix/core";
import { EnsureDismissLayerProvider } from "../lib/dismiss-stack.tsx";
import { useDismissLayer } from "../lib/use-dismiss-layer.ts";
import { lockScroll } from "../lib/scroll-lock.ts";
import { useShortcutMode } from "../lib/shortcut-mode.ts";
import { isDragTool, isTwoPointTool, nextMarkId, useDrawing, type TwoPointTool } from "../lib/use-drawing.ts";
import { useKeyboardReticle } from "../lib/use-keyboard-reticle.ts";
import { describeMark } from "../lib/mark-label.ts";
import { useStatus } from "../lib/use-status.ts";
import { KeyboardReticle } from "./KeyboardReticle.tsx";
import { useLiveAnnouncer } from "../lib/live-announcer-context.ts";
import { MarkShape, MarkTextInput } from "./MarkShape.tsx";
import { MarkupToolbar } from "./MarkupToolbar.tsx";

const KEY_TO_TOOL: Record<string, Tool> = {
  v: "select",
  r: "box",
  a: "arrow",
  p: "pen",
  t: "text",
  b: "blur",
};

function canvasAriaLabel(tool: Tool): string {
  switch (tool) {
    case "box":
      return "Markup canvas, Box tool. Use arrow keys to move reticle, Enter or Space to place corners, Escape to cancel.";
    case "arrow":
      return "Markup canvas, Arrow tool. Use arrow keys to move reticle, Enter or Space to place endpoints, Escape to cancel.";
    case "text":
      return "Markup canvas, Text tool. Use arrow keys to move reticle, Enter or Space to place text note.";
    case "blur":
      return "Markup canvas, Blur tool. Use arrow keys to move reticle, Enter or Space to place corners, Escape to cancel.";
    case "pen":
      return "Markup canvas, Draw tool.";
    case "select":
      return "Markup canvas, Select tool. Tab to focus marks, Enter or Space to select, Delete to remove.";
  }
}

function anchorStatusMessage(tool: TwoPointTool): string {
  if (tool === "arrow") {
    return "Arrow start point set. Move to endpoint and click or press Enter to finish, or Escape to cancel.";
  }
  const name = tool === "blur" ? "Blur" : "Box";
  return `${name} start point set. Move to opposite corner and click or press Enter to finish, or Escape to cancel.`;
}

export interface MarkupOverlayProps {
  /** The frozen page, once rasterised, shown full-viewport. Until then the
   *  live page shows through, dimmed. Any image works; marks are in viewport
   *  CSS pixels over it. */
  screenshotUrl?: string;
  /** The screenshot is still rasterising. Drawing doesn't wait for it. */
  capturePending?: boolean;
  /** The screenshot could not be taken. */
  captureFailed?: boolean;
  /** Marks already drawn on this screenshot, when returning to re-edit them. */
  initialMarks?: Mark[];
  /** Retry capturing the page when `captureFailed` is true. */
  onRetryCapture?: () => void;
  /** What the line above the toolbar says once the screenshot is up. */
  hint?: string;
  /** Next: every mark drawn, including a note still being typed. */
  onDone: (marks: Mark[]) => void;
  /** Cancel or Escape. */
  onCancel: () => void;
}

/**
 * The markup step: the page is frozen and the end-user draws on it - boxes,
 * arrows, freehand, text - before saying what's wrong.
 *
 * The screenshot is already rasterising when this mounts, so the marks are held
 * as vectors here and baked onto the shot on the way out. Drawing never waits
 * on the capture, and everything stays undoable right up to Done.
 */
export function MarkupOverlay({
  screenshotUrl,
  capturePending = false,
  captureFailed = false,
  initialMarks,
  onRetryCapture,
  hint = "This is a snapshot of the page. Mark what's wrong, or hit Next",
  onDone,
  onCancel,
}: MarkupOverlayProps) {
  const [tool, setTool] = useState<Tool>("box");
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [shortcutMode, setShortcutMode] = useShortcutMode();
  const [marks, setMarks] = useState<Mark[]>(() => initialMarks ?? []);
  const [past, setPast] = useState<Mark[][]>([]);
  const [future, setFuture] = useState<Mark[][]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [focusedMarkId, setFocusedMarkId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useStatus();
  const { announce, hasProvider } = useLiveAnnouncer();
  const [typing, setTyping] = useState<{ x: number; y: number; value: string } | null>(null);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const surfaceRef = useRef<HTMLDivElement>(null);
  /** Whether the open text box was placed from the keyboard reticle. */
  const typedByKeyboard = useRef(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const blurCanvasRef = useRef<HTMLCanvasElement>(null);

  const labeledMarks = useMemo(() => {
    const counts: Record<Mark["kind"], number> = {
      box: 0,
      arrow: 0,
      pen: 0,
      text: 0,
      blur: 0,
    };
    return marks.map((mark) => {
      counts[mark.kind] += 1;
      return { mark, label: describeMark(mark, counts[mark.kind]) };
    });
  }, [marks]);

  // Updaters stay pure - React may call one more than once, and pushing
  // history from inside `setMarks` would then record the same step twice and
  // cost the user a second press of undo to get back.
  const commit = useCallback(
    (next: Mark[]) => {
      setPast((p) => [...p, marks]);
      setFuture([]);
      setMarks(next);
    },
    [marks],
  );

  /** Undo and redo both swap the marks for a step off one stack. The mark
   *  whose button had focus may be gone in that step: its button goes, so
   *  focus goes back to the canvas rather than falling to the page. */
  const restore = useCallback(
    (next: Mark[]) => {
      setMarks(next);
      setSelected(null);
      if (focusedMarkId && !next.some((m) => m.id === focusedMarkId)) {
        setFocusedMarkId(null);
        surfaceRef.current?.focus();
      }
    },
    [focusedMarkId],
  );

  const undo = useCallback(() => {
    const prev = past[past.length - 1];
    if (!prev) return;
    setPast(past.slice(0, -1));
    setFuture((f) => [...f, marks]);
    restore(prev);
    setStatusMessage("Last mark undone.");
  }, [marks, past, restore, setStatusMessage]);

  const redo = useCallback(() => {
    const next = future[future.length - 1];
    if (!next) return;
    setFuture(future.slice(0, -1));
    setPast((p) => [...p, marks]);
    restore(next);
    setStatusMessage("Mark redone.");
  }, [future, marks, restore, setStatusMessage]);

  const removeSelected = useCallback(() => {
    if (!selected) return;
    const removed = labeledMarks.find((entry) => entry.mark.id === selected);
    const wasFocused = focusedMarkId === selected;
    commit(marks.filter((m) => m.id !== selected));
    setSelected(null);
    setFocusedMarkId(null);
    setStatusMessage(removed ? `${removed.label} deleted.` : "Mark deleted.");
    if (wasFocused) surfaceRef.current?.focus();
  }, [commit, focusedMarkId, labeledMarks, marks, selected, setStatusMessage]);

  /** The note still open in the text box, as a mark - null if there's nothing
   *  in it worth keeping. */
  const typedMark = useCallback((): Mark | null => {
    if (!typing) return null;
    const mark: Mark = {
      kind: "text",
      id: nextMarkId(),
      color,
      x: typing.x,
      y: typing.y,
      text: typing.value,
    };
    return isDegenerate(mark) ? null : mark;
  }, [color, typing]);

  const commitTyping = useCallback(() => {
    const mark = typedMark();
    setTyping(null);
    if (mark) {
      commit([...marks, mark]);
      setStatusMessage(`${describeMark(mark, 1)} added.`);
    }
  }, [commit, marks, setStatusMessage, typedMark]);

  // Committed marks accumulate here (unlike the recording overlay, where they
  // fade into the replay), so the hook hands each finished shape to the undo
  // stack rather than straight to the screen.
  const onDrawn = useCallback(
    (m: Mark) => {
      const sameKindCount = marks.filter((existing) => existing.kind === m.kind).length + 1;
      commit([...marks, m]);
      setStatusMessage(`${describeMark(m, sameKindCount)} created.`);
    },
    [commit, marks, setStatusMessage],
  );

  const onAnchor = useCallback(
    (_point: { x: number; y: number }, t: TwoPointTool) => {
      setStatusMessage(anchorStatusMessage(t));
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
  } = useDrawing({ color, onCommit: onDrawn, onAnchor });

  const cancelAnchor = useCallback(() => {
    cancelDrawing();
    setStatusMessage("Placement cancelled.");
  }, [cancelDrawing, setStatusMessage]);

  const selectTool = useCallback(
    (next: Tool) => {
      cancelDrawing();
      setTool(next);
      setSelected(null);
    },
    [cancelDrawing],
  );

  // No new marks once the screenshot has failed: there's nothing to draw on.
  // A stroke or note already under way still finishes.
  const reticleActive =
    !typing && !captureFailed && (tool === "box" || tool === "arrow" || tool === "text" || tool === "blur");

  const handleReticleActivate = useCallback(
    (point: { x: number; y: number }) => {
      if (typing) return;
      if (tool === "text") {
        typedByKeyboard.current = true;
        setTyping({ x: point.x, y: point.y, value: "" });
        setStatusMessage("Text input opened.");
        return;
      }
      if (isTwoPointTool(tool)) {
        setSelected(null);
        placePoint(tool, point);
      }
    },
    [placePoint, setStatusMessage, tool, typing],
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

  // The page under the frozen shot must not move while the user draws on it.
  useEffect(() => lockScroll(), []);

  // A first point placed while the capture was pending would otherwise wait
  // for a second click the surface no longer takes.
  useEffect(() => {
    if (captureFailed && anchor) cancelDrawing();
  }, [anchor, captureFailed, cancelDrawing]);

  useEffect(() => {
    if (capturePending) announce("Freezing the page...", "polite");
  }, [capturePending, announce]);

  useEffect(() => {
    if (captureFailed) announce("Couldn't grab the screenshot", "assertive");
  }, [captureFailed, announce]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // While the text box is open every key belongs to it, as do keys typed
      // into any other field; once the capture has failed, the drawing and
      // history keys are off with their buttons.
      if (typing || captureFailed || isTyping(e)) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        removeSelected();
        return;
      }
      const key = shortcutEventKey(e, shortcutMode);
      if (!key) return;
      if (key === "c") {
        e.preventDefault();
        setColor(nextColor);
        return;
      }
      const next = KEY_TO_TOOL[key];
      if (next) {
        e.preventDefault();
        selectTool(next);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [captureFailed, redo, removeSelected, selectTool, shortcutMode, typing, undo]);

  const onPointerDown = (e: React.PointerEvent) => {
    reticle.markPointerInteraction();
    // Back on the canvas: the user chose to keep going.
    setConfirmDiscard(false);
    // A click anywhere else closes an open text box rather than losing it.
    if (typing) {
      commitTyping();
      return;
    }
    if (captureFailed) return;
    if (tool === "select") {
      const hit = hitTest(marks, { x: e.clientX, y: e.clientY });
      setSelected(hit);
      if (hit) {
        const hitLabel = labeledMarks.find((entry) => entry.mark.id === hit)?.label;
        if (hitLabel) {
          setStatusMessage(`${hitLabel} selected. Press Delete or Backspace to remove.`);
        }
      }
      return;
    }
    if (tool === "text") {
      typedByKeyboard.current = false;
      setTyping({ x: e.clientX, y: e.clientY, value: "" });
      setStatusMessage("Text input opened.");
      return;
    }
    if (isDragTool(tool)) {
      setSelected(null);
      begin(tool, e);
    }
  };

  const committed = useMemo(
    () => marks.map((m) => <MarkShape key={m.id} mark={m} blurLive={imgLoaded} />),
    [marks, imgLoaded],
  );

  const hasBlur = useMemo(() => marks.some((m) => m.kind === "blur") || draft?.kind === "blur", [marks, draft]);

  useEffect(() => {
    const img = imgRef.current;
    setImgLoaded(Boolean(screenshotUrl && img?.complete && img.naturalWidth > 0));
  }, [screenshotUrl]);

  /** Pixelates every blur mark onto the canvas, sized to the shot as it is
   *  laid out now. Read through a ref by the resize listeners, so they are
   *  set up once per canvas rather than on every frame of a drag. */
  const drawBlur = useCallback(() => {
    const img = imgRef.current;
    const canvas = blurCanvasRef.current;
    if (!img || !canvas) return;
    const rect = img.getBoundingClientRect();
    const width = Math.round(rect.width) || window.innerWidth;
    const height = Math.round(rect.height) || window.innerHeight;
    if (width <= 0 || height <= 0) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    const viewport = { width, height };
    for (const m of marks) {
      if (m.kind === "blur") pixelateRegion(ctx, img, m, viewport);
    }
    if (draft?.kind === "blur") pixelateRegion(ctx, img, draft, viewport);
  }, [marks, draft]);
  const drawBlurRef = useRef(drawBlur);

  useEffect(() => {
    drawBlurRef.current = drawBlur;
    if (imgLoaded && hasBlur) drawBlur();
  }, [drawBlur, imgLoaded, hasBlur]);

  // The canvas is sized in CSS pixels at draw time; a resize or zoom changes
  // that without a new mark, so redraw then too.
  useEffect(() => {
    if (!imgLoaded || !hasBlur) return;
    const img = imgRef.current;
    if (!img) return;
    const redraw = () => drawBlurRef.current();
    window.addEventListener("resize", redraw);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(redraw) : null;
    observer?.observe(img);
    return () => {
      window.removeEventListener("resize", redraw);
      observer?.disconnect();
    };
  }, [imgLoaded, hasBlur]);

  const selectedBounds = useMemo(() => {
    const m = marks.find((x) => x.id === selected);
    return m ? boundsOf(m) : null;
  }, [marks, selected]);

  const focusedBounds = useMemo(() => {
    const m = marks.find((x) => x.id === focusedMarkId);
    return m ? boundsOf(m) : null;
  }, [marks, focusedMarkId]);

  // The toolbar swallows its own pointerdowns, so pressing Next never reaches
  // the surface handler that closes the text box - the note still being typed
  // has to be folded in here or it's silently dropped. The marks go on even
  // without a screenshot: they are still the report's region.
  const done = () => {
    const mark = typedMark();
    setTyping(null);
    onDone(mark ? [...marks, mark] : marks);
  };

  // Cancel, or Escape on the canvas, with marks drawn asks first: one stray
  // key shouldn't cost the user everything they drew. With nothing drawn it
  // closes at once, as before.
  const dirty = marks.length > 0 || !!typing?.value.trim();
  const confirming = confirmDiscard && dirty;
  const requestCancel = useCallback(() => {
    if (dirty) setConfirmDiscard(true);
    else onCancel();
  }, [dirty, onCancel]);
  // Focus goes back to the canvas, unless a note is still open: the user
  // goes on typing it from there.
  const noteOpen = typing !== null;
  const keepEditing = useCallback(() => {
    setConfirmDiscard(false);
    if (!noteOpen) surfaceRef.current?.focus();
  }, [noteOpen]);

  const cursor =
    captureFailed || tool === "select" ? "cursor-default" : tool === "text" ? "cursor-text" : "cursor-crosshair";

  return (
    <EnsureDismissLayerProvider>
      <MarkupDismissLayer onCancel={requestCancel} />
      <ConfirmDismissLayer active={confirming} onDismiss={keepEditing} />
      <AnchorDismissLayer active={anchor !== null} onDismiss={cancelAnchor} />
      <div
        ref={surfaceRef}
        role="application"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- WCAG G202 keyboard-operable drawing surface
        tabIndex={0}
        aria-label={canvasAriaLabel(tool)}
        className={`fixed inset-0 z-[2147483647] touch-none select-none overflow-hidden focus-ring-none ${cursor}`}
        onFocus={reticle.onFocus}
        onBlur={reticle.onBlur}
        onKeyDown={reticle.onKeyDown}
        onPointerDown={onPointerDown}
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
        {screenshotUrl ? (
          <img
            ref={imgRef}
            src={screenshotUrl}
            alt=""
            aria-hidden="true"
            draggable={false}
            onLoad={(e) => {
              if (e.currentTarget.naturalWidth > 0) setImgLoaded(true);
            }}
            className="absolute inset-0 h-full w-full"
          />
        ) : (
          // Until the freeze lands the live page shows through, dimmed - the user
          // can already start drawing and the marks land in the same coordinates.
          <div className="absolute inset-0 bg-black/30" />
        )}

        {screenshotUrl && imgLoaded && hasBlur && (
          <canvas
            ref={blurCanvasRef}
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full"
          />
        )}

        {/* Hidden from assistive tech: the mark buttons below name each mark. */}
        <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
          {/* Held apart from the draft on purpose: the committed layer keeps the
            same element identities across a stroke, so React skips it entirely
            and only the one shape being drawn re-renders per frame. */}
          {committed}
          {draft && <MarkShape mark={draft} blurLive={imgLoaded} />}
          <KeyboardReticle position={reticle.position} visible={reticle.visible} anchor={anchor} color={color} />
          {focusedBounds && (
            <g data-tellfix-focus-ring="true" aria-hidden="true">
              <rect
                x={focusedBounds.x - 6}
                y={focusedBounds.y - 6}
                width={focusedBounds.width + 12}
                height={focusedBounds.height + 12}
                fill="none"
                stroke="#000000"
                strokeWidth={4}
              />
              <rect
                x={focusedBounds.x - 6}
                y={focusedBounds.y - 6}
                width={focusedBounds.width + 12}
                height={focusedBounds.height + 12}
                fill="none"
                stroke="#ffffff"
                strokeWidth={2}
              />
            </g>
          )}
          {selectedBounds && (
            // A dark band under the white dashes, so the outline reads on a
            // light screenshot as well as a dark one.
            <g data-selection-outline="true">
              <rect
                x={selectedBounds.x - 4}
                y={selectedBounds.y - 4}
                width={selectedBounds.width + 8}
                height={selectedBounds.height + 8}
                fill="none"
                stroke="rgba(0, 0, 0, 0.75)"
                strokeWidth={3}
              />
              <rect
                x={selectedBounds.x - 4}
                y={selectedBounds.y - 4}
                width={selectedBounds.width + 8}
                height={selectedBounds.height + 8}
                fill="none"
                stroke="#ffffff"
                strokeWidth={1.5}
                strokeDasharray="4 3"
              />
            </g>
          )}
        </svg>

        {labeledMarks.length > 0 && (
          <div role="group" aria-label="Committed marks" className="pointer-events-none absolute inset-0">
            {labeledMarks.map(({ mark, label }) => {
              const b = boundsOf(mark);
              const isSelected = selected === mark.id;
              return (
                <button
                  key={mark.id}
                  type="button"
                  aria-label={label}
                  aria-pressed={isSelected}
                  onFocus={() => setFocusedMarkId(mark.id)}
                  onBlur={() => setFocusedMarkId((curr) => (curr === mark.id ? null : curr))}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isSelected) {
                      setSelected(null);
                      setStatusMessage(`${label} deselected.`);
                    } else {
                      setSelected(mark.id);
                      setStatusMessage(`${label} selected. Press Delete or Backspace to remove.`);
                    }
                  }}
                  className="pointer-events-none absolute rounded-sm bg-transparent p-0 focus-ring [--focus-ring-width:2px]"
                  style={{
                    left: Math.max(0, b.x - 4),
                    top: Math.max(0, b.y - 4),
                    width: Math.max(16, b.width + 8),
                    height: Math.max(16, b.height + 8),
                  }}
                />
              );
            })}
          </div>
        )}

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

        {/* Stacked just above the toolbar, not at the top of the viewport (#62):
          the top of the page is the header, nav and hero - very often the exact
          thing the user opened the widget to report - and a label sitting over it
          hides what they came to mark up. `bottom-24` clears the toolbar, whose
          height is fixed by its `h-9` controls. Under 32rem the toolbar wraps
          into two rows (see MarkupToolbar), so the label climbs by one row and its gap: 8.875rem.
          Squared off, not a pill, and at body size: it is the one sentence on
          this screen. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-[calc(6rem+env(safe-area-inset-bottom,0px))] flex justify-center max-[32rem]:bottom-[calc(8.875rem+env(safe-area-inset-bottom,0px))]">
          {confirming ? (
            <div
              role="alertdialog"
              aria-label="Discard your marks?"
              onPointerDown={(e) => e.stopPropagation()}
              className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 rounded-md border border-default bg-elevated px-3 py-2 text-xs text-default shadow-3xl max-[32rem]:max-w-[calc(100%-1rem)]"
            >
              <span className="text-sm text-default">Discard your marks?</span>
              <button
                type="button"
                autoFocus
                onClick={keepEditing}
                className="rounded-md border border-default bg-interactive px-3 py-1.5 text-xs text-default focus-ring hover:bg-interactive-hover hover:text-emphasis"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmDiscard(false);
                  setTyping(null);
                  onCancel();
                }}
                className="rounded-md bg-brand px-3 py-1.5 text-xs font-bold text-on-brand focus-ring hover:bg-brand-hover"
              >
                Discard
              </button>
            </div>
          ) : capturePending ? (
            // Static words, not a spinner: nothing in the widget moves.
            <span className="rounded-md bg-elevated px-3 py-1 text-sm text-default">Freezing the page…</span>
          ) : captureFailed ? (
            <div
              role={hasProvider ? undefined : "alert"}
              aria-live={hasProvider ? undefined : "assertive"}
              onPointerDown={(e) => e.stopPropagation()}
              className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 rounded-md border border-default bg-elevated px-3 py-2 text-xs text-default shadow-3xl max-[32rem]:max-w-[calc(100%-1rem)]"
            >
              <ImageOff className="h-4 w-4 shrink-0 text-muted" />
              <span className="text-xs text-default">Couldn&apos;t grab the screenshot</span>
              {onRetryCapture && (
                <button
                  type="button"
                  onClick={onRetryCapture}
                  className="rounded-md bg-brand px-3 py-1.5 text-xs font-bold text-on-brand focus-ring hover:bg-brand-hover"
                >
                  Retry capture
                </button>
              )}
              <button
                type="button"
                onClick={done}
                className="rounded-md border border-default bg-interactive px-3 py-1.5 text-xs text-default focus-ring hover:bg-interactive-hover hover:text-emphasis"
              >
                Continue without screenshot
              </button>
            </div>
          ) : (
            // Say plainly that this is a picture: people otherwise try to click
            // the page, which Record is for.
            <span className="rounded-md bg-elevated px-3 py-1 text-sm text-default">{hint}</span>
          )}
        </div>

        {/* What just happened, for screen readers. The hint above stays as it is
          for everyone else: the anchor square and the marks show it. */}
        <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {statusMessage}
        </span>

        <MarkupToolbar
          tool={tool}
          color={color}
          canUndo={past.length > 0}
          canRedo={future.length > 0}
          canDelete={!!selected}
          shortcutMode={shortcutMode}
          onShortcutMode={setShortcutMode}
          disabled={captureFailed}
          onTool={(t) => {
            commitTyping();
            selectTool(t);
          }}
          onColor={setColor}
          onUndo={undo}
          onRedo={redo}
          onDelete={removeSelected}
          onCancel={requestCancel}
          onDone={done}
        />
      </div>
    </EnsureDismissLayerProvider>
  );
}

function MarkupDismissLayer({ onCancel }: { onCancel: () => void }) {
  useDismissLayer(true, onCancel, 10);
  return null;
}

/** Above the canvas, the anchor and the text box: Escape at the question
 *  keeps editing. */
function ConfirmDismissLayer({ active, onDismiss }: { active: boolean; onDismiss: () => void }) {
  useDismissLayer(active, onDismiss, 35);
  return null;
}

function AnchorDismissLayer({ active, onDismiss }: { active: boolean; onDismiss: () => void }) {
  useDismissLayer(active, onDismiss, 25);
  return null;
}
