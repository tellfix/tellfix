export type Position = "bottom-right" | "bottom-left" | "top-right" | "top-left";

/** Each viewport edge 1.25rem in, plus the device's safe area on that side, so
 *  on a phone page that draws under the notch or the home indicator
 *  (`viewport-fit=cover`) nothing is parked beneath them. Elsewhere the safe
 *  area is 0. Whole class names, for Tailwind's scanner. */
const EDGE = {
  top: "top-[calc(1.25rem+env(safe-area-inset-top,0px))]",
  bottom: "bottom-[calc(1.25rem+env(safe-area-inset-bottom,0px))]",
  left: "left-[calc(1.25rem+env(safe-area-inset-left,0px))]",
  right: "right-[calc(1.25rem+env(safe-area-inset-right,0px))]",
} as const;

const edges = (p: Position) => p.split("-") as ["top" | "bottom", "left" | "right"];

/** Tailwind anchor classes for a fixed element pinned to a viewport corner. */
export function posClass(p: Position): string {
  const [v, h] = edges(p);
  return `${EDGE[v]} ${EDGE[h]}`;
}

const TAB_EDGE = {
  left: "left-[env(safe-area-inset-left,0px)]",
  right: "right-[env(safe-area-inset-right,0px)]",
} as const;

/** Tailwind anchor classes for a side-tab launcher flush with the left or right edge. */
export function tabPosClass(p: Position): string {
  const [v, h] = edges(p);
  return `${EDGE[v]} ${TAB_EDGE[h]}`;
}

/** At most the viewport height less both 1.25rem margins and both safe areas. */
export const PANEL_MAX_HEIGHT =
  "max-h-[calc(100dvh-2.5rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))]";

/** At most the viewport less both 1.25rem margins and both safe areas. Width
 *  is a percentage of the fixed containing block, which unlike `100vw` leaves
 *  out a classic scrollbar; height is `dvh`, which tracks a phone's URL bar. */
const FIT = `${PANEL_MAX_HEIGHT} max-w-[calc(100%-2.5rem-env(safe-area-inset-left,0px)-env(safe-area-inset-right,0px))]`;

/**
 * The frame every corner panel shares (chooser, composers, result): pinned at
 * `p` and never larger than the screen. It appears in place, without motion. A 24rem
 * composer is wider than a 375px phone, and taller than a phone held sideways,
 * so it narrows to the viewport and scrolls inside itself rather than putting
 * its header or Send out of reach.
 */
export function panelClass(p: Position): string {
  return `fixed ${posClass(p)} z-[2147483647] ${FIT} overflow-y-auto overscroll-contain`;
}

/** At most the viewport width less both 0.5rem (8px) margins and both safe
 *  areas, matching `MARGIN = 8` in `anchor.ts`. Whole class name, for
 *  Tailwind's scanner. */
const POPOVER_MAX_WIDTH = "max-w-[calc(100%-1rem-env(safe-area-inset-left,0px)-env(safe-area-inset-right,0px))]";

/** At most the viewport less both 0.5rem (8px) margins and both safe areas,
 *  matching `MARGIN = 8` in `anchor.ts`. Whole class names, for Tailwind's
 *  scanner. */
const POPOVER_FIT = `max-h-[calc(100dvh-1rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] ${POPOVER_MAX_WIDTH}`;

/**
 * Viewport fit and contained vertical scroll shared by anchored comment
 * dialogs (`Popover`, `PinCard`), so short or zoomed viewports never clip
 * their header or bottom action off screen.
 */
export function popoverFitClass(): string {
  // The scroll padding is the dialogs' own: focus rings at the edge stay whole.
  return `${POPOVER_FIT} scroll-py-4 overflow-y-auto overscroll-contain`;
}

export const POSITIONS: readonly Position[] = ["bottom-right", "bottom-left", "top-right", "top-left"];

export const POSITION_LABELS: Readonly<Record<Position, string>> = {
  "top-left": "Top left",
  "top-right": "Top right",
  "bottom-left": "Bottom left",
  "bottom-right": "Bottom right",
};

export type ArrowDirection = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

export const isArrowDirection = (key: string): key is ArrowDirection =>
  key === "ArrowUp" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowRight";

/** Corner reached by nudging `current` with an arrow key. */
export function adjacentCorner(current: Position, key: ArrowDirection): Position {
  const [v, h] = edges(current);
  if (key === "ArrowUp") return `top-${h}`;
  if (key === "ArrowDown") return `bottom-${h}`;
  if (key === "ArrowLeft") return `${v}-left`;
  return `${v}-right`;
}

export const isPosition = (value: unknown): value is Position =>
  typeof value === "string" && (POSITIONS as readonly string[]).includes(value);

/** The device's safe-area insets, in pixels. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * The corner a point is closest to, judged against the part of the viewport
 * clear of the notch and the home indicator: a point just under a tall top
 * inset is still in the top half of what the user can see.
 */
export function nearestCorner(
  x: number,
  y: number,
  viewport: { width: number; height: number },
  insets: Insets = NO_INSETS,
): Position {
  const midX = insets.left + (viewport.width - insets.left - insets.right) / 2;
  const midY = insets.top + (viewport.height - insets.top - insets.bottom) / 2;
  return `${y < midY ? "top" : "bottom"}-${x < midX ? "left" : "right"}`;
}

/**
 * How far a box may be moved by (`dx`, `dy`) and stay wholly inside the
 * viewport less its safe areas, so a drag can't lose the launcher off-screen
 * or under the notch.
 */
export function clampOffset(
  rect: { left: number; top: number; right: number; bottom: number },
  dx: number,
  dy: number,
  viewport: { width: number; height: number },
  insets: Insets = NO_INSETS,
): { dx: number; dy: number } {
  const clamp = (d: number, lo: number, hi: number) => Math.min(Math.max(d, lo), Math.max(lo, hi));
  return {
    dx: clamp(dx, insets.left - rect.left, viewport.width - insets.right - rect.right),
    dy: clamp(dy, insets.top - rect.top, viewport.height - insets.bottom - rect.bottom),
  };
}
