import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { boxOf, onScreen, placePopover, useViewportTick, type Rect } from "../lib/anchor.ts";
import { popoverFitClass } from "../lib/position.ts";
import { pageOf, pinElement, visibleName, type CommentPin } from "../lib/comment-pins.ts";
import { getTabbableElements, useFocusTrap } from "../lib/modal-focus.ts";
import { useWidgetMessages } from "../lib/i18n/context.ts";
import { formatMessage } from "../lib/i18n/types.ts";
import { useDismissLayer } from "../lib/use-dismiss-layer.ts";
import { CompactActionButton } from "./Buttons.tsx";
import { PanelHeader } from "./PanelHeader.tsx";
import { ScrollRegion } from "./ScrollRegion.tsx";

const PIN = 24;
const CARD = { width: 288, height: 180 };

/** The comments made in this session, each a numbered pin at the top-right
 *  corner of what it is about, on the page it was left on. They follow
 *  their elements as the page scrolls, resizes or re-renders, and hide while
 *  those are off screen. Clicking one shows its comment. */
export function CommentPins({ pins, onRemove }: { pins: readonly CommentPin[]; onRemove: (id: string) => void }) {
  const m = useWidgetMessages();
  // A timer too, for layout that moves without a scroll or resize.
  useViewportTick(1000, pins.length > 0);
  const [open, setOpen] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  // Where focus goes when the open card closes: its pin, or after a
  // removal the next pin left. Null after a click outside, which already
  // put focus where the user clicked.
  const restoreTo = useRef<HTMLElement | null>(null);
  const here = pageOf();
  const viewport = { width: window.innerWidth, height: window.innerHeight };

  const toggle = (id: string) => {
    restoreTo.current = buttons.current.get(id) ?? null;
    setOpen(open === id ? null : id);
  };

  const close = (id: string, restoreFocus = true) => {
    restoreTo.current = restoreFocus ? (buttons.current.get(id) ?? null) : null;
    setOpen(null);
  };

  const remove = (id: string) => {
    // The pin after it, else the one before. With none left, the widget's
    // first control outside the pins: the launcher, the pick bar while
    // commenting, or the open panel.
    const ids = pins.map((p) => p.id);
    const i = ids.indexOf(id);
    const nearest = [...ids.slice(i + 1), ...ids.slice(0, i).reverse()];
    const next = nearest.map((n) => buttons.current.get(n)).find((b) => b !== undefined);
    const root = rootRef.current?.getRootNode();
    restoreTo.current = next ?? (root instanceof ShadowRoot ? (getTabbableElements(root)[0] ?? null) : null);
    setOpen(null);
    onRemove(id);
  };

  return (
    // Marked so the widget's focus handling (lib/modal-focus.ts) leaves pins out.
    <div ref={rootRef} data-tellfix-pins="" className="contents">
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
              aria-label={`${formatMessage(m.commentNumber, { n })}: ${pin.text}`}
              title={pin.text}
              onClick={() => toggle(pin.id)}
              className="fixed z-[2147483645] flex h-6 w-6 items-center justify-center rounded-full border-2 border-default bg-brand text-xs font-bold text-on-brand shadow-3xl focus-ring hover:bg-brand-hover active:bg-brand-hover pointer-coarse:before:absolute pointer-coarse:before:-inset-[12px] pointer-coarse:before:content-['']"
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
                onRemove={() => remove(pin.id)}
                restoreFocus={() => restoreTo.current}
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
  restoreFocus,
}: {
  pin: CommentPin;
  n: number;
  anchor: Rect;
  viewport: { width: number; height: number };
  getTrigger: () => HTMLButtonElement | null;
  onClose: (restoreFocus: boolean) => void;
  onRemove: () => void;
  /** Where focus goes when the card closes, asked as it closes. */
  restoreFocus: () => HTMLElement | null;
}) {
  const m = useWidgetMessages();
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
  useFocusTrap(ref, restoreFocus);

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
      aria-modal="true"
      aria-labelledby={title}
      className={`fixed z-[2147483647] w-72 ${popoverFitClass()} rounded-2xl bg-elevated p-4 shadow-3xl`}
      style={at}
    >
      <PanelHeader
        title={formatMessage(m.commentNumber, { n })}
        titleId={title}
        onClose={() => onClose(true)}
        closeLabel={m.commentClose}
        closeAutoFocus
        className="mb-2"
      />
      {pin.comment.quote ? (
        <ScrollRegion
          label={m.commentQuotedText}
          className="mb-2 max-h-16 overflow-y-auto rounded-lg bg-background p-2"
        >
          <blockquote className="text-xs text-default [overflow-wrap:anywhere]">
            &ldquo;{pin.comment.quote}&rdquo;
          </blockquote>
        </ScrollRegion>
      ) : (
        visibleName(pin.comment.element, m) && (
          <p className="mb-2 text-xs text-muted [overflow-wrap:anywhere]">{visibleName(pin.comment.element, m)}</p>
        )
      )}
      <ScrollRegion label={m.commentText} className="max-h-32 overflow-y-auto rounded-lg">
        <p className="text-sm text-emphasis [overflow-wrap:anywhere] whitespace-pre-wrap">{pin.text}</p>
      </ScrollRegion>
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-xs text-muted">{m.commentSentStatus}</span>
        <CompactActionButton onClick={onRemove} className="text-muted hover:text-emphasis">
          {m.commentRemovePin}
        </CompactActionButton>
      </div>
    </div>
  );
}
