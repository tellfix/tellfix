import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { boxOf, onScreen, placePopover, useViewportTick, type Rect } from "../lib/anchor.ts";
import { pageOf, pinElement, visibleName, type CommentPin } from "../lib/comment-pins.ts";
import { useFocusTrap } from "../lib/modal-focus.ts";
import { useDismissLayer } from "../lib/use-dismiss-layer.ts";
import { PanelHeader } from "./PanelHeader.tsx";

const PIN = 24;
const CARD = { width: 288, height: 180 };

type PendingFocus =
  | { kind: "pin"; id: string }
  | { kind: "after-remove"; nextIds: string[] };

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
  const rootRef = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const pendingFocusRef = useRef<PendingFocus | null>(null);
  const here = pageOf();
  const viewport = { width: window.innerWidth, height: window.innerHeight };

  const close = (id: string, restoreFocus = true) => {
    if (restoreFocus) pendingFocusRef.current = { kind: "pin", id };
    setOpen(null);
  };

  const handleRemove = (id: string) => {
    const visibleIds = pins.filter((p) => p.page === here).map((p) => p.id);
    const idx = visibleIds.indexOf(id);
    const nextIds: string[] = [];
    if (idx !== -1) {
      for (let j = idx + 1; j < visibleIds.length; j++) {
        const candidate = visibleIds[j];
        if (candidate) nextIds.push(candidate);
      }
      for (let j = idx - 1; j >= 0; j--) {
        const candidate = visibleIds[j];
        if (candidate) nextIds.push(candidate);
      }
    }
    pendingFocusRef.current = { kind: "after-remove", nextIds };
    setOpen(null);
    onRemove(id);
  };

  // Runs after PinCard unmounts (so useFocusTrap's focusin guard is detached).
  useLayoutEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    pendingFocusRef.current = null;

    if (pending.kind === "pin") {
      buttons.current.get(pending.id)?.focus();
      return;
    }

    for (const nextId of pending.nextIds) {
      const btn = buttons.current.get(nextId);
      if (btn && btn.isConnected) {
        btn.focus();
        return;
      }
    }

    // No remaining pins: move focus to PickBar (while commenting) or Launcher.
    const rootNode = rootRef.current?.getRootNode();
    if (rootNode instanceof ShadowRoot || rootNode instanceof Document) {
      const fallback =
        rootNode.querySelector<HTMLElement>('button[aria-label="Stop commenting"]') ??
        rootNode.querySelector<HTMLElement>('button[aria-label="Send feedback"]');
      fallback?.focus();
    }
  }, [open, pins]);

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
                onRemove={() => handleRemove(pin.id)}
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
  useFocusTrap(ref, { restoreFocus: false });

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
      className="fixed z-[2147483646] w-72 max-w-[calc(100%-1rem)] rounded-2xl bg-elevated p-4 shadow-3xl"
      style={at}
    >
      <PanelHeader
        title={`Comment ${n}`}
        titleId={title}
        onClose={() => onClose(true)}
        closeLabel="Close comment"
        closeAutoFocus
        className="mb-2"
      />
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
