import { useCallback, useEffect, useRef, useState } from "react";
import {
  isDegenerate,
  normalizeBox,
  shouldKeepPoint,
  type Mark,
  type Point,
  type Tool,
} from "@tellfix/core";

/** Tools that are drawn by dragging. `select` and `text` are stateful in ways
 *  that belong to the surface using them, so they stay out of here. */
export type DragTool = "box" | "arrow" | "pen" | "blur";

export function isDragTool(t: string): t is DragTool {
  return t === "box" || t === "arrow" || t === "pen" || t === "blur";
}

/** Tools that can be placed by keyboard (start/end points via Enter/Space).
 *  Freehand `pen` stays pointer-only under WCAG 2.2 SC 2.1.1 path-dependent exception. */
export type KeyboardDrawTool = "box" | "arrow" | "blur";

export function isKeyboardDrawTool(t: string | null): t is KeyboardDrawTool {
  return t === "box" || t === "arrow" || t === "blur";
}

export const KEYBOARD_STEP = 16;
export const KEYBOARD_STEP_LARGE = 64;

const TOOL_LABELS: Record<KeyboardDrawTool, string> = {
  box: "Box",
  arrow: "Arrow",
  blur: "Blur",
};

function clampPoint(p: Point): Point {
  const width = typeof window !== "undefined" ? window.innerWidth || 1024 : 1024;
  const height = typeof window !== "undefined" ? window.innerHeight || 768 : 768;
  return {
    x: Math.min(Math.max(Math.round(p.x), 0), width),
    y: Math.min(Math.max(Math.round(p.y), 0), height),
  };
}

function defaultCursor(): Point {
  const width = typeof window !== "undefined" ? window.innerWidth || 1024 : 1024;
  const height = typeof window !== "undefined" ? window.innerHeight || 768 : 768;
  return { x: Math.round(width / 2), y: Math.round(height / 2) };
}

function makeShape(tool: KeyboardDrawTool, id: string, color: string, from: Point, to: Point): Mark {
  if (tool === "arrow") {
    return { kind: "arrow", id, color, x1: from.x, y1: from.y, x2: to.x, y2: to.y };
  }
  return { kind: tool, id, color, ...normalizeBox(from, to) };
}

export interface DrawingOptions {
  /** The colour new marks are drawn in. */
  color: string;
  /** A finished, non-degenerate mark, on pointer up or keyboard commit. */
  onCommit: (m: Mark) => void;
}

export interface KeyboardKeyCallbacks {
  /** Called when Enter or Space is pressed in `text` mode at the reticle. */
  onText?: (at: Point) => void;
}

/** Wire `begin` to the surface's pointerdown (with the armed tool), `extend`
 *  to pointermove and `finish` to pointerup and pointercancel. Coordinates
 *  are the events' `clientX`/`clientY`, so the surface should cover the
 *  viewport, as both of ours do. */
export interface Drawing {
  /** The mark being dragged or placed by keyboard, re-rendered at most once per frame for pointer drags. */
  draft: Mark | null;
  begin: (tool: DragTool, e: React.PointerEvent) => void;
  extend: (e: React.PointerEvent) => void;
  /** Ends the stroke. Given the event, only the pointer that began it can
   *  end it; called bare, it ends whatever is in progress. */
  finish: (e?: React.PointerEvent) => void;
  /** Current keyboard crosshair reticle position in viewport CSS pixels. */
  cursor: Point;
  /** Whether the keyboard crosshair reticle should be shown. */
  cursorVisible: boolean;
  /** Active keyboard anchor point when placing a two-point shape. */
  anchor: Point | null;
  /** Base arrow-key step size in CSS pixels (Shift multiplies to 64px). */
  step: number;
  /** Polite live-region status message for keyboard drawing actions. */
  announcement: string;
  /** Show the keyboard reticle (e.g. when the surface receives focus). */
  showCursor: () => void;
  /** Hide the keyboard reticle (e.g. when pointer drawing starts). */
  hideCursor: () => void;
  /** Cancel an in-progress keyboard shape anchor. */
  cancelKeyboard: () => void;
  /** Handle keyboard movement and placement on the focused annotation surface. */
  onKeyDown: (
    tool: Tool | null,
    e: React.KeyboardEvent,
    callbacks?: KeyboardKeyCallbacks,
  ) => boolean;
}

let seq = 0;
/** A fresh id for a mark, unique on this page. */
export const nextMarkId = () => `m${++seq}`;

/**
 * Drag-to-draw and keyboard annotation placement, shared by the two surfaces
 * that need it: the markup step and the annotations drawn during a recording.
 * Keeping it in one place is what stops the two from drifting into subtly
 * different feels.
 *
 * The stroke in progress is mutated on a ref and flushed to state once per
 * animation frame. A fast drag fires far more pointer events than the display
 * refreshes, and re-rendering per sample is exactly what makes a drawing
 * surface feel like it's lagging behind the cursor.
 *
 * One pointer draws. On a phone a second finger (or a palm) landing mid-stroke
 * would otherwise restart the mark where it touched, interleave its moves into
 * the stroke so the line zigzags between the two, and end it when it lifts.
 * The stroke belongs to the pointer that began it; the others are ignored.
 */
export function useDrawing({ color, onCommit }: DrawingOptions): Drawing {
  const [draft, setDraft] = useState<Mark | null>(null);
  const [cursor, setCursor] = useState<Point>(defaultCursor);
  const [cursorVisible, setCursorVisible] = useState(false);
  const [anchor, setAnchor] = useState<Point | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const live = useRef<Mark | null>(null);
  const origin = useRef<Point | null>(null);
  const cursorRef = useRef<Point>(cursor);
  const anchorRef = useRef<Point | null>(anchor);
  const keyboardToolRef = useRef<KeyboardDrawTool | null>(null);
  const keyboardMarkIdRef = useRef<string>("");
  /** The pointer drawing the stroke in progress, and its type. */
  const pointer = useRef<number | null>(null);
  const pointerType = useRef("");
  const frame = useRef(0);

  const schedule = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      setDraft(live.current ? { ...live.current } : null);
    });
  }, []);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const showCursor = useCallback(() => {
    setCursorVisible(true);
  }, []);

  const hideCursor = useCallback(() => {
    setCursorVisible(false);
  }, []);

  const cancelKeyboard = useCallback(() => {
    if (!anchorRef.current && !keyboardToolRef.current) return;
    anchorRef.current = null;
    keyboardToolRef.current = null;
    setAnchor(null);
    live.current = null;
    setDraft(null);
    setAnnouncement("Shape cancelled");
  }, []);

  const begin = useCallback(
    (tool: DragTool, e: React.PointerEvent) => {
      // Another pointer while a stroke is under way: a second finger, or a
      // palm resting while a pen draws. A browser picks a primary pointer per
      // type, so a new primary of the *same* type means the one drawing has
      // lifted, and its pointerup went missing: that one may start over, so
      // a lost event can't lock the surface.
      if (
        live.current &&
        e.pointerId !== pointer.current &&
        !(e.isPrimary && e.pointerType === pointerType.current)
      ) {
        return;
      }
      if (anchorRef.current) {
        anchorRef.current = null;
        keyboardToolRef.current = null;
        setAnchor(null);
      }
      setCursorVisible(false);
      pointer.current = e.pointerId;
      pointerType.current = e.pointerType;
      const p = { x: e.clientX, y: e.clientY };
      // Keeps a drag alive if the pointer leaves the window mid-stroke. Not
      // every pointer can be captured (synthetic events, some pens) and a
      // refusal only costs us the off-screen tail, so it must not throw.
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* draw without capture */
      }
      origin.current = p;
      live.current =
        tool === "box" || tool === "blur"
          ? { kind: tool, id: nextMarkId(), color, ...normalizeBox(p, p) }
          : tool === "arrow"
            ? { kind: "arrow", id: nextMarkId(), color, x1: p.x, y1: p.y, x2: p.x, y2: p.y }
            : { kind: "pen", id: nextMarkId(), color, points: [p] };
      schedule();
    },
    [color, schedule],
  );

  const extend = useCallback(
    (e: React.PointerEvent) => {
      const from = origin.current;
      const d = live.current;
      if (!from || !d || e.pointerId !== pointer.current) return;

      if (d.kind === "pen") {
        // Coalesced events are the samples the browser took between frames.
        // Reading them is what separates a smooth stroke from a polygon on a
        // fast drag - they cost nothing extra, we just have to ask.
        const samples = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
        for (const s of samples) {
          const p = { x: s.clientX, y: s.clientY };
          if (shouldKeepPoint(d.points[d.points.length - 1], p)) d.points.push(p);
        }
      } else {
        const p = { x: e.clientX, y: e.clientY };
        if (d.kind === "box" || d.kind === "blur") Object.assign(d, normalizeBox(from, p));
        else if (d.kind === "arrow") Object.assign(d, { x2: p.x, y2: p.y });
      }
      schedule();
    },
    [schedule],
  );

  const finish = useCallback(
    (e?: React.PointerEvent) => {
      if (e && live.current && e.pointerId !== pointer.current) return;
      pointer.current = null;
      origin.current = null;
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      const d = live.current;
      live.current = null;
      setDraft(null);
      if (d && !isDegenerate(d)) onCommit(d);
    },
    [onCommit],
  );

  const onKeyDown = useCallback(
    (tool: Tool | null, e: React.KeyboardEvent, callbacks?: KeyboardKeyCallbacks): boolean => {
      if (e.metaKey || e.ctrlKey || e.altKey) return false;
      const canUseCursor = tool === "text" || isKeyboardDrawTool(tool);
      if (!canUseCursor) return false;

      if (
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight"
      ) {
        e.preventDefault();
        const delta = e.shiftKey ? KEYBOARD_STEP_LARGE : KEYBOARD_STEP;
        const cur = cursorRef.current;
        const next = clampPoint({
          x: cur.x + (e.key === "ArrowRight" ? delta : e.key === "ArrowLeft" ? -delta : 0),
          y: cur.y + (e.key === "ArrowDown" ? delta : e.key === "ArrowUp" ? -delta : 0),
        });
        cursorRef.current = next;
        setCursor(next);
        setCursorVisible(true);
        if (anchorRef.current && keyboardToolRef.current) {
          const shape = makeShape(
            keyboardToolRef.current,
            keyboardMarkIdRef.current,
            color,
            anchorRef.current,
            next,
          );
          live.current = shape;
          setDraft(shape);
        }
        return true;
      }

      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setCursorVisible(true);
        if (tool === "text") {
          callbacks?.onText?.(cursorRef.current);
          return true;
        }
        if (isKeyboardDrawTool(tool)) {
          if (!anchorRef.current) {
            const start = cursorRef.current;
            const id = nextMarkId();
            anchorRef.current = start;
            keyboardToolRef.current = tool;
            keyboardMarkIdRef.current = id;
            setAnchor(start);
            const shape = makeShape(tool, id, color, start, start);
            live.current = shape;
            setDraft(shape);
            setAnnouncement(
              `${TOOL_LABELS[tool]} start set at ${start.x}, ${start.y}. Move with arrow keys and press Enter to finish.`,
            );
          } else {
            const start = anchorRef.current;
            const activeTool = keyboardToolRef.current ?? tool;
            const shape = makeShape(
              activeTool,
              keyboardMarkIdRef.current || nextMarkId(),
              color,
              start,
              cursorRef.current,
            );
            anchorRef.current = null;
            keyboardToolRef.current = null;
            setAnchor(null);
            live.current = null;
            setDraft(null);
            if (!isDegenerate(shape)) {
              onCommit(shape);
              setAnnouncement(`${TOOL_LABELS[activeTool]} added`);
            } else {
              setAnnouncement("Shape too small. Move with arrow keys before finishing.");
            }
          }
          return true;
        }
      }

      if (e.key === "Escape" && anchorRef.current) {
        e.preventDefault();
        e.stopPropagation();
        cancelKeyboard();
        return true;
      }

      return false;
    },
    [cancelKeyboard, color, onCommit],
  );

  return {
    draft,
    begin,
    extend,
    finish,
    cursor,
    cursorVisible,
    anchor,
    step: KEYBOARD_STEP,
    announcement,
    showCursor,
    hideCursor,
    cancelKeyboard,
    onKeyDown,
  };
}
