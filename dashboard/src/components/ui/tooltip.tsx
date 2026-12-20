import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";

import { formatShortcutHint, useShortcutMode } from "@/lib/keys";
import { cn } from "@/lib/utils";

type ActiveTipContextValue = {
  setActive: (id: string, close: () => void) => void;
  clearActive: (id: string) => void;
  closeOther: (id: string) => void;
};

const ActiveTipContext = createContext<ActiveTipContextValue | null>(null);

/**
 * One for the app. The first tooltip waits a beat, so sweeping the pointer
 * across the screen doesn't flash them; once one is up, the next control's
 * shows at once, since the pointer is now reading along a row of them.
 */
export function TooltipProvider({ children }: { children: ReactNode }) {
  const activeRef = useRef<{ id: string; close: () => void } | null>(null);

  const setActive = useCallback((id: string, close: () => void) => {
    activeRef.current = { id, close };
  }, []);

  const clearActive = useCallback((id: string) => {
    if (activeRef.current?.id === id) {
      activeRef.current = null;
    }
  }, []);

  const closeOther = useCallback((id: string) => {
    const active = activeRef.current;
    if (!active || active.id === id) return;
    activeRef.current = null;
    flushSync(() => {
      active.close();
    });
  }, []);

  const value = useMemo(() => ({ setActive, clearActive, closeOther }), [setActive, clearActive, closeOther]);

  return (
    // Keep hoverable content enabled (Radix default) so low-vision and pointer
    // users can move over tooltip text without dismissing it (WCAG 2.2 SC 1.4.13).
    // ActiveTipContext closes an open tooltip when the pointer enters another
    // trigger so Radix's hoverable grace area does not hold the previous tooltip
    // open over adjacent controls.
    <ActiveTipContext.Provider value={value}>
      <TooltipPrimitive.Provider delayDuration={500} skipDelayDuration={400}>
        {children}
      </TooltipPrimitive.Provider>
    </ActiveTipContext.Provider>
  );
}

/** A key, as the screen writes it beside what it does. */
export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd className={cn("text-xs text-muted", className)}>{children}</kbd>;
}

/**
 * What a control does, and its key if it has one, on hover or keyboard focus.
 * Touch never opens it. `open` and `onOpenChange` take it over, for a trigger
 * that also opens a menu.
 */
export function Tip({
  label,
  keys,
  side = "bottom",
  open,
  onOpenChange,
  children,
}: {
  label: string;
  /** The shortcut, e.g. "J"; space-separated for a sequence. */
  keys?: string;
  side?: "top" | "bottom" | "left" | "right";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  const activeTip = useContext(ActiveTipContext);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = open !== undefined;
  const resolvedOpen = isControlled ? open : uncontrolledOpen;

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [isControlled, onOpenChange],
  );

  const close = useCallback(() => {
    handleOpenChange(false);
  }, [handleOpenChange]);

  useEffect(() => {
    if (!activeTip || !resolvedOpen) {
      activeTip?.clearActive(id);
      return undefined;
    }
    activeTip.setActive(id, close);
    return () => activeTip.clearActive(id);
  }, [activeTip, id, resolvedOpen, close]);

  const handlePointerEnter = useCallback(
    (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      activeTip?.closeOther(id);
    },
    [activeTip, id],
  );

  const mode = useShortcutMode();
  const formattedKeys = keys
    ? keys
        .split(" ")
        .map((k) => (k.length === 1 ? formatShortcutHint(k, mode) : k))
        .filter((k): k is string => Boolean(k))
    : [];

  return (
    <TooltipPrimitive.Root open={resolvedOpen} onOpenChange={handleOpenChange}>
      <TooltipPrimitive.Trigger asChild onPointerEnter={handlePointerEnter} onPointerMove={handlePointerEnter}>
        {children}
      </TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
          // Portal events still bubble to the trigger's React ancestors, including report links.
          onClick={(event) => event.stopPropagation()}
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className="z-50 flex select-none items-center gap-2 rounded-md border border-default bg-elevated px-2 py-1 text-xs text-emphasis shadow-3xl"
        >
          {label}
          {formattedKeys.length > 0 && (
            <span className="flex gap-1">
              {formattedKeys.map((k) => (
                <Kbd key={k}>{k}</Kbd>
              ))}
            </span>
          )}
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Portal>
    </TooltipPrimitive.Root>
  );
}
