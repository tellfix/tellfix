import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ImageOff } from "./icons.tsx";
import {
  boundsOf,
  hitTest,
  DEFAULT_COLOR,
  isDegenerate,
  isTyping,
  nextColor,
  normalizeBox,
  pixelateRegion,
  shortcutEventKey,
  type Box,
  type Mark,
  type Point,
  type Tool,
} from "@tellfix/core";
import { EnsureDismissLayerProvider } from "../lib/dismiss-stack.tsx";
import { placeNote } from "../lib/note-placement.ts";
import { useDismissLayer } from "../lib/use-dismiss-layer.ts";
import { lockScroll } from "../lib/scroll-lock.ts";
import { useShortcutMode } from "../lib/shortcut-mode.ts";
import { isDragTool, isTwoPointTool, nextMarkId, useDrawing, type TwoPointTool } from "../lib/use-drawing.ts";
import { useKeyboardReticle } from "../lib/use-keyboard-reticle.ts";
import { describeMark } from "../lib/mark-label.ts";
import { useStatus } from "../lib/use-status.ts";
import { DiscardStrip } from "./DiscardStrip.tsx";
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
  x: "crop",
};

const MIN_CROP_SIZE = 6;
/** How far a press on a crop corner may wander and still be a click: a hand is
 *  never quite still, and a pixel of it must not resize the crop. */
const CROP_CLICK_SLOP = 3;
const CROP_START_STATUS =
  "Crop start corner set. Move to opposite corner and click or press Enter to finish, or Escape to cancel.";
const CROP_RESIZE_STATUS =
  "Crop corner selected. Move to new position and click or press Enter to resize, or Escape to cancel.";
/** The least room left under a full page, so its end scrolls clear of the
 *  toolbar. A bar that wraps onto more rows is measured, and given more. */
const TOOLBAR_CLEARANCE = 112;
type CropCorner = "nw" | "ne" | "sw" | "se";
type CropInteractionMode = "create" | "resize";

interface CropAnchorState {
  point: Point;
  mode: CropInteractionMode;
}

interface MarkupSnapshot {
  marks: Mark[];
  crop: Box | null;
}

function clampPointToStage(p: Point, stage: { width: number; height: number }): Point {
  return {
    x: Math.min(Math.max(0, p.x), stage.width),
    y: Math.min(Math.max(0, p.y), stage.height),
  };
}

function oppositeCorner(box: Box, corner: CropCorner): Point {
  switch (corner) {
    case "nw":
      return { x: box.x + box.width, y: box.y + box.height };
    case "ne":
      return { x: box.x, y: box.y + box.height };
    case "sw":
      return { x: box.x + box.width, y: box.y };
    case "se":
      return { x: box.x, y: box.y };
  }
}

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
    case "crop":
      return "Markup canvas, Crop tool. Click or drag, or use arrow keys with Enter or Space to set crop corners, Escape to cancel.";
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

function marksEqual(a: readonly Mark[], b: readonly Mark[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function cropsEqual(a: Box | null, b: Box | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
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
  /** Crop rectangle already chosen on this screenshot, when returning to re-edit. */
  initialCrop?: Box | null;
  /** For a full-page screenshot, the page's width in CSS pixels
   *  (`DraftState.pageWidth`). It is shown in a scrollable canvas, and marks
   *  are in the page's pixels, from its top left. Nothing can be drawn, and
   *  Next waits, until it is there: the page is scrolling behind. */
  pageWidth?: number | null;
  /** Retry capturing the page when `captureFailed` is true. */
  onRetryCapture?: () => void;
  /** What the line above the toolbar says once the screenshot is up. */
  hint?: string;
  /** Next: every mark drawn (including a note still being typed) and optional crop box. */
  onDone: (marks: Mark[], crop?: Box | null) => void;
  /** Cancel or Escape. */
  onCancel: () => void;
}

/**
 * The markup step: the page is frozen and the end-user draws on it - boxes,
 * arrows, freehand, text, blur, crop - before saying what's wrong.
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
  initialCrop = null,
  pageWidth = null,
  onRetryCapture,
  hint = "This is a snapshot of the page. Mark what's wrong, or hit Next",
  onDone,
  onCancel,
}: MarkupOverlayProps) {
  const fullPage = pageWidth !== null;
  const [tool, setTool] = useState<Tool>("box");
  const [color, setColor] = useState(DEFAULT_COLOR);
  const [shortcutMode, setShortcutMode] = useShortcutMode();
  const [baselineMarks] = useState<readonly Mark[]>(() => initialMarks ?? []);
  const [baselineCrop] = useState<Box | null>(() => initialCrop ?? null);
  const [marks, setMarks] = useState<Mark[]>(() => initialMarks ?? []);
  const [crop, setCrop] = useState<Box | null>(() => initialCrop ?? null);
  const [cropDraft, setCropDraft] = useState<Box | null>(null);
  const [cropAnchor, setCropAnchor] = useState<CropAnchorState | null>(null);
  const [past, setPast] = useState<MarkupSnapshot[]>([]);
  const [future, setFuture] = useState<MarkupSnapshot[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [focusedMarkId, setFocusedMarkId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useStatus();
  const { announce, hasProvider } = useLiveAnnouncer();
  const [typing, setTyping] = useState<{ x: number; y: number; value: string } | null>(null);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [stageHeight, setStageHeight] = useState<number | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const noteInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  /** Active pointer drag for drawing or resizing the crop box. `grab` is how
   *  far the dragged corner is from the pointer that took hold of it, kept for
   *  the whole drag so the corner never jumps to the pointer. `clickFrom` is
   *  where a corner was pressed, until the press moves enough to be a drag. */
  const cropDragRef = useRef<{
    pointerId: number;
    anchor: Point;
    grab: Point;
    mode: CropInteractionMode;
    clickFrom?: Point | null;
  } | null>(null);
  /** The active crop anchor while a second press is down: a click finishes
   *  from this anchor, while a fresh drag past MIN_CROP_SIZE replaces it. */
  const cropPendingRef = useRef<CropAnchorState | null>(null);
  /** The fingers on a full page, by pointer id, and whether they scroll it. */
  const touchesRef = useRef(new Map<number, Point>());
  const panningRef = useRef(false);
  /** Whether the open text box was placed from the keyboard reticle. */
  const typedByKeyboard = useRef(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const blurCanvasRef = useRef<HTMLCanvasElement>(null);

  const stageSize = useCallback(() => {
    const rect = stageRef.current?.getBoundingClientRect();
    const width = rect && rect.width > 0 ? rect.width : window.innerWidth;
    const height = rect && rect.height > 0 ? rect.height : (stageHeight ?? window.innerHeight);
    return { width, height };
  }, [stageHeight]);

  const toStagePoint = useCallback((e: { clientX: number; clientY: number }): Point => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      return { x: e.clientX, y: e.clientY };
    }
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }, []);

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
    (nextMarks: Mark[], nextCrop: Box | null = crop) => {
      setPast((p) => [...p, { marks, crop }]);
      setFuture([]);
      setMarks(nextMarks);
      setCrop(nextCrop);
    },
    [crop, marks],
  );

  const commitCrop = useCallback(
    (nextCrop: Box | null) => {
      setPast((p) => [...p, { marks, crop }]);
      setFuture([]);
      setCrop(nextCrop);
    },
    [crop, marks],
  );

  /** Undo and redo both swap marks and crop for a step off one stack. The mark
   *  whose button had focus may be gone in that step: its button goes, so
   *  focus goes back to the canvas rather than falling to the page. */
  const restore = useCallback(
    (snapshot: MarkupSnapshot) => {
      setMarks(snapshot.marks);
      setCrop(snapshot.crop);
      setCropDraft(null);
      setCropAnchor(null);
      cropDragRef.current = null;
      cropPendingRef.current = null;
      setSelected(null);
      if (focusedMarkId && !snapshot.marks.some((m) => m.id === focusedMarkId)) {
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
    setFuture((f) => [...f, { marks, crop }]);
    restore(prev);
    setStatusMessage(prev.marks !== marks ? "Last mark undone." : "Last crop undone.");
  }, [crop, marks, past, restore, setStatusMessage]);

  const redo = useCallback(() => {
    const next = future[future.length - 1];
    if (!next) return;
    setFuture(future.slice(0, -1));
    setPast((p) => [...p, { marks, crop }]);
    restore(next);
    setStatusMessage(next.marks !== marks ? "Mark redone." : "Crop redone.");
  }, [crop, future, marks, restore, setStatusMessage]);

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
  } = useDrawing({ color, onCommit: onDrawn, onAnchor, toPoint: toStagePoint });

  const cancelCropInteraction = useCallback(() => {
    cropDragRef.current = null;
    cropPendingRef.current = null;
    setCropAnchor(null);
    setCropDraft(null);
  }, []);

  const cancelAnchor = useCallback(() => {
    cancelDrawing();
    cancelCropInteraction();
    setStatusMessage("Placement cancelled.");
  }, [cancelCropInteraction, cancelDrawing, setStatusMessage]);

  const selectTool = useCallback(
    (next: Tool) => {
      cancelDrawing();
      cancelCropInteraction();
      setTool(next);
      setSelected(null);
    },
    [cancelCropInteraction, cancelDrawing],
  );

  // No new marks once the screenshot has failed: there's nothing to draw on.
  // A stroke or note already under way still finishes. Nor on a full page
  // before it is there: a mark would land on wherever the page has scrolled.
  const waiting = fullPage && !captureFailed && (capturePending || stageHeight === null);
  const blocked = captureFailed || waiting;
  const reticleActive =
    !typing &&
    !blocked &&
    // A crop corner picked up with any tool can be put down from the keyboard.
    (cropAnchor?.mode === "resize" ||
      tool === "box" ||
      tool === "arrow" ||
      tool === "text" ||
      tool === "blur" ||
      tool === "crop");

  // The bar's rows depend on the window's width and on touch-sized buttons.
  const [toolbarClearance, setToolbarClearance] = useState(TOOLBAR_CLEARANCE);
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    const bar = surface?.querySelector("[data-tellfix-dock]")?.lastElementChild;
    if (!fullPage || !surface || !bar) return;
    const measure = () => {
      const covered = Math.ceil(surface.getBoundingClientRect().bottom - bar.getBoundingClientRect().top);
      setToolbarClearance(Math.max(TOOLBAR_CLEARANCE, covered));
    };
    measure();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(bar);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [fullPage]);

  /** The part of a full page on screen above the toolbar, in stage pixels. */
  const visiblePart = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return null;
    const height = Math.max(1, scroller.clientHeight - toolbarClearance);
    return { x: scroller.scrollLeft, y: scroller.scrollTop, width: scroller.clientWidth, height };
  }, [toolbarClearance]);

  /** Where a note asked for at `point` can be typed: on the part of the page
   *  that is on screen, clear of the toolbar and what is above it. */
  const noteAt = useCallback((point: Point): Point => {
    const stage = stageRef.current?.getBoundingClientRect();
    const scroller = scrollRef.current;
    const width = scroller?.clientWidth || window.innerWidth;
    const height = scroller?.clientHeight || window.innerHeight;
    const dx = stage?.left ?? 0;
    const dy = stage?.top ?? 0;
    const bottom = stage && stage.height > 0 ? Math.min(height, stage.bottom) : height;
    const right = stage && stage.width > 0 ? Math.min(width, stage.right) : width;
    const dock = surfaceRef.current?.querySelector("[data-tellfix-dock]");
    const placed = placeNote(
      { x: point.x + dx, y: point.y + dy },
      { x: Math.max(0, dx), y: Math.max(0, dy), width: right - Math.max(0, dx), height: bottom - Math.max(0, dy) },
      [...(dock?.children ?? [])].map((el) => el.getBoundingClientRect()).reverse(),
    );
    return { x: placed.x - dx, y: placed.y - dy };
  }, []);

  const handleReticleMove = useCallback(
    (point: Point) => {
      const scroller = scrollRef.current;
      const seen = visiblePart();
      if (scroller && seen) {
        const margin = 24;
        if (point.y < seen.y + margin) scroller.scrollTop = point.y - margin;
        else if (point.y > seen.y + seen.height - margin) scroller.scrollTop = point.y - seen.height + margin;
        if (point.x < seen.x + margin) scroller.scrollLeft = point.x - margin;
        else if (point.x > seen.x + seen.width - margin) scroller.scrollLeft = point.x - seen.width + margin;
      }
      if (cropAnchor && (tool === "crop" || cropAnchor.mode === "resize")) {
        const clamped = clampPointToStage(point, stageSize());
        setCropDraft(normalizeBox(cropAnchor.point, clamped));
        return;
      }
      previewTo(point);
    },
    [cropAnchor, previewTo, stageSize, tool, visiblePart],
  );

  const handleReticleActivate = useCallback(
    (point: Point) => {
      if (typing) return;
      if (cropAnchor?.mode === "resize") {
        const clamped = clampPointToStage(point, stageSize());
        const nextBox = normalizeBox(cropAnchor.point, clamped);
        if (nextBox.width >= MIN_CROP_SIZE && nextBox.height >= MIN_CROP_SIZE) {
          if (!cropsEqual(nextBox, crop)) {
            commitCrop(nextBox);
            setStatusMessage("Crop area updated.");
          }
          setCropAnchor(null);
          setCropDraft(null);
        }
        return;
      }
      if (tool === "text") {
        typedByKeyboard.current = true;
        setTyping({ ...noteAt(point), value: "" });
        setStatusMessage("Text input opened.");
        return;
      }
      if (tool === "crop") {
        const clamped = clampPointToStage(point, stageSize());
        if (!cropAnchor) {
          setCropAnchor({ point: clamped, mode: "create" });
          setCropDraft(normalizeBox(clamped, clamped));
          setStatusMessage(CROP_START_STATUS);
          return;
        }
        const nextBox = normalizeBox(cropAnchor.point, clamped);
        if (nextBox.width >= MIN_CROP_SIZE && nextBox.height >= MIN_CROP_SIZE) {
          if (!cropsEqual(nextBox, crop)) {
            commitCrop(nextBox);
            setStatusMessage("Crop area updated.");
          }
          setCropAnchor(null);
          setCropDraft(null);
        }
        return;
      }
      if (isTwoPointTool(tool)) {
        setSelected(null);
        placePoint(tool, point);
      }
    },
    [commitCrop, crop, cropAnchor, noteAt, placePoint, setStatusMessage, stageSize, tool, typing],
  );

  const reticleBounds = useMemo(
    () => (pageWidth !== null && stageHeight ? { width: pageWidth, height: stageHeight } : undefined),
    [pageWidth, stageHeight],
  );

  /** On a full page scrolled away from the reticle, it starts from the middle
   *  of what is on screen. */
  const reticleStart = useCallback(
    (last: Point): Point => {
      const seen = visiblePart();
      if (!seen) return last;
      const inside = last.x >= seen.x && last.x <= seen.x + seen.width && last.y >= seen.y;
      if (inside && last.y <= seen.y + seen.height) return last;
      return { x: Math.round(seen.x + seen.width / 2), y: Math.round(seen.y + seen.height / 2) };
    },
    [visiblePart],
  );

  const reticle = useKeyboardReticle({
    active: reticleActive,
    bounds: reticleBounds,
    start: reticleStart,
    onMove: handleReticleMove,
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

  const removeSelected = useCallback(() => {
    if (selected) {
      const removed = labeledMarks.find((entry) => entry.mark.id === selected);
      commit(marks.filter((m) => m.id !== selected));
      setSelected(null);
      setFocusedMarkId(null);
      setStatusMessage(removed ? `${removed.label} deleted.` : "Mark deleted.");
      // The mark or the button that deleted it had focus, and can't keep it.
      if (focusedMarkId !== selected) markPointerInteraction();
      surfaceRef.current?.focus();
      clearPointerInteraction();
      return;
    }
    if (tool === "crop" && crop) {
      cancelCropInteraction();
      commitCrop(null);
      setStatusMessage("Crop cleared.");
    }
  }, [
    cancelCropInteraction,
    clearPointerInteraction,
    commit,
    commitCrop,
    crop,
    focusedMarkId,
    labeledMarks,
    markPointerInteraction,
    marks,
    selected,
    setStatusMessage,
    tool,
  ]);

  // The page under the frozen shot must not move while the user draws on it.
  // While a full-page capture scrolls it, it is only kept from the user.
  const scrolling = fullPage && capturePending;
  useEffect(() => lockScroll(window, { except: () => scrollRef.current, hold: !scrolling }), [scrolling]);

  // A first point placed while the capture was pending would otherwise wait
  // for a second click the surface no longer takes.
  useEffect(() => {
    if (captureFailed && anchor) cancelDrawing();
  }, [anchor, cancelDrawing, captureFailed]);

  useEffect(
    () => (capturePending ? announce("Freezing the page...", "polite") : undefined),
    [capturePending, announce],
  );

  useEffect(
    () => (captureFailed ? announce("Couldn't grab the screenshot", "assertive") : undefined),
    [captureFailed, announce],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // While the text box is open every key belongs to it, as do keys typed
      // into any other field; once the capture has failed, the drawing and
      // history keys are off with their buttons.
      if (typing || blocked || isTyping(e)) return;
      const scroller = scrollRef.current;
      const page = scroller ? Math.max(1, scroller.clientHeight - toolbarClearance) : 0;
      const by: Record<string, number> = { PageDown: page, PageUp: -page, End: Infinity, Home: -Infinity };
      const step = by[e.key];
      if (scroller && step !== undefined && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        scroller.scrollTop = Math.min(scroller.scrollHeight, Math.max(0, scroller.scrollTop + step));
        return;
      }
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
  }, [blocked, redo, removeSelected, selectTool, shortcutMode, toolbarClearance, typing, undo]);

  const beginCropHandleDrag = useCallback(
    (corner: CropCorner, e: React.PointerEvent) => {
      if (!crop || blocked || e.button > 0) return;
      e.stopPropagation();
      reticle.markPointerInteraction();
      setConfirmDiscard(false);
      if (typing) commitTyping();
      const opposite = oppositeCorner(crop, corner);
      const at = toStagePoint(e);
      const held = { x: 2 * crop.x + crop.width - opposite.x, y: 2 * crop.y + crop.height - opposite.y };
      cropPendingRef.current = null;
      cropDragRef.current = {
        pointerId: e.pointerId,
        anchor: opposite,
        grab: { x: held.x - at.x, y: held.y - at.y },
        mode: "resize",
        clickFrom: at,
      };
      setCropAnchor(null);
      setCropDraft(crop);
      try {
        surfaceRef.current?.setPointerCapture(e.pointerId);
      } catch {
        /* continue without pointer capture */
      }
    },
    [blocked, commitTyping, crop, reticle, toStagePoint, typing],
  );

  /** Where the pointer has the crop corner it is dragging, kept on the stage. */
  const cropCornerAt = (e: React.PointerEvent, grab: Point): Point => {
    const p = toStagePoint(e);
    return clampPointToStage({ x: p.x + grab.x, y: p.y + grab.y }, stageSize());
  };

  /** Whether the press on a crop corner is still a click. Once it has moved
   *  far enough to be a drag it stays one, even back where it started. */
  const isCornerClick = (e: React.PointerEvent): boolean => {
    const drag = cropDragRef.current;
    if (!drag?.clickFrom) return false;
    const p = toStagePoint(e);
    if (Math.hypot(p.x - drag.clickFrom.x, p.y - drag.clickFrom.y) <= CROP_CLICK_SLOP) return true;
    drag.clickFrom = null;
    return false;
  };

  const onPointerDown = (e: React.PointerEvent) => {
    // Ignore clicks on the vertical scrollbar track in full-page mode.
    const scroller = scrollRef.current;
    if (
      scroller &&
      e.target === scroller &&
      (e.clientX > scroller.clientWidth || (scroller.clientHeight > 0 && e.clientY > scroller.clientHeight))
    ) {
      return;
    }
    // Two fingers scroll a full page, and so does one when nothing is drawn
    // with it. The first finger's stroke was the start of the scroll.
    if (scroller && !waiting && e.pointerType === "touch") {
      const touches = touchesRef.current;
      if (e.isPrimary) touches.clear();
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (touches.size > 1) {
        panningRef.current = true;
        cancelDrawing();
        cancelCropInteraction();
        return;
      }
      panningRef.current = tool === "select" && cropAnchor?.mode !== "resize";
    }
    reticle.markPointerInteraction();
    // Back on the canvas: the user chose to keep going.
    setConfirmDiscard(false);
    // A click anywhere else closes an open text box rather than losing it.
    if (typing) {
      commitTyping();
      return;
    }
    if (blocked) return;
    const p = toStagePoint(e);
    if (cropAnchor?.mode === "resize") {
      if (e.button > 0) return;
      setSelected(null);
      const clamped = clampPointToStage(p, stageSize());
      cropPendingRef.current = cropAnchor;
      cropDragRef.current = { pointerId: e.pointerId, anchor: cropAnchor.point, grab: { x: 0, y: 0 }, mode: "resize" };
      setCropDraft(normalizeBox(cropAnchor.point, clamped));
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* continue without pointer capture */
      }
      return;
    }
    if (tool === "crop") {
      // A right click opens a menu, and its release may never come.
      if (e.button > 0) return;
      setSelected(null);
      const clamped = clampPointToStage(p, stageSize());
      const prior = cropAnchor?.mode === "create" ? cropAnchor : null;
      cropPendingRef.current = prior;
      cropDragRef.current = { pointerId: e.pointerId, anchor: clamped, grab: { x: 0, y: 0 }, mode: "create" };
      if (prior) {
        setCropDraft(normalizeBox(prior.point, clamped));
      } else {
        setCropAnchor(null);
        setCropDraft(normalizeBox(clamped, clamped));
      }
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        /* continue without pointer capture */
      }
      return;
    }
    if (tool === "select") {
      const hit = hitTest(marks, p);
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
      setTyping({ ...noteAt(p), value: "" });
      setStatusMessage("Text input opened.");
      return;
    }
    if (isDragTool(tool)) {
      setSelected(null);
      begin(tool, e);
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const touches = touchesRef.current;
    const from = touches.get(e.pointerId);
    const scroller = scrollRef.current;
    if (from && scroller) {
      touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (panningRef.current) {
        scroller.scrollTop -= (e.clientY - from.y) / touches.size;
        scroller.scrollLeft -= (e.clientX - from.x) / touches.size;
        return;
      }
    }
    const activeCropDrag = cropDragRef.current;
    if (activeCropDrag && e.pointerId === activeCropDrag.pointerId) {
      if (isCornerClick(e)) return;
      const corner = cropCornerAt(e, activeCropDrag.grab);
      const dragBox = normalizeBox(activeCropDrag.anchor, corner);
      const pendingAnchor = cropPendingRef.current;
      if (pendingAnchor) {
        if (activeCropDrag.mode === "create" && dragBox.width >= MIN_CROP_SIZE && dragBox.height >= MIN_CROP_SIZE) {
          cropPendingRef.current = null;
          setCropAnchor(null);
          setCropDraft(dragBox);
        } else {
          setCropDraft(normalizeBox(pendingAnchor.point, corner));
        }
      } else {
        setCropDraft(dragBox);
      }
      return;
    }
    if (!blocked && cropAnchor) {
      const clamped = clampPointToStage(toStagePoint(e), stageSize());
      setCropDraft(normalizeBox(cropAnchor.point, clamped));
      return;
    }
    extend(e);
  };

  const endPointer = (e: React.PointerEvent) => {
    reticle.clearPointerInteraction();
    if (touchesRef.current.delete(e.pointerId) && panningRef.current) {
      // The finger left down must not draw: it was scrolling.
      if (touchesRef.current.size === 0) panningRef.current = false;
      return;
    }
    const activeCropDrag = cropDragRef.current;
    if (activeCropDrag && e.pointerId === activeCropDrag.pointerId) {
      const cornerClick = isCornerClick(e);
      cropDragRef.current = null;
      const pendingAnchor = cropPendingRef.current;
      cropPendingRef.current = null;
      try {
        e.currentTarget.releasePointerCapture(e.pointerId);
      } catch {
        /* ignore when capture was not held */
      }
      const corner = cropCornerAt(e, activeCropDrag.grab);
      const nextBox = normalizeBox(activeCropDrag.anchor, corner);
      const isValidBox = nextBox.width >= MIN_CROP_SIZE && nextBox.height >= MIN_CROP_SIZE;

      if (e.type === "pointercancel") {
        if (pendingAnchor) {
          setCropAnchor(pendingAnchor);
          setCropDraft(pendingAnchor.mode === "resize" ? null : normalizeBox(pendingAnchor.point, pendingAnchor.point));
        } else {
          setCropDraft(null);
        }
        return;
      }

      if (pendingAnchor) {
        if (activeCropDrag.mode === "create" && isValidBox) {
          setCropAnchor(null);
          setCropDraft(null);
          if (!cropsEqual(nextBox, crop)) {
            commitCrop(nextBox);
            setStatusMessage("Crop area updated.");
          }
          return;
        }
        const anchoredBox = normalizeBox(pendingAnchor.point, corner);
        if (anchoredBox.width >= MIN_CROP_SIZE && anchoredBox.height >= MIN_CROP_SIZE) {
          setCropAnchor(null);
          setCropDraft(null);
          if (!cropsEqual(anchoredBox, crop)) {
            commitCrop(anchoredBox);
            setStatusMessage("Crop area updated.");
          }
          return;
        }
        setCropAnchor(pendingAnchor);
        setCropDraft(pendingAnchor.mode === "resize" ? null : anchoredBox);
        return;
      }

      if (cornerClick) {
        setCropAnchor({ point: activeCropDrag.anchor, mode: "resize" });
        setCropDraft(null);
        setStatusMessage(CROP_RESIZE_STATUS);
        return;
      }

      if (activeCropDrag.mode === "create" && !isValidBox) {
        setCropAnchor({ point: activeCropDrag.anchor, mode: "create" });
        setCropDraft(normalizeBox(activeCropDrag.anchor, activeCropDrag.anchor));
        setStatusMessage(CROP_START_STATUS);
        return;
      }

      setCropAnchor(null);
      setCropDraft(null);
      // Let go where it was taken hold of: nothing to undo.
      if (cropsEqual(nextBox, crop)) return;
      if (isValidBox) {
        commitCrop(nextBox);
        setStatusMessage("Crop area updated.");
      }
      return;
    }
    finish(e);
  };

  const committed = useMemo(
    () => marks.map((m) => <MarkShape key={m.id} mark={m} blurLive={imgLoaded} />),
    [marks, imgLoaded],
  );

  const hasBlur = useMemo(() => marks.some((m) => m.kind === "blur") || draft?.kind === "blur", [marks, draft]);

  /** Takes the loaded shot's size. A full page keeps the width it was captured
   *  at, whatever the window does since, so marks stay in the page's pixels. */
  const measureImage = useCallback(
    (img: HTMLImageElement | null) => {
      const loaded = Boolean(img && img.naturalWidth > 0);
      setImgLoaded(loaded);
      setStageHeight(
        img && loaded && pageWidth !== null ? Math.round((img.naturalHeight * pageWidth) / img.naturalWidth) : null,
      );
    },
    [pageWidth],
  );

  useEffect(() => {
    const img = imgRef.current;
    measureImage(screenshotUrl && img?.complete ? img : null);
  }, [measureImage, screenshotUrl]);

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
    cancelDrawing();
    cancelCropInteraction();
    const mark = typedMark();
    setTyping(null);
    const finalMarks = mark ? [...marks, mark] : marks;
    if (crop) onDone(finalMarks, crop);
    else onDone(finalMarks);
  };

  const selectedEntry = useMemo(
    () => labeledMarks.find((entry) => entry.mark.id === selected) ?? null,
    [labeledMarks, selected],
  );

  // Cancel, or Escape on the canvas, with unsaved edits (marks, crop, or open
  // note) asks first: one stray key shouldn't cost the user everything they
  // drew. With no changes since opening it closes at once.
  const isReEditing = initialMarks !== undefined || initialCrop !== null;
  const dirty = !marksEqual(marks, baselineMarks) || !cropsEqual(crop, baselineCrop) || !!typing?.value.trim();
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
    if (noteOpen) noteInputRef.current?.focus();
    else surfaceRef.current?.focus();
  }, [noteOpen]);

  const cursor = blocked
    ? "cursor-default"
    : cropAnchor?.mode === "resize"
      ? "cursor-crosshair"
      : tool === "select"
        ? "cursor-default"
        : tool === "text"
          ? "cursor-text"
          : "cursor-crosshair";

  const activeCropAnchor = captureFailed ? null : cropAnchor;
  const visibleCrop = captureFailed ? crop : (cropDraft ?? crop);
  const currentStage = { width: pageWidth ?? window.innerWidth, height: stageHeight ?? window.innerHeight };

  const stageContent = (
    <>
      {screenshotUrl ? (
        <img
          ref={imgRef}
          src={screenshotUrl}
          alt=""
          aria-hidden="true"
          draggable={false}
          onLoad={(e) => measureImage(e.currentTarget)}
          className="absolute inset-0 h-full w-full"
        />
      ) : (
        // Until the freeze lands the live page shows through, dimmed - the user
        // can already start drawing and the marks land in the same coordinates.
        <div className="absolute inset-0 bg-black/30" />
      )}

      {screenshotUrl && imgLoaded && hasBlur && (
        <canvas ref={blurCanvasRef} aria-hidden="true" className="pointer-events-none absolute inset-0 h-full w-full" />
      )}

      {/* Hidden from assistive tech: the mark buttons below name each mark. */}
      <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
        {/* Held apart from the draft on purpose: the committed layer keeps the
          same element identities across a stroke, so React skips it entirely
          and only the one shape being drawn re-renders per frame. */}
        {committed}
        {draft && <MarkShape mark={draft} blurLive={imgLoaded} />}
        {visibleCrop && <CropMask crop={visibleCrop} stage={currentStage} />}
        <KeyboardReticle
          position={reticle.position}
          visible={reticle.visible}
          anchor={anchor ?? activeCropAnchor?.point ?? null}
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

      {crop && (!cropDraft || cropsEqual(cropDraft, crop)) && !captureFailed && (
        <CropHandles crop={crop} onCornerPointerDown={beginCropHandleDrag} />
      )}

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
          ref={noteInputRef}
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
    </>
  );

  return (
    <EnsureDismissLayerProvider>
      <MarkupDismissLayer onCancel={requestCancel} />
      <AnchorDismissLayer active={anchor !== null || activeCropAnchor !== null} onDismiss={cancelAnchor} />
      <div
        ref={surfaceRef}
        role="application"
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- WCAG G202 keyboard-operable drawing surface
        tabIndex={0}
        aria-label={canvasAriaLabel(tool)}
        className={`fixed inset-0 z-[2147483647] select-none overflow-hidden focus-ring-none touch-none ${cursor}`}
        onFocus={reticle.onFocus}
        onBlur={reticle.onBlur}
        onKeyDown={reticle.onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
      >
        {fullPage ? (
          <div
            ref={scrollRef}
            data-tellfix-markup-scroll="true"
            // As wide as the page was, so what a classic scrollbar covers here
            // is where the page has its own. Only a window made narrower since
            // needs to scroll sideways.
            className={`absolute inset-0 overflow-y-auto overscroll-contain ${waiting ? "" : "bg-black/30"} ${
              pageWidth > window.innerWidth ? "overflow-x-auto" : "overflow-x-hidden"
            }`}
            style={{ paddingBottom: stageHeight === null ? undefined : toolbarClearance }}
          >
            <div ref={stageRef} className="relative" style={{ width: pageWidth, height: stageHeight ?? "100%" }}>
              {stageContent}
            </div>
          </div>
        ) : (
          stageContent
        )}

        {/* What just happened, for screen readers. */}
        <span role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {statusMessage}
        </span>

        <MarkupToolbar
          tool={tool}
          color={color}
          canUndo={past.length > 0}
          canRedo={future.length > 0}
          canDelete={!!selected || (tool === "crop" && crop !== null)}
          shortcutMode={shortcutMode}
          onShortcutMode={setShortcutMode}
          disabled={blocked}
          doneDisabled={waiting}
          onPopoverOpen={() => setConfirmDiscard(false)}
          statusSlot={
            confirming ? (
              <DiscardStrip
                message={isReEditing ? "Discard your changes?" : "Discard your marks?"}
                onKeep={keepEditing}
                onDiscard={() => {
                  setConfirmDiscard(false);
                  setTyping(null);
                  onCancel();
                }}
                dismissPriority={35}
                className="pointer-events-auto max-w-full shadow-3xl"
              />
            ) : capturePending ? (
              // Static words, not a spinner: nothing in the widget moves.
              <span className="rounded-md bg-elevated px-3 py-1 text-sm text-default">Freezing the page…</span>
            ) : captureFailed ? (
              <div
                role={hasProvider ? undefined : "alert"}
                aria-live={hasProvider ? undefined : "assertive"}
                onPointerDown={(e) => e.stopPropagation()}
                className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-2 rounded-md border border-default bg-elevated px-3 py-2 text-xs text-default shadow-3xl"
              >
                <ImageOff className="h-4 w-4 shrink-0 text-muted" />
                <span className="text-xs text-default">Couldn&apos;t grab the screenshot</span>
                {onRetryCapture && (
                  <button
                    type="button"
                    onClick={() => {
                      cancelCropInteraction();
                      onRetryCapture();
                    }}
                    className="rounded-md bg-brand px-3 py-1.5 text-xs font-bold text-on-brand focus-ring hover:bg-brand-hover active:bg-brand-hover"
                  >
                    Retry capture
                  </button>
                )}
                <button
                  type="button"
                  onClick={done}
                  className="rounded-md border border-default bg-interactive px-3 py-1.5 text-xs text-default focus-ring hover:bg-interactive-hover hover:text-emphasis active:bg-interactive-hover active:text-emphasis"
                >
                  Continue without screenshot
                </button>
              </div>
            ) : selectedEntry ? (
              // Words only: a button here would cover marks that were in reach
              // a moment ago, and Delete is in the toolbar.
              <span className="rounded-md bg-elevated px-3 py-1 text-center text-sm text-default">
                {selectedEntry.label} selected. Press Delete or Backspace to remove.
              </span>
            ) : (
              // Say plainly that this is a picture: people otherwise try to click
              // the page, which Record is for.
              <span className="rounded-md bg-elevated px-3 py-1 text-sm text-default">{hint}</span>
            )
          }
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

function CropMask({ crop, stage }: { crop: Box; stage: { width: number; height: number } }) {
  const outer = `M0 0 H${stage.width} V${stage.height} H0 Z`;
  const inner = `M${crop.x} ${crop.y} H${crop.x + crop.width} V${crop.y + crop.height} H${crop.x} Z`;
  return (
    <g data-tellfix-crop-box="true" aria-hidden="true">
      <path d={`${outer} ${inner}`} fill="rgba(0, 0, 0, 0.55)" fillRule="evenodd" />
      <rect
        x={crop.x}
        y={crop.y}
        width={crop.width}
        height={crop.height}
        fill="none"
        stroke="rgba(0, 0, 0, 0.75)"
        strokeWidth={3}
      />
      <rect
        x={crop.x}
        y={crop.y}
        width={crop.width}
        height={crop.height}
        fill="none"
        stroke="#ffffff"
        strokeWidth={1.5}
      />
    </g>
  );
}

const CROP_HANDLES: {
  corner: CropCorner;
  label: string;
  cursor: string;
  x: (b: Box) => number;
  y: (b: Box) => number;
}[] = [
  { corner: "nw", label: "Resize top-left crop corner", cursor: "cursor-nwse-resize", x: (b) => b.x, y: (b) => b.y },
  {
    corner: "ne",
    label: "Resize top-right crop corner",
    cursor: "cursor-nesw-resize",
    x: (b) => b.x + b.width,
    y: (b) => b.y,
  },
  {
    corner: "sw",
    label: "Resize bottom-left crop corner",
    cursor: "cursor-nesw-resize",
    x: (b) => b.x,
    y: (b) => b.y + b.height,
  },
  {
    corner: "se",
    label: "Resize bottom-right crop corner",
    cursor: "cursor-nwse-resize",
    x: (b) => b.x + b.width,
    y: (b) => b.y + b.height,
  },
];

function CropHandles({
  crop,
  onCornerPointerDown,
}: {
  crop: Box;
  onCornerPointerDown: (corner: CropCorner, e: React.PointerEvent) => void;
}) {
  return (
    <>
      {CROP_HANDLES.map(({ corner, label, cursor, x, y }) => (
        <div
          key={corner}
          title={label}
          aria-hidden="true"
          data-crop-handle={corner}
          onPointerDown={(e) => onCornerPointerDown(corner, e)}
          className={`absolute flex h-[24px] w-[24px] -translate-x-1/2 -translate-y-1/2 items-center justify-center pointer-coarse:h-[44px] pointer-coarse:w-[44px] ${cursor}`}
          style={{
            left: Math.round(x(crop)),
            top: Math.round(y(crop)),
          }}
        >
          <span className="h-[14px] w-[14px] rounded-sm border border-default bg-elevated shadow-3xl" />
        </div>
      ))}
    </>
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
