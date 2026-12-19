import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ImageOff } from "./icons.tsx";
import {
  boundsOf,
  hitTest,
  DEFAULT_COLOR,
  isDegenerate,
  nextColor,
  pixelateRegion,
  type Mark,
  type Tool,
} from "@tellfix/core";
import { EnsureDismissLayerProvider } from "../lib/dismiss-stack.tsx";
import { useDismissLayer } from "../lib/use-dismiss-layer.ts";
import { lockScroll } from "../lib/scroll-lock.ts";
import { isDragTool, nextMarkId, useDrawing } from "../lib/use-drawing.ts";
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
  /** Marks already drawn on this screenshot when re-editing from Composer. */
  initialMarks?: Mark[];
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
  initialMarks,
  onDone,
  onCancel,
}: MarkupOverlayProps) {
  const [tool, setTool] = useState<Tool>("box");
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [marks, setMarks] = useState<Mark[]>(() => initialMarks ?? []);
  const [past, setPast] = useState<Mark[][]>([]);
  const [future, setFuture] = useState<Mark[][]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [typing, setTyping] = useState<{ x: number; y: number; value: string } | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const blurCanvasRef = useRef<HTMLCanvasElement>(null);

  const hasInitialMarks = (initialMarks?.length ?? 0) > 0;
  const hasOpenText = !!typing?.value.trim();
  const dirty = hasInitialMarks ? past.length > 0 || hasOpenText : marks.length > 0 || hasOpenText;
  const confirming = confirmDiscard && dirty;

  const requestCancel = useCallback(() => {
    if (dirty) {
      setConfirmDiscard(true);
    } else {
      setTyping(null);
      onCancel();
    }
  }, [dirty, onCancel]);

  // Both updaters stay pure - React may call one more than once, and pushing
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

  const undo = useCallback(() => {
    const prev = past[past.length - 1];
    if (!prev) return;
    setPast(past.slice(0, -1));
    setFuture((f) => [...f, marks]);
    setMarks(prev);
    setSelected(null);
  }, [marks, past]);

  const redo = useCallback(() => {
    const next = future[future.length - 1];
    if (!next) return;
    setFuture(future.slice(0, -1));
    setPast((p) => [...p, marks]);
    setMarks(next);
    setSelected(null);
  }, [future, marks]);

  const removeSelected = useCallback(() => {
    if (!selected) return;
    commit(marks.filter((m) => m.id !== selected));
    setSelected(null);
  }, [commit, marks, selected]);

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
    if (mark) commit([...marks, mark]);
  }, [commit, marks, typedMark]);

  // The page under the frozen shot must not move while the user draws on it.
  useEffect(() => lockScroll(), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // While the text box is open every key belongs to it.
      if (typing) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
        return;
      }
      if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        removeSelected();
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key.toLowerCase() === "c") {
        e.preventDefault();
        setColor(nextColor);
        return;
      }
      const next = KEY_TO_TOOL[e.key.toLowerCase()];
      if (next) {
        e.preventDefault();
        setTool(next);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [redo, removeSelected, typing, undo]);

  // Committed marks accumulate here (unlike the recording overlay, where they
  // fade into the replay), so the hook hands each finished shape to the undo
  // stack rather than straight to the screen.
  const onDrawn = useCallback((m: Mark) => commit([...marks, m]), [commit, marks]);
  const { draft, begin, extend, finish } = useDrawing({ color, onCommit: onDrawn });

  const onPointerDown = (e: React.PointerEvent) => {
    if (confirmDiscard) setConfirmDiscard(false);
    // A click anywhere else closes an open text box rather than losing it.
    if (typing) {
      commitTyping();
      return;
    }
    if (tool === "select") {
      setSelected(hitTest(marks, { x: e.clientX, y: e.clientY }));
      return;
    }
    if (tool === "text") {
      setTyping({ x: e.clientX, y: e.clientY, value: "" });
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

  const cursor =
    tool === "select" ? "cursor-default" : tool === "text" ? "cursor-text" : "cursor-crosshair";

  return (
    <EnsureDismissLayerProvider>
      <MarkupDismissLayer
        onCancel={requestCancel}
        confirmDiscard={confirming}
        onKeepEditing={() => setConfirmDiscard(false)}
      />
      <div
        className={`fixed inset-0 z-[2147483647] touch-none select-none overflow-hidden ${cursor}`}
      onPointerDown={onPointerDown}
      onPointerMove={extend}
      onPointerUp={finish}
      onPointerCancel={finish}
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

      <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
        {/* Held apart from the draft on purpose: the committed layer keeps the
            same element identities across a stroke, so React skips it entirely
            and only the one shape being drawn re-renders per frame. */}
        {committed}
        {draft && <MarkShape mark={draft} blurLive={imgLoaded} />}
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

      {typing && (
        <MarkTextInput
          at={typing}
          color={color}
          onChange={(value) => setTyping({ ...typing, value })}
          onCommit={commitTyping}
          onCancel={() => {
            if (typing.value.trim()) setConfirmDiscard(true);
            else setTyping(null);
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
            role="region"
            aria-label="Discard confirmation"
            onPointerDown={(e) => e.stopPropagation()}
            className="pointer-events-auto flex items-center gap-3 rounded-xl border border-default bg-elevated px-3 py-1.5 shadow-3xl"
          >
            <span className="text-xs text-muted">Discard annotations?</span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setConfirmDiscard(false)}
                className="rounded-md border border-default bg-interactive px-2.5 py-1 text-xs text-default outline-none hover:bg-interactive-hover hover:text-emphasis focus-visible:ring-[3px] focus-visible:ring-focus"
              >
                Keep editing
              </button>
              <button
                type="button"
                onClick={() => {
                  setTyping(null);
                  setConfirmDiscard(false);
                  onCancel();
                }}
                className="rounded-md border border-error bg-error px-2.5 py-1 text-xs font-bold text-error outline-none hover:bg-error-hover focus-visible:ring-[3px] focus-visible:ring-error"
              >
                Discard
              </button>
            </div>
          </div>
        ) : capturePending ? (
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

      <MarkupToolbar
        tool={tool}
        color={color}
        canUndo={past.length > 0}
        canRedo={future.length > 0}
        canDelete={!!selected}
        onTool={(t) => {
          commitTyping();
          setTool(t);
          setSelected(null);
        }}
        onColor={setColor}
        onUndo={undo}
        onRedo={redo}
        onDelete={removeSelected}
        onCancel={requestCancel}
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

function MarkupDismissLayer({
  onCancel,
  confirmDiscard,
  onKeepEditing,
}: {
  onCancel: () => void;
  confirmDiscard: boolean;
  onKeepEditing: () => void;
}) {
  useDismissLayer(!confirmDiscard, onCancel, 10);
  useDismissLayer(confirmDiscard, onKeepEditing, 35);
  return null;
}
