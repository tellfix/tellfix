import * as React from "react";
import * as ToggleGroupPrimitive from "@radix-ui/react-toggle-group";

import { cn } from "@/lib/utils";

function ToggleGroup({ className, ...props }: React.ComponentProps<typeof ToggleGroupPrimitive.Root>) {
  return (
    <ToggleGroupPrimitive.Root
      data-slot="toggle-group"
      className={cn("flex flex-wrap items-center gap-1", className)}
      {...props}
    />
  );
}

function ToggleGroupItem({ className, ...props }: React.ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  return (
    <ToggleGroupPrimitive.Item
      data-slot="toggle-group-item"
      className={cn(
        "rounded-md px-3 py-1 text-xs text-muted focus-ring enabled:data-[state=off]:hover:text-emphasis active:bg-interactive-hover active:text-emphasis",
        "data-[state=on]:bg-interactive-hover data-[state=on]:text-emphasis data-[state=on]:active:opacity-80",
        "disabled:pointer-events-none disabled:bg-transparent disabled:text-muted disabled:opacity-60",
        className,
      )}
      {...props}
    />
  );
}

/**
 * Single-selection filter bar built on Radix ToggleGroup.
 *
 * Uses Radix's multiple mode under the hood while enforcing single selection so
 * items remain native `<button>` elements with programmatic `aria-pressed` state
 * inside a named `role="group"` with roving keyboard focus.
 */
function FilterToggleGroup<T extends string>({
  value,
  onValueChange,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof ToggleGroupPrimitive.Root>, "type" | "value" | "defaultValue" | "onValueChange"> & {
  value: T;
  onValueChange: (value: T) => void;
}) {
  return (
    <ToggleGroupPrimitive.Root
      type="multiple"
      role="group"
      data-slot="filter-toggle-group"
      value={value ? [value] : []}
      onValueChange={(next) => {
        const picked = next.find((v) => v !== value);
        if (picked) onValueChange(picked as T);
      }}
      className={cn("flex flex-wrap items-center gap-1", className)}
      {...props}
    >
      {children}
    </ToggleGroupPrimitive.Root>
  );
}

function FilterToggleItem({ className, ...props }: React.ComponentProps<typeof ToggleGroupPrimitive.Item>) {
  return <ToggleGroupItem data-slot="filter-toggle-item" className={className} {...props} />;
}

export { ToggleGroup, ToggleGroupItem, FilterToggleGroup, FilterToggleItem };
