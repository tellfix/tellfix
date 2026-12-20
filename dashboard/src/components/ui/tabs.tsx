import { createContext, useContext, type ComponentProps } from "react";
import * as TabsPrimitive from "@radix-ui/react-tabs";

import { cn } from "@/lib/utils";

const TabsActivationContext = createContext<((value: string) => void) | undefined>(undefined);

function Tabs({ className, onValueChange, ...props }: ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsActivationContext.Provider value={onValueChange}>
      <TabsPrimitive.Root data-slot="tabs" className={cn(className)} onValueChange={onValueChange} {...props} />
    </TabsActivationContext.Provider>
  );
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

function TabsTrigger({ className, onClick, value, disabled, ...props }: ComponentProps<typeof TabsPrimitive.Trigger>) {
  const onValueChange = useContext(TabsActivationContext);
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      value={value}
      disabled={disabled}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented && !disabled) {
          onValueChange?.(value);
        }
      }}
      className={cn(
        "h-7 rounded-md px-2.5 text-xs text-muted focus-ring hover:bg-interactive-hover hover:text-default",
        "data-[state=active]:bg-interactive-hover data-[state=active]:font-bold data-[state=active]:text-emphasis",
        "disabled:pointer-events-none disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

function TabsContent({ className, ...props }: ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content data-slot="tabs-content" className={cn("focus-ring", className)} {...props} />;
}

export { Tabs, TabsList, TabsTrigger, TabsContent };
