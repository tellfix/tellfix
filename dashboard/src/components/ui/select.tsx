import * as SelectPrimitive from "@radix-ui/react-select";
import { Check, ChevronDown, ChevronUp } from "lucide-react";

import { cn } from "@/lib/utils";

export type SelectOption = { value: string; label: string; disabled?: boolean };

// Radix keeps "" for "nothing chosen", so an option that means "none" travels
// under this instead, and comes back out as "".
const NONE = "\u0000none";
const encode = (value: string) => (value === "" ? NONE : value);
const decode = (value: string) => (value === NONE ? "" : value);

/**
 * Pick one of a few values, in the same menu as the rest of the app's (the
 * project switcher, status, priority) rather than the browser's own. The
 * trigger takes its look from `className`, so a form field and an inline
 * "Sort" read as what they are; the open list is the same everywhere. A value
 * that isn't one of the options shows `placeholder`.
 */
export function Select({
  id,
  value,
  onValueChange,
  options,
  placeholder,
  disabled,
  className,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  align = "start",
}: {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  options: readonly SelectOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  "aria-invalid"?: boolean | "true" | "false";
  align?: "start" | "end";
}) {
  const chosen = options.some((o) => o.value === value);
  return (
    <SelectPrimitive.Root
      value={chosen ? encode(value) : ""}
      // In a form, Radix keeps a hidden native select beside it, and that
      // reports "" when the value arrives in the same render as its options
      // (a board loading its default area). A real "none" comes as NONE, so a
      // bare "" was never picked: passing it on would wipe the field.
      onValueChange={(v) => {
        if (v !== "") onValueChange(decode(v));
      }}
      disabled={disabled}
    >
      <SelectPrimitive.Trigger
        id={id}
        title={options.find((o) => o.value === value)?.label}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        className={cn(
          "flex min-h-6 items-center justify-between gap-2 text-left focus-ring open-ring data-[placeholder]:text-muted [&>span]:truncate",
          "aria-invalid:border-error disabled:cursor-not-allowed disabled:bg-elevated disabled:text-muted",
          "enabled:hover:bg-interactive-hover enabled:active:bg-interactive-hover data-[state=open]:bg-interactive-hover",
          className,
        )}
      >
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon asChild>
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          position="popper"
          align={align}
          sideOffset={4}
          collisionPadding={8}
          className={cn(
            "relative z-50 max-h-(--radix-select-content-available-height) min-w-(--radix-select-trigger-width) max-w-[min(32rem,calc(100vw-1rem))]",
            // the same raised surface as the dropdown menus, and as still
            "overflow-hidden rounded-lg border border-default bg-elevated shadow-3xl",
          )}
        >
          <SelectPrimitive.ScrollUpButton className="flex h-6 cursor-default items-center justify-center text-muted">
            <ChevronUp aria-hidden className="size-3.5" />
          </SelectPrimitive.ScrollUpButton>
          <SelectPrimitive.Viewport className="p-1">
            {options.map((o) => (
              <SelectPrimitive.Item
                key={o.value}
                value={encode(o.value)}
                disabled={o.disabled}
                className={cn(
                  "flex cursor-default select-none items-center justify-between gap-2.5 rounded-sm px-2.5 py-1.5 text-sm text-default forced-focus-ring focus-ring-inset",
                  "data-[highlighted]:bg-interactive-hover data-[highlighted]:text-emphasis data-[disabled]:pointer-events-none data-[disabled]:text-muted data-[disabled]:opacity-60",
                )}
              >
                <span className="min-w-0 truncate" title={o.label}>
                  <SelectPrimitive.ItemText>{o.label}</SelectPrimitive.ItemText>
                </span>
                <SelectPrimitive.ItemIndicator className="shrink-0">
                  <Check aria-hidden className="size-3.5 text-emphasis" />
                </SelectPrimitive.ItemIndicator>
              </SelectPrimitive.Item>
            ))}
          </SelectPrimitive.Viewport>
          <SelectPrimitive.ScrollDownButton className="flex h-6 cursor-default items-center justify-center text-muted">
            <ChevronDown aria-hidden className="size-3.5" />
          </SelectPrimitive.ScrollDownButton>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}
