import { useCallback, useRef, useState } from "react";
import type { Point } from "@tellfix/core";

const DEFAULT_STEP = 16;
const LARGE_STEP = 64;
const FINE_STEP = 4;

function clampToViewport(p: Point): Point {
  const maxX = Math.max(0, window.innerWidth);
  const maxY = Math.max(0, window.innerHeight);
  return {
    x: Math.min(Math.max(0, p.x), maxX),
    y: Math.min(Math.max(0, p.y), maxY),
  };
}

function viewportCenter(): Point {
  return clampToViewport({
    x: Math.round(window.innerWidth / 2),
    y: Math.round(window.innerHeight / 2),
  });
}

export interface KeyboardReticleOptions {
  /** Whether the active tool supports keyboard reticle placement. */
  active: boolean;
  /** Called whenever the reticle moves via arrow keys. */
  onMove?: (point: Point) => void;
  /** Called when the user presses Enter or Space at the current reticle position. */
  onActivate?: (point: Point) => void;
}

export interface KeyboardReticleState {
  position: Point;
  visible: boolean;
  /** Call on pointerdown on the canvas surface so mouse clicks do not flash the reticle. */
  markPointerInteraction: () => void;
  /** Call on pointerup/pointercancel so subsequent keyboard focus always shows the reticle. */
  clearPointerInteraction: () => void;
  onFocus: (e: React.FocusEvent) => void;
  onBlur: (e: React.FocusEvent) => void;
  onKeyDown: (e: React.KeyboardEvent) => void;
}

/**
 * Shared keyboard placement reticle for annotation surfaces (`MarkupOverlay`
 * and `RecordOverlay`). Moves in 16px steps on Arrow keys (64px with Shift,
 * 4px with Alt), clamped inside the viewport, and activates on Enter or Space.
 */
export function useKeyboardReticle({
  active,
  onMove,
  onActivate,
}: KeyboardReticleOptions): KeyboardReticleState {
  const [position, setPosition] = useState<Point>(viewportCenter);
  const [focused, setFocused] = useState(false);
  const posRef = useRef<Point>(position);
  const pointerDownRef = useRef(false);

  const markPointerInteraction = useCallback(() => {
    pointerDownRef.current = true;
    setFocused(false);
  }, []);

  const clearPointerInteraction = useCallback(() => {
    pointerDownRef.current = false;
  }, []);

  const onFocus = useCallback((e: React.FocusEvent) => {
    if (e.target !== e.currentTarget) return;
    if (pointerDownRef.current) {
      pointerDownRef.current = false;
      return;
    }
    const clamped = clampToViewport(posRef.current);
    posRef.current = clamped;
    setPosition(clamped);
    setFocused(true);
  }, []);

  const onBlur = useCallback((e: React.FocusEvent) => {
    if (e.target !== e.currentTarget) return;
    setFocused(false);
  }, []);

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (!active || e.target !== e.currentTarget) return;
      if (e.metaKey || e.ctrlKey) return;

      const step = e.altKey ? FINE_STEP : e.shiftKey ? LARGE_STEP : DEFAULT_STEP;
      let dx = 0;
      let dy = 0;
      if (e.key === "ArrowLeft") dx = -step;
      else if (e.key === "ArrowRight") dx = step;
      else if (e.key === "ArrowUp") dy = -step;
      else if (e.key === "ArrowDown") dy = step;

      if (dx !== 0 || dy !== 0) {
        e.preventDefault();
        const next = clampToViewport({ x: posRef.current.x + dx, y: posRef.current.y + dy });
        posRef.current = next;
        setPosition(next);
        setFocused(true);
        onMove?.(next);
        return;
      }

      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        setFocused(true);
        onActivate?.(posRef.current);
      }
    },
    [active, onActivate, onMove],
  );

  return {
    position,
    visible: active && focused,
    markPointerInteraction,
    clearPointerInteraction,
    onFocus,
    onBlur,
    onKeyDown,
  };
}
