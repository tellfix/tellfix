import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ImageOff } from "./icons.tsx";
import {
  boundsOf,
  hitTest,
  DEFAULT_COLOR,
  isDegenerate,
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
  hint = "This is a snapshot of the page. Mark what's wrong, or hit Next",
  onDone,
  onCancel,
}: MarkupOverlayProps) {
  const [tool, setTool] = useState<Tool>("box");
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [shortcutMode, setShortcutMode] = useShortcutMode();
  const [marks, setMarks] = useState<Mark[]>([]);
  const [past, setPast] = useState<Mark[][]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [focusedMarkId, setFocusedMarkId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useStatus();
  const [typing, setTyping] = useState<{ x: number; y: number; value: string } | null>(null);
  const [imgLoaded, setImgLoaded] = useState(false);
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

  // Both updaters stay pure - React may call one more than once, and pushing
  // history from inside `setMarks` would then record the same step twice and
  // cost the user a second press of undo to get back.
  const commit = useCallback(
    (next: Mark[]) => {
      setPast((p) => [...p, marks]);
      setMarks(next);
    },
    [marks],
  );

  const undo = useCallback(() => {
    const prev = past[past.length - 1];
    if (!prev) return;
    setPast(past.slice(0, -1));
    setMarks(prev);
    setSelected(null);
    // The mark whose button had focus may be the one undone: its button goes,
    // so focus goes back to the canvas rather than falling to the page.
    if (focusedMarkId && !prev.some((m) => m.id === focusedMarkId)) {
      setFocusedMarkId(null);
      surfaceRef.current?.focus();
    }
    setStatusMessage("Last mark undone.");
  }, [focusedMarkId, past, setStatusMessage]);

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

  const reticleActive =
    !typing && (tool === "box" || tool === "arrow" || tool === "text" || tool === "blur");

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

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // While the text box is open every key belongs to it.
      if (typing) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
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
  }, [removeSelected, selectTool, shortcutMode, typing, undo]);

  const onPointerDown = (e: React.PointerEvent) => {
    reticle.markPointerInteraction();
    // A click anywhere else closes an open text box rather than losing it.
    if (typing) {
      commitTyping();
      return;
    }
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

  const hasBlur = useMemo(
    () => marks.some((m) => m.kind === "blur") || draft?.kind === "blur",
    [marks, draft],
  );

  useEffect(() => {
    const img = imgRef.current;
    setImgLoaded(Boolean(screenshotUrl && img?.complete && img.naturalWidth > 0));
  }, [screenshotUrl]);

  useEffect(() => {
    if (!imgLoaded || !hasBlur) return;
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
  }, [imgLoaded, marks, draft, hasBlur]);

  const selectedBounds = useMemo(() => {
    const m = marks.find((x) => x.id === selected);
    return m ? boundsOf(m) : null;
  }, [marks, selected]);

  const focusedBounds = useMemo(() => {
    const m = marks.find((x) => x.id === focusedMarkId);
    return m ? boundsOf(m) : null;
  }, [marks, focusedMarkId]);

  const cursor =
    tool === "select" ? "cursor-default" : tool === "text" ? "cursor-text" : "cursor-crosshair";

  return (
    <EnsureDismissLayerProvider>
      <MarkupDismissLayer onCancel={onCancel} />
      <AnchorDismissLayer active={anchor !== null} onDismiss={cancelAnchor} />
      <div
        ref={surfaceRef}
        role="application"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- WCAG G202 keyboard-operable drawing surface
        tabIndex={0}
        aria-label={canvasAriaLabel(tool)}
        className={`fixed inset-0 z-[2147483647] touch-none select-none overflow-hidden focus:outline-none ${cursor}`}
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
        <KeyboardReticle
          position={reticle.position}
          visible={reticle.visible}
          anchor={anchor}
          color={color}
        />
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
          <rect
            x={selectedBounds.x - 4}
            y={selectedBounds.y - 4}
            width={selectedBounds.width + 8}
            height={selectedBounds.height + 8}
            fill="none"
            stroke="#ffffff"
            strokeWidth={1}
            strokeDasharray="4 3"
          />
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
                className="pointer-events-none absolute rounded-sm bg-transparent p-0 focus:outline-none focus:ring-2 focus:ring-focus"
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
        {capturePending ? (
          // Static words, not a spinner: nothing in the widget moves.
          <span className="rounded-md bg-elevated px-3 py-1 text-sm text-default">
            Freezing the page…
          </span>
        ) : captureFailed ? (
          <span className="flex items-center gap-2 rounded-md bg-elevated px-3 py-1 text-sm text-default">
            <ImageOff className="h-3.5 w-3.5" /> Couldn&apos;t grab the screenshot - your note
            still sends
          </span>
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
        canDelete={!!selected}
        shortcutMode={shortcutMode}
        onShortcutMode={setShortcutMode}
        onTool={(t) => {
          commitTyping();
          selectTool(t);
        }}
        onColor={setColor}
        onUndo={undo}
        onDelete={removeSelected}
        onCancel={onCancel}
        // The toolbar swallows its own pointerdowns, so pressing Next never
        // reaches the surface handler that closes the text box - the note
        // still being typed has to be folded in here or it's silently dropped.
        onDone={() => {
          const mark = typedMark();
          setTyping(null);
          onDone(mark ? [...marks, mark] : marks);
        }}
      />
      </div>
    </EnsureDismissLayerProvider>
  );
}

function MarkupDismissLayer({ onCancel }: { onCancel: () => void }) {
  useDismissLayer(true, onCancel, 10);
  return null;
}

function AnchorDismissLayer({ active, onDismiss }: { active: boolean; onDismiss: () => void }) {
  useDismissLayer(active, onDismiss, 25);
  return null;
}
