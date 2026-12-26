import type { ComponentProps, MouseEvent } from "react";

import { cn } from "@/lib/utils";

/**
 * A binary toggle switch backed by a native `<button role="switch">`.
 * `busy` refuses changes without setting `disabled`, so keyboard focus stays
 * on the switch while an in-flight save completes.
 *
 * Forced colors drop both backgrounds, so there the track gets an edge (1px,
 * taken out of its padding) and the thumb a system colour. The hit area is
 * measured from inside that edge, so it reaches 1px further there.
 */
function Switch({
  checked,
  onCheckedChange,
  disabled = false,
  busy = false,
  className,
  onClick,
  ...props
}: Omit<ComponentProps<"button">, "type" | "role" | "aria-checked" | "onChange"> & {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /** Refuses a change without `disabled`, which would drop the focus. */
  busy?: boolean;
}) {
  function handleClick(e: MouseEvent<HTMLButtonElement>) {
    onClick?.(e);
    if (e.defaultPrevented || disabled || busy) return;
    onCheckedChange(!checked);
  }

  const inactive = disabled || busy;

  return (
    <button
      type="button"
      role="switch"
      data-slot="switch"
      data-state={checked ? "checked" : "unchecked"}
      aria-checked={checked}
      disabled={disabled}
      aria-disabled={busy || undefined}
      onClick={handleClick}
      className={cn(
        "hit-target-y-sm flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 focus-ring disabled:cursor-not-allowed aria-disabled:cursor-not-allowed forced-colors:border forced-colors:p-px forced-colors:after:-inset-y-[3px]",
        checked ? (inactive ? "justify-end bg-control-off" : "justify-end bg-brand") : "justify-start bg-control-off",
        className,
      )}
      {...props}
    >
      <span
        aria-hidden
        className={cn(
          "block h-4 w-4 rounded-full forced-colors:bg-[ButtonText]",
          checked && inactive ? "bg-elevated" : "bg-background",
        )}
      />
    </button>
  );
}

export { Switch };
