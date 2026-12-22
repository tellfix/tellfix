import { useEffect, useState } from "react";
import type { CommentTarget } from "@tellfix/core";

/** A box in viewport coordinates. */
export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where `target` is on screen now. A selection is boxed by its text; jsdom,
 *  which lays nothing out, falls back to the element holding it. */
export function boxOf(target: CommentTarget): Rect {
  let r: DOMRect | undefined;
  if ("nodeType" in target) r = target.getBoundingClientRect();
  else if (typeof target.getBoundingClientRect === "function") r = target.getBoundingClientRect();
  else {
    const node = target.commonAncestorContainer;
    const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
    r = el?.getBoundingClientRect();
  }
  return { x: r?.left ?? 0, y: r?.top ?? 0, width: r?.width ?? 0, height: r?.height ?? 0 };
}

const GAP = 8;
const MARGIN = 8;

/**
 * Where a popover of `size` goes beside `anchor`: below it, or above when
 * only that fits, left-aligned with it, and always inside the viewport, so
 * an anchor at an edge, or scrolled half out of view, never takes the form
 * off screen. `openedHeight`, when the popover has grown since it opened,
 * keeps it on the side it opened on.
 */
export function placePopover(
  anchor: Rect,
  size: { width: number; height: number },
  viewport: { width: number; height: number },
  openedHeight = size.height,
): { left: number; top: number } {
  const below = anchor.y + anchor.height + GAP;
  const above = anchor.y - GAP - size.height;
  const fitsBelow = below + openedHeight <= viewport.height - MARGIN;
  const fitsAbove = anchor.y - GAP - openedHeight >= MARGIN;
  const top = fitsBelow || !fitsAbove ? below : above;
  const clamp = (v: number, max: number) => Math.max(MARGIN, Math.min(v, max));
  return {
    left: clamp(anchor.x, viewport.width - size.width - MARGIN),
    top: clamp(top, viewport.height - size.height - MARGIN),
  };
}

/** Whether a box is at least partly on screen and has a size. */
export function onScreen(r: Rect, viewport = { width: window.innerWidth, height: window.innerHeight }): boolean {
  if (r.width === 0 && r.height === 0) return false;
  return r.x < viewport.width && r.y < viewport.height && r.x + r.width > 0 && r.y + r.height > 0;
}

/**
 * Renders the component again, once a frame at most, whenever the page
 * scrolls (any scroller in it, not only the window) or the viewport resizes,
 * so what is anchored to the page's elements follows them. `everyMs` also
 * re-renders on a timer, for layout that moves with neither, like content
 * loading in above. Pass `enabled = false` to pause all listeners and timers.
 */
export function useViewportTick(everyMs?: number, enabled = true): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let frame = 0;
    const bump = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => setTick((t) => t + 1));
    };
    window.addEventListener("scroll", bump, { capture: true, passive: true });
    window.addEventListener("resize", bump);
    const timer = everyMs ? setInterval(bump, everyMs) : undefined;
    return () => {
      cancelAnimationFrame(frame);
      clearInterval(timer);
      window.removeEventListener("scroll", bump, { capture: true });
      window.removeEventListener("resize", bump);
    };
  }, [everyMs, enabled]);
}
