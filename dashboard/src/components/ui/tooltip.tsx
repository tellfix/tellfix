import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import type { ReactNode } from "react";

import { formatShortcutHint, useShortcutMode } from "@/lib/keys";
import { cn } from "@/lib/utils";

/**
 * One for the app. The first tooltip waits a beat, so sweeping the pointer
 * across the screen doesn't flash them; once one is up, the next control's
 * shows at once, since the pointer is now reading along a row of them.
 */
export function TooltipProvider({ children }: { children: ReactNode }) {
  return (
    // Nothing in a tooltip is clicked, so it doesn't stay up while the pointer
    // heads its way: that would hold it open over the next control along.
    <TooltipPrimitive.Provider delayDuration={500} skipDelayDuration={400} disableHoverableContent>
      {children}
    </TooltipPrimitive.Provider>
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
  const mode = useShortcutMode();
  const formattedKeys = keys
    ? keys
        .split(" ")
        .map((k) => (k.length === 1 ? formatShortcutHint(k, mode) : k))
        .filter((k): k is string => Boolean(k))
    : [];

  return (
    <TooltipPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <TooltipPrimitive.Trigger asChild>{children}</TooltipPrimitive.Trigger>
      <TooltipPrimitive.Portal>
        <TooltipPrimitive.Content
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
