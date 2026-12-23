import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { WidgetLauncherStyle } from "@tellfix/shared";
import { MessageSquarePlus } from "./launcher-icon.tsx";
import { DEFAULT_LAUNCHER_LABEL } from "../lib/branding.ts";
import {
  adjacentCorner,
  clampOffset,
  isArrowDirection,
  nearestCorner,
  posClass,
  tabPosClass,
  POSITION_LABELS,
  type Insets,
  type Position,
} from "../lib/position.ts";
import { useStatus } from "../lib/use-status.ts";

/** The floating button that opens the widget, shown with `trigger="floating"`. */
export interface LauncherProps {
  /** The viewport corner it sits in. */
  position: Position;
  /** Open the widget: the built-in flow moves on to the chooser. */
  onClick: () => void;
  /** Set when the end user may drag the button to another corner: called
   *  with the corner it is dropped nearest. Left out, the button stays put. */
  onMove?: (corner: Position) => void;
  /** Launcher button shape: `"circle"` (default), `"pill"`, or `"tab"`. */
  launcherStyle?: WidgetLauncherStyle;
  /** Short label shown inside `"pill"` and `"tab"` launchers. */
  launcherLabel?: string;
}

/** How far, in pixels, a press must travel before it is a drag rather than a
 *  click: enough to ignore a finger rolling on a tap. */
export const DRAG_THRESHOLD = 6;

interface Drag {
  pointerId: number;
  startX: number;
  startY: number;
  rect: DOMRect;
  insets: Insets;
  moved: boolean;
}

export function Launcher({
  position,
  onClick,
  onMove,
  launcherStyle = "circle",
  launcherLabel,
  onIntent,
  busy,
}: LauncherProps & { onIntent?: () => void; busy?: boolean }) {
  const drag = useRef<Drag | null>(null);
  // The click that ends a drag is not a request to open.
  const swallowClick = useRef(false);
  const [offset, setOffset] = useState<{ dx: number; dy: number } | null>(null);
  const [status, say] = useStatus();
  const trimmedLabel = launcherLabel?.trim() ?? "";
  const visibleLabel = trimmedLabel || DEFAULT_LAUNCHER_LABEL;
  const isCircle = launcherStyle === "circle";
  const shapeClass = isCircle
    ? "h-12 w-12 rounded-full"
    : launcherStyle === "pill"
      ? "h-11 gap-2 rounded-full pl-4 pr-4 text-sm font-bold whitespace-nowrap"
      : `h-10 gap-2 pl-3.5 pr-3.5 text-sm font-bold whitespace-nowrap ${position.endsWith("-right") ? "rounded-l-xl" : "rounded-r-xl"}`;
  const anchorClass = launcherStyle === "tab" ? tabPosClass(position) : posClass(position);

  const viewport = () => ({ width: window.innerWidth, height: window.innerHeight });

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (!onMove || !e.isPrimary || e.button !== 0) return;
    drag.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      rect: e.currentTarget.getBoundingClientRect(),
      insets: safeInsets(e.currentTarget),
      moved: false,
    };
    swallowClick.current = false;
    // Every move and the release come here, even ones off the 48px button
    // after a quick flick, so a drag can't be left behind half done.
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    // The button was let go somewhere we never heard of it (a context menu
    // took the release, say): a hover now is not a drag.
    if ((e.buttons & 1) === 0) return endDrag();
    const dx = e.clientX - d.startX;
    const dy = e.clientY - d.startY;
    if (!d.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      d.moved = true;
    }
    setOffset(clampOffset(d.rect, dx, dy, viewport(), d.insets));
  };

  const onPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    drag.current = null;
    setOffset(null);
    if (!d.moved) return;
    // The browser follows this pointerup with a click in the same task, if
    // it sends one at all; don't let it swallow a later, real one.
    swallowClick.current = true;
    setTimeout(() => {
      swallowClick.current = false;
    }, 0);
    const { dx, dy } = clampOffset(d.rect, e.clientX - d.startX, e.clientY - d.startY, viewport(), d.insets);
    const x = (d.rect.left + d.rect.right) / 2 + dx;
    const y = (d.rect.top + d.rect.bottom) / 2 + dy;
    onMove?.(nearestCorner(x, y, viewport(), d.insets));
  };

  const endDrag = () => {
    drag.current = null;
    setOffset(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!onMove || e.altKey || e.ctrlKey || e.metaKey || !isArrowDirection(e.key)) return;
    e.preventDefault();
    const next = adjacentCorner(position, e.key);
    if (next === position) return;
    say(`Feedback button moved to ${POSITION_LABELS[next]}`);
    onMove(next);
  };

  return (
    <>
      <button
        onClick={() => {
          if (swallowClick.current) {
            swallowClick.current = false;
            return;
          }
          onClick();
        }}
        onKeyDown={onKeyDown}
        onPointerEnter={onIntent}
        onFocus={onIntent}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={endDrag}
        onLostPointerCapture={(e) => {
          // after a pointerup, the drag is already over; otherwise drop it
          if (drag.current?.pointerId === e.pointerId) endDrag();
        }}
        aria-label={isCircle ? trimmedLabel || "Send feedback" : undefined}
        aria-busy={busy ? "true" : undefined}
        aria-keyshortcuts={onMove ? "ArrowUp ArrowDown ArrowLeft ArrowRight" : undefined}
        data-tellfix-launcher=""
        data-position={position}
        data-shape={isCircle ? undefined : launcherStyle}
        data-draggable={onMove ? "true" : undefined}
        data-dragging={offset ? "true" : undefined}
        style={offset ? { transform: `translate(${offset.dx}px, ${offset.dy}px)` } : undefined}
        className={`fixed ${anchorClass} z-[2147483647] flex ${shapeClass} items-center justify-center bg-brand text-on-brand shadow-button focus-ring hover:bg-brand-hover${onMove ? " touch-none select-none" : ""}${offset ? " cursor-grabbing" : ""}`}
      >
        <MessageSquarePlus className={isCircle ? "h-5 w-5" : "h-4 w-4 shrink-0"} />
        {!isCircle && <span>{visibleLabel}</span>}
      </button>
      {onMove && (
        // Polite, but not role="status": the fixed notice is the status here.
        <span aria-live="polite" aria-atomic="true" className="sr-only">
          {status}
        </span>
      )}
    </>
  );
}

/** The device's safe-area insets, read off a probe beside `el`: `env()` only
 *  resolves in CSS. Zero where there are none, or no CSS engine to ask. */
function safeInsets(el: Element): Insets {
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
