import type { ComponentProps } from "react";

import { cn } from "@/lib/utils";

export interface SwitchProps extends Omit<ComponentProps<"button">, "type" | "role" | "aria-checked" | "onChange"> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Visual style: "default" for rounded settings toggles, "square" for compact popover toggles. */
  variant?: "default" | "square";
  /** Refuses a change without `disabled`, which would drop keyboard focus. */
  busy?: boolean;
}

export function Switch({
  checked,
  onCheckedChange,
  variant = "default",
  busy = false,
  disabled,
  className,
  onClick,
  "aria-disabled": ariaDisabled,
  ...props
}: SwitchProps) {
  const isSquare = variant === "square";

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      aria-disabled={busy || ariaDisabled || undefined}
      onClick={(e) => {
        onClick?.(e);
        if (!e.defaultPrevented && !busy) onCheckedChange(!checked);
      }}
      className={cn(
        "flex h-5 w-9 shrink-0 items-center p-0.5 focus-ring disabled:opacity-50 aria-disabled:opacity-50",
        isSquare ? "hit-target-y rounded-md border border-default" : "hit-target-y-sm rounded-full",
        checked
          ? "justify-end bg-brand"
          : isSquare
            ? "justify-start bg-background"
            : "justify-start bg-interactive-hover",
        className,
      )}
      {...props}
    >
      <span
        aria-hidden
        className={cn(
          isSquare ? "size-3.5 rounded" : "block h-4 w-4 rounded-full",
          checked ? "bg-background" : isSquare ? "bg-interactive-hover" : "bg-elevated",
        )}
      />
    </button>
  );
}
