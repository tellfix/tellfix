import { useId, type ComponentProps, type MouseEvent, type ReactNode } from "react";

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
        "hit-target-y-sm flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 focus-ring disabled:cursor-not-allowed disabled:opacity-60 aria-disabled:cursor-not-allowed aria-disabled:opacity-60 forced-colors:border forced-colors:p-px forced-colors:after:-inset-y-[3px]",
        checked ? "justify-end bg-brand" : "justify-start bg-control-off",
        className,
      )}
      {...props}
    >
      <span aria-hidden className="block h-4 w-4 rounded-full bg-background forced-colors:bg-[ButtonText]" />
    </button>
  );
}

type SwitchRowDensity = "default" | "compact";

interface SwitchRowProps {
  label: ReactNode;
  description?: ReactNode;
  status?: ReactNode;
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  /** Refuses a change without `disabled`, which would drop the focus. */
  busy?: boolean;
  density?: SwitchRowDensity;
  id?: string;
  className?: string;
}

/**
 * Shared labeled switch row. Generates unique IDs via `useId()` and wires the
 * underlying `Switch` to its visible label (`aria-labelledby`) and optional
 * explanatory description (`aria-describedby`).
 */
function SwitchRow({
  label,
  description,
  status,
  checked,
  onCheckedChange,
  disabled = false,
  busy = false,
  density = "default",
  id,
  className,
}: SwitchRowProps) {
  const generatedId = useId();
  const baseId = id ?? generatedId;
  const labelId = `${baseId}-label`;
  const descriptionId = `${baseId}-description`;

  const hasDescription =
    description !== undefined && description !== null && description !== false && description !== "";
  const hasStatus = status !== undefined && status !== null && status !== false && status !== "";
  const compact = density === "compact";
  const labelNode = (
    <p id={labelId} className={cn(compact ? "text-xs" : "text-sm", "text-emphasis")}>
      {label}
    </p>
  );

  return (
    <div
      data-slot="switch-row"
      className={cn("flex justify-between", compact ? "items-start gap-3" : "items-center gap-4", className)}
    >
      <div className="min-w-0">
        {hasStatus ? (
          <div className="flex items-baseline gap-2">
            {labelNode}
            <span className="text-xs text-default">{status}</span>
          </div>
        ) : (
          labelNode
        )}
        {hasDescription && (
          <p id={descriptionId} className={cn("text-xs text-muted", !compact && "mt-0.5")}>
            {description}
          </p>
        )}
      </div>
      <Switch
        checked={checked}
        disabled={disabled}
        busy={busy}
        aria-labelledby={labelId}
        aria-describedby={hasDescription ? descriptionId : undefined}
        onCheckedChange={onCheckedChange}
      />
    </div>
  );
}

export { Switch, SwitchRow };
