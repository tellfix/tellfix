import { useRef, type ComponentProps } from "react";
import * as TabsPrimitive from "@radix-ui/react-tabs";

import { cn } from "@/lib/utils";

function Tabs({ onValueChange, ...props }: ComponentProps<typeof TabsPrimitive.Root>) {
  // Radix focuses the trigger on mousedown. In controlled mode, both focus
  // and mousedown can request the same change before React commits it.
  const pending = useRef<string | null>(null);
  function change(value: string) {
    if (pending.current === value) return;
    pending.current = value;
    queueMicrotask(() => {
      pending.current = null;
    });
    onValueChange?.(value);
  }
  return <TabsPrimitive.Root data-slot="tabs" onValueChange={change} {...props} />;
}

function TabsList({ className, ...props }: ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn("flex flex-wrap items-center gap-1.5", className)}
      {...props}
    />
  );
}

function TabsTrigger({
  className,
  children,
  onClick,
  onMouseDown,
  ...props
}: ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      data-label={typeof children === "string" ? children : undefined}
      className={cn(
        "bold-width h-7 rounded-md px-2.5 text-xs text-muted focus-ring enabled:hover:bg-interactive-hover enabled:hover:text-default active:bg-interactive-hover",
        "data-[state=active]:bg-interactive-hover data-[state=active]:font-bold data-[state=active]:text-emphasis data-[state=active]:active:opacity-80",
        "disabled:pointer-events-none disabled:bg-transparent disabled:text-muted disabled:opacity-60",
        className,
      )}
      onMouseDown={(e) => {
        onMouseDown?.(e);
        // Radix focuses the tab from script, which browsers can take for the
        // keyboard and draw the focus ring; focus it as a mouse click first.
        if (!e.defaultPrevented && e.button === 0 && !e.ctrlKey) e.currentTarget.focus({ focusVisible: false });
      }}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented && e.currentTarget.getAttribute("data-state") !== "active") {
          e.currentTarget.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }));
        }
      }}
      {...props}
    >
      {children}
    </TabsPrimitive.Trigger>
  );
}

function TabsContent({ className, ...props }: ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content data-slot="tabs-content" className={cn("focus-ring", className)} {...props} />;
}

export { Tabs, TabsList, TabsTrigger, TabsContent };
