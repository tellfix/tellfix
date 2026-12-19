import type { Point } from "@tellfix/core";

export interface KeyboardReticleProps {
  /** Current reticle coordinates in viewport CSS pixels. */
  position: Point;
  /** Whether the keyboard crosshair reticle should be drawn. */
  visible: boolean;
  /** Active two-point start anchor, if any. */
  anchor: Point | null;
  /** Active mark colour for the anchor indicator border. */
  color: string;
}

const ARM = 12;
const GAP = 3;

/**
 * High-contrast SVG overlay for two-point placement anchors and the keyboard
 * crosshair reticle. Rendered inside the drawing surface's `<svg>`.
 */
export function KeyboardReticle({ position, visible, anchor, color }: KeyboardReticleProps) {
  if (!visible && !anchor) return null;

  return (
    <g aria-hidden="true">
      {anchor && (
        <g data-tellfix-anchor="true">
          <rect
            x={anchor.x - 5}
            y={anchor.y - 5}
            width={10}
            height={10}
            fill="#ffffff"
            stroke="#000000"
            strokeWidth={3}
          />
          <rect
            x={anchor.x - 5}
            y={anchor.y - 5}
            width={10}
            height={10}
            fill="#ffffff"
            stroke={color}
            strokeWidth={2}
          />
        </g>
      )}
      {visible && (
        <g data-tellfix-reticle="true" data-x={position.x} data-y={position.y}>
          {/* Dark outer halo for contrast on light backgrounds */}
          <line
            x1={position.x - ARM}
            y1={position.y}
            x2={position.x - GAP}
            y2={position.y}
            stroke="#000000"
            strokeWidth={4}
            strokeLinecap="round"
          />
          <line
            x1={position.x + GAP}
            y1={position.y}
            x2={position.x + ARM}
            y2={position.y}
            stroke="#000000"
            strokeWidth={4}
            strokeLinecap="round"
          />
          <line
            x1={position.x}
            y1={position.y - ARM}
            x2={position.x}
            y2={position.y - GAP}
            stroke="#000000"
            strokeWidth={4}
            strokeLinecap="round"
          />
          <line
            x1={position.x}
            y1={position.y + GAP}
            x2={position.x}
            y2={position.y + ARM}
            stroke="#000000"
            strokeWidth={4}
            strokeLinecap="round"
          />
          <circle cx={position.x} cy={position.y} r={3} fill="none" stroke="#000000" strokeWidth={3} />

          {/* Bright inner crosshair for contrast on dark backgrounds */}
          <line
            x1={position.x - ARM}
            y1={position.y}
            x2={position.x - GAP}
            y2={position.y}
            stroke="#ffffff"
            strokeWidth={2}
            strokeLinecap="round"
          />
          <line
            x1={position.x + GAP}
            y1={position.y}
            x2={position.x + ARM}
            y2={position.y}
            stroke="#ffffff"
            strokeWidth={2}
            strokeLinecap="round"
          />
          <line
            x1={position.x}
            y1={position.y - ARM}
            x2={position.x}
            y2={position.y - GAP}
            stroke="#ffffff"
            strokeWidth={2}
            strokeLinecap="round"
          />
          <line
            x1={position.x}
            y1={position.y + GAP}
            x2={position.x}
            y2={position.y + ARM}
            stroke="#ffffff"
            strokeWidth={2}
            strokeLinecap="round"
          />
          <circle cx={position.x} cy={position.y} r={3} fill="none" stroke="#ffffff" strokeWidth={1.5} />
        </g>
      )}
    </g>
  );
}
