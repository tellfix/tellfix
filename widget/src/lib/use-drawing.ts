import { useCallback, useEffect, useRef, useState } from "react";
import { isDegenerate, normalizeBox, shouldKeepPoint, type Mark, type Point } from "@tellfix/core";

/** Tools that are drawn by dragging. `select` and `text` are stateful in ways
 *  that belong to the surface using them, so they stay out of here. */
export type DragTool = "box" | "arrow" | "pen" | "blur";

/** Tools that can also be placed with two discrete points (clicks or keyboard
 *  reticle presses) without holding a pointer button down. Freehand `pen`
 *  depends on the movement path and remains drag-only. */
export type TwoPointTool = Exclude<DragTool, "pen">;

export function isDragTool(t: string): t is DragTool {
  return t === "box" || t === "arrow" || t === "pen" || t === "blur";
}

export function isTwoPointTool(t: string): t is TwoPointTool {
  return t === "box" || t === "arrow" || t === "blur";
}

export interface DrawingOptions {
  /** The colour new marks are drawn in. */
  color: string;
  /** A finished, non-degenerate mark, on pointer up or second point. */
  onCommit: (m: Mark) => void;
  /** Called when two-point placement anchors its first point. */
  onAnchor?: (point: Point, tool: TwoPointTool) => void;
  /** Convert pointer client coordinates to surface coordinates. Defaults to `{ x: e.clientX, y: e.clientY }`. */
  toPoint?: (e: { clientX: number; clientY: number }) => Point;
}

/** Wire `begin` to the surface's pointerdown (with the armed tool), `extend`
 *  to pointermove and `finish` to pointerup and pointercancel. Coordinates
 *  are the events' `clientX`/`clientY`, so the surface should cover the
 *  viewport, as both of ours do. */
export interface Drawing {
  /** The mark being dragged or previewed, re-rendered at most once per frame. */
  draft: Mark | null;
  /** The anchored first point when in two-point placement mode, or null. */
  anchor: Point | null;
  begin: (tool: DragTool, e: React.PointerEvent) => void;
  extend: (e: React.PointerEvent) => void;
  /** Ends the stroke. Given the event, only the pointer that began it can
   *  end it; called bare, it ends whatever is in progress. */
  finish: (e?: React.PointerEvent) => void;
  /** Place a point for a two-point tool (keyboard or single-pointer). First
   *  call anchors the start point; second call commits if non-degenerate. */
  placePoint: (tool: TwoPointTool, point: Point) => "anchored" | "committed" | "degenerate";
  /** Update the live draft preview from the active anchor to `point`. */
  previewTo: (point: Point) => void;
  /** Discard any in-progress stroke or pending two-point anchor. */
  cancel: () => void;
}

let seq = 0;
/** A fresh id for a mark, unique on this page. */
export const nextMarkId = () => `m${++seq}`;

function createDraft(tool: DragTool, color: string, p: Point): Mark {
  if (tool === "box" || tool === "blur") {
    return { kind: tool, id: nextMarkId(), color, ...normalizeBox(p, p) };
  }
  if (tool === "arrow") {
    return { kind: "arrow", id: nextMarkId(), color, x1: p.x, y1: p.y, x2: p.x, y2: p.y };
  }
  return { kind: "pen", id: nextMarkId(), color, points: [p] };
}

function updateTwoPointDraft(draft: Mark, from: Point, to: Point): void {
  if (draft.kind === "box" || draft.kind === "blur") {
    Object.assign(draft, normalizeBox(from, to));
  } else if (draft.kind === "arrow") {
    Object.assign(draft, { x2: to.x, y2: to.y });
  }
}

/**
 * Drag-to-draw and two-point placement, shared by the two surfaces that need
 * it: the markup step and the annotations drawn during a recording. Keeping it
 * in one place is what stops the two from drifting into subtly different feels.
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
 *
 * For two-point tools (`box`, `arrow`, `blur`), releasing a click without
 * dragging past the minimum threshold keeps the start point anchored so the
 * user can move the pointer without holding a button and click a second time
 * to commit the shape. A drag while a point is anchored still draws on its
 * own and drops the anchor, so a stray click can't hijack the next stroke.
 */
const defaultToPoint = (e: { clientX: number; clientY: number }): Point => ({ x: e.clientX, y: e.clientY });

export function useDrawing({ color, onCommit, onAnchor, toPoint = defaultToPoint }: DrawingOptions): Drawing {
  const [draft, setDraft] = useState<Mark | null>(null);
  const [anchor, setAnchor] = useState<Point | null>(null);
  const live = useRef<Mark | null>(null);
  const origin = useRef<Point | null>(null);
  /** True while a pointer button is held down for a drag gesture. */
  const dragging = useRef(false);
  /** True while a two-point tool is waiting for its second endpoint. */
  const anchored = useRef(false);
  /** The anchor and its preview while the press that may finish it is down:
   *  a click there finishes the shape, a drag replaces it. */
  const pending = useRef<{ from: Point; mark: Mark } | null>(null);
  /** The pointer drawing the stroke in progress, and its type. */
  const pointer = useRef<number | null>(null);
  const pointerType = useRef("");
  const frame = useRef(0);

  const schedule = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      // Until the press that may finish an anchored shape becomes a drag, the
      // anchored preview stays on screen rather than a dot at the press.
      const p = pending.current;
      const d = p && (!live.current || isDegenerate(live.current)) ? p.mark : live.current;
      setDraft(d ? { ...d } : null);
    });
  }, []);

  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const clear = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    pointer.current = null;
    origin.current = null;
    live.current = null;
    pending.current = null;
    dragging.current = false;
    anchored.current = false;
    setAnchor(null);
    setDraft(null);
  }, []);

  const begin = useCallback(
    (tool: DragTool, e: React.PointerEvent) => {
      const p = toPoint(e);

      // A press while a point is anchored: held as pending until it's known
      // whether this is the click that finishes the shape or a new drag.
      let prior: { from: Point; mark: Mark } | null = null;
      if (anchored.current && origin.current && live.current) {
        if (isTwoPointTool(tool) && live.current.kind === tool) {
          prior = { from: origin.current, mark: live.current };
          updateTwoPointDraft(prior.mark, prior.from, p);
        }
        clear();
      }

      // Another pointer while a stroke is under way: a second finger, or a
      // palm resting while a pen draws. A browser picks a primary pointer per
      // type, so a new primary of the *same* type means the one drawing has
      // lifted, and its pointerup went missing: that one may start over, so
      // a lost event can't lock the surface.
      if (
        dragging.current &&
        live.current &&
        e.pointerId !== pointer.current &&
        !(e.isPrimary && e.pointerType === pointerType.current)
      ) {
        return;
      }
      pointer.current = e.pointerId;
      pointerType.current = e.pointerType;
      dragging.current = true;
      anchored.current = false;
      pending.current = prior;
      if (prior) {
        setAnchor(prior.from);
        setDraft({ ...prior.mark });
      }
      // Keeps a drag alive if the pointer leaves the window mid-stroke. Not
      // every pointer can be captured (synthetic events, some pens) and a
      // refusal only costs us the off-screen tail, so it must not throw.
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* draw without capture */
      }
      origin.current = p;
      live.current = createDraft(tool, color, p);
      schedule();
    },
    [clear, color, schedule, toPoint],
  );

  const extend = useCallback(
    (e: React.PointerEvent) => {
      const from = origin.current;
      const d = live.current;
      if (!from || !d) return;

      if (anchored.current) {
        updateTwoPointDraft(d, from, toPoint(e));
        schedule();
        return;
      }

      if (!dragging.current || e.pointerId !== pointer.current) return;

      if (d.kind === "pen") {
        // Coalesced events are the samples the browser took between frames.
        // Reading them is what separates a smooth stroke from a polygon on a
        // fast drag - they cost nothing extra, we just have to ask.
        const samples = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
        for (const s of samples) {
          const p = toPoint(s);
          if (shouldKeepPoint(d.points[d.points.length - 1], p)) d.points.push(p);
        }
      } else {
        updateTwoPointDraft(d, from, toPoint(e));
      }
      const p = pending.current;
      if (p) {
        if (isDegenerate(d)) {
          updateTwoPointDraft(p.mark, p.from, toPoint(e));
        } else {
          // It's a drag: it draws on its own, and the anchor goes.
          pending.current = null;
          setAnchor(null);
        }
      }
      schedule();
    },
    [schedule, toPoint],
  );

  const finish = useCallback(
    (e?: React.PointerEvent) => {
      if (!dragging.current) return;
      if (e && live.current && e.pointerId !== pointer.current) return;

      const d = live.current;
      const from = origin.current;
      const cancelled = e?.type === "pointercancel";
      const prior = pending.current;
      pending.current = null;

      if (e) {
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          /* ignore when capture was not held */
        }
      }

      dragging.current = false;
      pointer.current = null;
      cancelAnimationFrame(frame.current);
      frame.current = 0;

      if (d && isDegenerate(d)) {
        // A click with a point already anchored finishes the shape there. Too
        // close to the anchor (or cancelled), the anchor just stays.
        if (prior) {
          if (!cancelled && from) updateTwoPointDraft(prior.mark, prior.from, from);
          if (!cancelled && !isDegenerate(prior.mark)) {
            clear();
            onCommit(prior.mark);
            return;
          }
          origin.current = prior.from;
          live.current = prior.mark;
          anchored.current = true;
          setAnchor(prior.from);
          setDraft({ ...prior.mark });
          return;
        }
        // Single click on a two-point tool: keep the start point anchored for
        // hover preview and second-click commit instead of discarding it.
        if (!cancelled && e && from && isTwoPointTool(d.kind)) {
          anchored.current = true;
          setAnchor(from);
          setDraft({ ...d });
          onAnchor?.(from, d.kind);
          return;
        }
      }

      origin.current = null;
      live.current = null;
      anchored.current = false;
      setAnchor(null);
      setDraft(null);
      // A cancelled pointer still keeps what it drew, as it always has.
      if (d && !isDegenerate(d)) onCommit(d);
    },
    [clear, onAnchor, onCommit],
  );

  const placePoint = useCallback(
    (tool: TwoPointTool, point: Point): "anchored" | "committed" | "degenerate" => {
      if (anchored.current && origin.current && live.current && live.current.kind === tool) {
        updateTwoPointDraft(live.current, origin.current, point);
        if (isDegenerate(live.current)) {
          setDraft({ ...live.current });
          return "degenerate";
        }
        const committed = { ...live.current };
        clear();
        onCommit(committed);
        return "committed";
      }

      clear();
      origin.current = point;
      const next = createDraft(tool, color, point);
      live.current = next;
      anchored.current = true;
      setAnchor(point);
      setDraft({ ...next });
      onAnchor?.(point, tool);
      return "anchored";
    },
    [clear, color, onAnchor, onCommit],
  );

  const previewTo = useCallback((point: Point) => {
    const from = origin.current;
    const d = live.current;
    if (!anchored.current || !from || !d) return;
    updateTwoPointDraft(d, from, point);
    setDraft({ ...d });
  }, []);

  return { draft, anchor, begin, extend, finish, placePoint, previewTo, cancel: clear };
}
