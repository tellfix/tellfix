import { useEffect, useRef, useState } from "react";
import { MessageSquarePlus } from "./launcher-icon.tsx";
import { useWidgetMessages } from "../lib/i18n/context.ts";
import { formatMessage } from "../lib/i18n/types.ts";
import { createLauncherDragController, type LauncherDragController } from "../lib/launcher-drag.ts";
import { posClass, type Position } from "../lib/position.ts";
import { useStatus } from "../lib/use-status.ts";

export { DRAG_THRESHOLD } from "../lib/launcher-drag.ts";

/** The floating button that opens the widget, shown with `trigger="floating"`. */
export interface LauncherProps {
  /** The viewport corner it sits in. */
  position: Position;
  /** Open the widget: the built-in flow moves on to the chooser. */
  onClick: () => void;
  /** Set when the end user may drag the button to another corner: called
   *  with the corner it is dropped nearest. Left out, the button stays put. */
  onMove?: (corner: Position) => void;
}

export function Launcher({
  position,
  onClick,
  onMove,
  onIntent,
  busy,
}: LauncherProps & { onIntent?: () => void; busy?: boolean }) {
  const [offset, setOffset] = useState<{ dx: number; dy: number } | null>(null);
  const [status, say] = useStatus();
  const m = useWidgetMessages();

  const latest = useRef({ position, onMove, m });
  useEffect(() => {
    latest.current = { position, onMove, m };
  });

  const dragRef = useRef<LauncherDragController | null>(null);
  const getDrag = () => {
    dragRef.current ??= createLauncherDragController({
      isEnabled: () => Boolean(latest.current.onMove),
      getPosition: () => latest.current.position,
      onOffsetChange: setOffset,
      onMove: (corner) => latest.current.onMove?.(corner),
      onAnnounce: say,
      formatAnnouncement: (corner) =>
        formatMessage(latest.current.m.launcherMoved, { corner: latest.current.m.corners[corner] }),
    });
    return dragRef.current;
  };

  return (
    <>
      <button
        onClick={() => {
          if (getDrag().shouldSwallowClick()) return;
          onClick();
        }}
        onKeyDown={(e) => getDrag().onKeyDown(e)}
        onPointerEnter={onIntent}
        onFocus={onIntent}
        onPointerDown={(e) => getDrag().onPointerDown(e)}
        onPointerMove={(e) => getDrag().onPointerMove(e)}
        onPointerUp={(e) => getDrag().onPointerUp(e)}
        onPointerCancel={() => getDrag().onPointerCancel()}
        onLostPointerCapture={(e) => getDrag().onLostPointerCapture(e)}
        aria-label={m.launcherLabel}
        aria-busy={busy ? "true" : undefined}
        aria-keyshortcuts={onMove ? "ArrowUp ArrowDown ArrowLeft ArrowRight" : undefined}
        data-tellfix-launcher=""
        data-position={position}
        data-draggable={onMove ? "true" : undefined}
        data-dragging={offset ? "true" : undefined}
        style={offset ? { transform: `translate(${offset.dx}px, ${offset.dy}px)` } : undefined}
        className={`fixed ${posClass(position)} z-[2147483647] flex h-12 w-12 items-center justify-center rounded-full bg-brand text-on-brand shadow-button focus-ring hover:bg-brand-hover${onMove ? " touch-none select-none" : ""}${offset ? " cursor-grabbing" : ""}`}
      >
        <MessageSquarePlus className="h-5 w-5" />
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
