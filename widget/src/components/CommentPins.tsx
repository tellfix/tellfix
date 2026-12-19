import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { boxOf, onScreen, placePopover, useViewportTick, type Rect } from "../lib/anchor.ts";
import { pageOf, pinElement, visibleName, type CommentPin } from "../lib/comment-pins.ts";
import { useDismissLayer } from "../lib/use-dismiss-layer.ts";
import { X } from "./icons.tsx";

const PIN = 24;
const CARD = { width: 288, height: 180 };

/** The comments made in this session, each a numbered pin at the top-right
 *  corner of what it is about, on the page it was left on. They follow
 *  their elements as the page scrolls, resizes or re-renders, and hide while
 *  those are off screen. Clicking one shows its comment. */
export function CommentPins({
  pins,
  onRemove,
}: {
  pins: readonly CommentPin[];
  onRemove: (id: string) => void;
}) {
  // A timer too, for layout that moves without a scroll or resize.
  useViewportTick(1000, pins.length > 0);
  const [open, setOpen] = useState<string | null>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const here = pageOf();
  const viewport = { width: window.innerWidth, height: window.innerHeight };

  const close = (id: string, restoreFocus = true) => {
    setOpen(null);
    if (restoreFocus) buttons.current.get(id)?.focus();
  };

  return (
    // Marked so the widget's focus handling (lib/modal-focus.ts) leaves pins out.
    <div data-tellfix-pins="" className="contents">
      {pins.map((pin, i) => {
        if (pin.page !== here) return null;
        const el = pinElement(pin);
        const box = el && boxOf(el);
        if (!box || !onScreen(box, viewport)) return null;
        const n = i + 1;
        const at = {
          x: Math.min(Math.max(box.x + box.width - PIN / 2, 4), viewport.width - PIN - 4),
          y: Math.min(Math.max(box.y - PIN / 2, 4), viewport.height - PIN - 4),
          width: PIN,
          height: PIN,
        };
        const expanded = open === pin.id;
        return (
          <div key={pin.id}>
            <button
              type="button"
              ref={(b) => {
                if (b) buttons.current.set(pin.id, b);
                else buttons.current.delete(pin.id);
              }}
              aria-expanded={expanded}
              aria-label={`Comment ${n}: ${pin.text}`}
              title={pin.text}
              onClick={() => setOpen(expanded ? null : pin.id)}
              className="fixed z-[2147483645] flex h-6 w-6 items-center justify-center rounded-full border-2 border-default bg-brand text-xs font-bold text-on-brand shadow-3xl outline-none hover:bg-brand-hover focus-visible:ring-[3px] focus-visible:ring-focus"
              style={{ left: at.x, top: at.y }}
            >
              {n}
            </button>
            {expanded && (
              <PinCard
                pin={pin}
                n={n}
                anchor={at}
                viewport={viewport}
                getTrigger={() => buttons.current.get(pin.id) ?? null}
                onClose={(restoreFocus) => close(pin.id, restoreFocus)}
                onRemove={() => onRemove(pin.id)}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

function PinCard({
  pin,
  n,
  anchor,
  viewport,
  getTrigger,
  onClose,
  onRemove,
}: {
  pin: CommentPin;
  n: number;
  anchor: Rect;
  viewport: { width: number; height: number };
  getTrigger: () => HTMLButtonElement | null;
  onClose: (restoreFocus: boolean) => void;
  onRemove: () => void;
}) {
  const title = useId();
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(CARD);
  const onCloseRef = useRef(onClose);
  const getTriggerRef = useRef(getTrigger);
  useEffect(() => {
    onCloseRef.current = onClose;
    getTriggerRef.current = getTrigger;
  });

  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (r?.width && r.height) {
      setSize((prev) =>
        prev.width === r.width && prev.height === r.height ? prev : { width: r.width, height: r.height },
      );
    }
    // The card wraps to the viewport's width: measure again when it changes.
  }, [pin.id, pin.text, pin.comment.quote, viewport.width, viewport.height]);

  useDismissLayer(true, () => onCloseRef.current(true), 15);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const path = e.composedPath();
      const card = ref.current;
      const trigger = getTriggerRef.current();
      if (card && path.includes(card)) return;
      if (trigger && path.includes(trigger)) return;
      onCloseRef.current(false);
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => window.removeEventListener("pointerdown", onPointerDown, true);
  }, []);

  const at = placePopover(anchor, size, viewport);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-labelledby={title}
      className="fixed z-[2147483646] w-72 max-w-[calc(100%-1rem)] rounded-2xl bg-elevated p-4 shadow-3xl"
      style={at}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span id={title} className="text-sm font-bold text-emphasis">
          Comment {n}
        </span>
        <button
          type="button"
          onClick={() => onClose(true)}
          aria-label="Close comment"
          autoFocus
          className="rounded-md text-muted outline-none hover:text-emphasis focus-visible:ring-[3px] focus-visible:ring-focus"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      {pin.comment.quote ? (
        <blockquote className="mb-2 max-h-16 overflow-y-auto rounded-lg bg-background p-2 text-xs text-default [overflow-wrap:anywhere]">
          &ldquo;{pin.comment.quote}&rdquo;
        </blockquote>
      ) : (
        visibleName(pin.comment.element) && (
          <p className="mb-2 text-xs text-muted [overflow-wrap:anywhere]">{visibleName(pin.comment.element)}</p>
        )
      )}
      <p className="max-h-32 overflow-y-auto text-sm text-emphasis [overflow-wrap:anywhere] whitespace-pre-wrap">{pin.text}</p>
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-xs text-muted">Sent</span>
        <button
          type="button"
          onClick={onRemove}
          className="rounded-md text-xs text-muted outline-none hover:text-emphasis focus-visible:ring-[3px] focus-visible:ring-focus"
        >
          Remove pin
        </button>
      </div>
    </div>
  );
}
