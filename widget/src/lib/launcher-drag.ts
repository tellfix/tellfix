import {
  adjacentCorner,
  clampOffset,
  isArrowDirection,
  nearestCorner,
  POSITION_LABELS,
  type Insets,
  type Position,
} from "./position.ts";

/** How far, in pixels, a press must travel before it is a drag rather than a
 *  click: enough to ignore a finger rolling on a tap. */
export const DRAG_THRESHOLD = 6;

export interface LauncherPointerDownEvent {
  isPrimary: boolean;
  button: number;
  pointerId: number;
  clientX: number;
  clientY: number;
  currentTarget: EventTarget | null;
}

export interface LauncherPointerMoveEvent {
  pointerId: number;
  buttons: number;
  clientX: number;
  clientY: number;
}

export interface LauncherPointerUpEvent {
  pointerId: number;
  clientX: number;
  clientY: number;
}

export interface LauncherLostPointerCaptureEvent {
  pointerId: number;
}

export interface LauncherKeyDownEvent {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  preventDefault(): void;
}

export interface LauncherDragOptions {
  isEnabled: () => boolean;
  getPosition: () => Position;
  onOffsetChange: (offset: { dx: number; dy: number } | null) => void;
  onMove: (corner: Position) => void;
  onAnnounce: (message: string) => void;
  formatAnnouncement?: (corner: Position) => string;
}

export interface LauncherDragController {
  onPointerDown(e: LauncherPointerDownEvent): void;
  onPointerMove(e: LauncherPointerMoveEvent): void;
  onPointerUp(e: LauncherPointerUpEvent): void;
  onPointerCancel(): void;
  onLostPointerCapture(e: LauncherLostPointerCaptureEvent): void;
  onKeyDown(e: LauncherKeyDownEvent): void;
  shouldSwallowClick(): boolean;
  cancel(): void;
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  rect: DOMRect;
  insets: Insets;
  moved: boolean;
}

/** The device's safe-area insets, read off a probe beside `el`: `env()` only
 *  resolves in CSS. Zero where there are none, or no CSS engine to ask. */
export function safeInsets(el: Element): Insets {
  const parent = el.parentNode;
  if (!parent) return { top: 0, right: 0, bottom: 0, left: 0 };
  const probe = document.createElement("div");
  probe.style.cssText =
    "position:fixed;visibility:hidden;pointer-events:none;" +
    "padding:env(safe-area-inset-top,0px) env(safe-area-inset-right,0px) " +
    "env(safe-area-inset-bottom,0px) env(safe-area-inset-left,0px)";
  parent.appendChild(probe);
  const style = getComputedStyle(probe);
  const px = (v: string) => Number(v.replace(/px$/, "")) || 0;
  const insets = {
    top: px(style.paddingTop),
    right: px(style.paddingRight),
    bottom: px(style.paddingBottom),
    left: px(style.paddingLeft),
  };
  probe.remove();
  return insets;
}

/** Shared drag-to-corner and arrow-key movement controller used by both the
 *  pre-hydration vanilla launcher and the React `<Launcher />`. */
export function createLauncherDragController({
  isEnabled,
  getPosition,
  onOffsetChange,
  onMove,
  onAnnounce,
  formatAnnouncement,
}: LauncherDragOptions): LauncherDragController {
  let drag: DragState | null = null;
  // The click that ends a drag is not a request to open.
  let swallowClick = false;

  const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

  const endDrag = () => {
    drag = null;
    onOffsetChange(null);
  };

  return {
    onPointerDown(e) {
      if (!isEnabled() || !e.isPrimary || e.button !== 0) return;
      const target = e.currentTarget;
      if (!(target instanceof Element)) return;
      drag = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        rect: target.getBoundingClientRect(),
        insets: safeInsets(target),
        moved: false,
      };
      swallowClick = false;
      // Every move and the release come here, even ones off the 48px button
      // after a quick flick, so a drag can't be left behind half done.
      target.setPointerCapture?.(e.pointerId);
    },

    onPointerMove(e) {
      if (!drag || e.pointerId !== drag.pointerId) return;
      // The button was let go somewhere we never heard of it (a context menu
      // took the release, say): a hover now is not a drag.
      if ((e.buttons & 1) === 0) {
        endDrag();
        return;
      }
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        drag.moved = true;
      }
      onOffsetChange(clampOffset(drag.rect, dx, dy, viewport(), drag.insets));
    },

    onPointerUp(e) {
      const d = drag;
      if (!d || e.pointerId !== d.pointerId) return;
      endDrag();
      if (!d.moved) return;
      // The browser follows this pointerup with a click in the same task, if
      // it sends one at all; don't let it swallow a later, real one.
      swallowClick = true;
      setTimeout(() => {
        swallowClick = false;
      }, 0);
      const { dx, dy } = clampOffset(d.rect, e.clientX - d.startX, e.clientY - d.startY, viewport(), d.insets);
      const x = (d.rect.left + d.rect.right) / 2 + dx;
      const y = (d.rect.top + d.rect.bottom) / 2 + dy;
      onMove(nearestCorner(x, y, viewport(), d.insets));
    },

    onPointerCancel: endDrag,

    onLostPointerCapture(e) {
      // after a pointerup, the drag is already over; otherwise drop it
      if (drag?.pointerId === e.pointerId) endDrag();
    },

    onKeyDown(e) {
      if (!isEnabled() || e.altKey || e.ctrlKey || e.metaKey || !isArrowDirection(e.key)) return;
      e.preventDefault();
      const current = getPosition();
      const next = adjacentCorner(current, e.key);
      if (next === current) return;
      onAnnounce(formatAnnouncement ? formatAnnouncement(next) : `Feedback button moved to ${POSITION_LABELS[next]}`);
      onMove(next);
    },

    shouldSwallowClick() {
      if (!swallowClick) return false;
      swallowClick = false;
      return true;
    },

    cancel: endDrag,
  };
}
