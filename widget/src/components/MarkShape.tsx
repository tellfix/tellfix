import { memo, useCallback, useEffect, useRef, type Ref } from "react";
import {
  arrowHead,
  BLUR_FALLBACK_FILL,
  penPath,
  FONT_STACK,
  STROKE_WIDTH,
  TEXT_HALO,
  TEXT_HALO_WIDTH,
  TEXT_SIZE,
  type Mark,
} from "@tellfix/core";
import { NOTE_INPUT } from "../lib/note-placement.ts";
import { useWidgetMessages } from "../lib/i18n/context.ts";
import { useDismissLayer } from "../lib/use-dismiss-layer.ts";

export interface MarkShapeProps {
  mark: Mark;
  /** True when a live pixelated canvas preview is already painted under blur marks. */
  blurLive?: boolean;
}

/** One mark as SVG, for inside an `<svg>`. Shared by the markup step and the in-recording overlay so
 *  a box drawn in one looks identical in the other - and matches the bake,
 *  which draws the same geometry onto a canvas. */
export const MarkShape = memo(function MarkShape({ mark, blurLive = false }: MarkShapeProps) {
  switch (mark.kind) {
    case "box":
      return (
        <rect
          x={mark.x}
          y={mark.y}
          width={mark.width}
          height={mark.height}
          fill="none"
          stroke={mark.color}
          strokeWidth={STROKE_WIDTH}
        />
      );

    case "blur":
      return (
        <rect
          x={mark.x}
          y={mark.y}
          width={mark.width}
          height={mark.height}
          fill={blurLive ? "none" : BLUR_FALLBACK_FILL}
          stroke={BLUR_FALLBACK_FILL}
          strokeWidth={1}
        />
      );

    case "arrow": {
      const [tip, left, right] = arrowHead(mark);
      return (
        <g>
          <line
            x1={mark.x1}
            y1={mark.y1}
            x2={mark.x2}
            y2={mark.y2}
            stroke={mark.color}
            strokeWidth={STROKE_WIDTH}
            strokeLinecap="round"
          />
          <polygon points={`${tip.x},${tip.y} ${left.x},${left.y} ${right.x},${right.y}`} fill={mark.color} />
        </g>
      );
    }

    case "pen":
      return (
        <path
          d={penPath(mark)}
          fill="none"
          stroke={mark.color}
          strokeWidth={STROKE_WIDTH}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );

    case "text":
      return (
        <text
          x={mark.x}
          y={mark.y}
          fill={mark.color}
          stroke={TEXT_HALO}
          strokeWidth={TEXT_HALO_WIDTH}
          paintOrder="stroke"
          fontFamily={FONT_STACK}
          fontSize={TEXT_SIZE}
          fontWeight={700}
        >
          {mark.text}
        </text>
      );
  }
});

/** The floating input a text mark is typed into, positioned so the text sits
 *  where the baked glyphs will land. */
export interface MarkTextInputProps {
  ref?: Ref<HTMLInputElement>;
  /** Where the text's baseline starts, in the surface's coordinates, and what
   *  has been typed so far. */
  at: { x: number; y: number; value: string };
  color: string;
  onChange: (value: string) => void;
  /** Enter. */
  onCommit: () => void;
  /** Escape. */
  onCancel: () => void;
}

export function MarkTextInput({ ref, at, color, onChange, onCommit, onCancel }: MarkTextInputProps) {
  const words = useWidgetMessages();
  const internalRef = useRef<HTMLInputElement>(null);
  const setInputRef = useCallback(
    (node: HTMLInputElement | null) => {
      internalRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [ref],
  );
  useDismissLayer(true, onCancel, 30);

  // The box mounts from the pointerdown that placed it, and that same click's
  // mousedown lands after `autoFocus` and moves focus to whatever was clicked.
  // Focus again once the click is done, so the user can type straight away.
  useEffect(() => {
    const frame = requestAnimationFrame(() => internalRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <input
      ref={setInputRef}
      autoFocus
      aria-label={words.noteLabel}
      value={at.value}
      onChange={(e) => onChange(e.target.value)}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onCommit();
        }
      }}
      placeholder={words.notePlaceholder}
      className="absolute rounded-md bg-elevated font-bold shadow-3xl focus-ring placeholder:font-normal placeholder:text-muted"
      style={{
        left: at.x - NOTE_INPUT.padding,
        top: at.y - NOTE_INPUT.baseline,
        width: NOTE_INPUT.width,
        height: NOTE_INPUT.height,
        padding: `0 ${NOTE_INPUT.padding}px`,
        color,
        // same stack the mark and the bake use, so the glyphs don't reflow the
        // moment the input is swapped for the committed text
        fontFamily: FONT_STACK,
        fontSize: TEXT_SIZE,
        // mirrors the halo the mark gets once rendered
        textShadow: `0 0 3px ${TEXT_HALO}, 0 0 3px ${TEXT_HALO}`,
      }}
    />
  );
}
