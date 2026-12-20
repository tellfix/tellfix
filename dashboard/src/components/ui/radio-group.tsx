import { createContext, useContext, useMemo, type ComponentProps, type KeyboardEvent, type MouseEvent } from "react";

import { cn } from "@/lib/utils";

interface RadioGroupContextValue {
  value: string;
  onValueChange: (value: string) => void;
  disabled: boolean;
}

const RadioGroupContext = createContext<RadioGroupContextValue | null>(null);

function isRtlElement(el: HTMLElement): boolean {
  const dirHost = el.closest<HTMLElement>("[dir]");
  if (dirHost) {
    const dir = dirHost.getAttribute("dir")?.toLowerCase();
    if (dir === "rtl") return true;
    if (dir === "ltr") return false;
  }
  return typeof getComputedStyle === "function" && getComputedStyle(el).direction === "rtl";
}

function RadioGroup<T extends string>({
  value,
  onValueChange,
  disabled = false,
  className,
  children,
  ...props
}: Omit<ComponentProps<"div">, "onChange"> & {
  value: T;
  onValueChange: (value: T) => void;
  disabled?: boolean;
}) {
  const context = useMemo<RadioGroupContextValue>(
    () => ({
      value,
      onValueChange: (next) => onValueChange(next as T),
      disabled,
    }),
    [value, onValueChange, disabled],
  );

  return (
    <RadioGroupContext.Provider value={context}>
      <div role="radiogroup" data-slot="radio-group" className={cn("inline-flex items-center", className)} {...props}>
        {children}
      </div>
    </RadioGroupContext.Provider>
  );
}

function RadioGroupItem({
  value,
  disabled,
  className,
  onClick,
  onKeyDown,
  ...props
}: Omit<ComponentProps<"button">, "value"> & {
  value: string;
}) {
  const group = useContext(RadioGroupContext);
  if (!group) {
    throw new Error("RadioGroupItem must be used within a RadioGroup");
  }

  const checked = group.value === value;
  const isDisabled = Boolean(group.disabled || disabled);

  function handleClick(e: MouseEvent<HTMLButtonElement>) {
    onClick?.(e);
    if (e.defaultPrevented || isDisabled || checked) return;
    group?.onValueChange(value);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (e.key !== "ArrowRight" && e.key !== "ArrowDown" && e.key !== "ArrowLeft" && e.key !== "ArrowUp") return;

    const container = e.currentTarget.closest<HTMLElement>('[role="radiogroup"]');
    if (!container) return;

    const enabled = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]')).filter(
      (el) => !el.disabled && el.getAttribute("aria-disabled") !== "true",
    );
    if (enabled.length === 0) return;

    e.preventDefault();
    const rtl = isRtlElement(container);
    let delta: number;
    if (e.key === "ArrowDown") {
      delta = 1;
    } else if (e.key === "ArrowUp") {
      delta = -1;
    } else if (e.key === "ArrowRight") {
      delta = rtl ? -1 : 1;
    } else {
      delta = rtl ? 1 : -1;
    }

    const currentIndex = enabled.indexOf(e.currentTarget);
    const nextIndex =
      currentIndex === -1
        ? delta > 0
          ? 0
          : enabled.length - 1
        : (currentIndex + delta + enabled.length) % enabled.length;
    const nextEl = enabled[nextIndex];
    if (!nextEl) return;

    const nextValue = nextEl.dataset.value;
    if (nextValue !== undefined && nextValue !== group?.value) {
      group?.onValueChange(nextValue);
    }
    nextEl.focus();
  }

  return (
    <button
      type="button"
      role="radio"
      data-slot="radio-group-item"
      data-value={value}
      data-state={checked ? "checked" : "unchecked"}
      aria-checked={checked}
      disabled={isDisabled}
      tabIndex={checked && !isDisabled ? 0 : -1}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={cn("focus-ring disabled:opacity-50", className)}
      {...props}
    />
  );
}

export { RadioGroup, RadioGroupItem };
