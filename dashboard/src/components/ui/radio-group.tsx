import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ComponentProps,
  type KeyboardEvent,
  type MouseEvent,
} from "react";

import { cn } from "@/lib/utils";

interface RadioGroupContextValue {
  value: string;
  onValueChange: (value: string) => void;
  disabled: boolean;
  busy: boolean;
  manual: boolean;
  /** The tab stop: the focused item, or the checked one when focus is elsewhere. */
  tabStop: string;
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

/**
 * A radio group with one tab stop. Arrow keys select as they move, like native
 * radios; pass `manual` where selecting has a cost (it saves), so they only move
 * and Space, Enter or a click selects. `busy` refuses changes without disabling
 * the items: a browser drops focus from a button that becomes disabled.
 */
function RadioGroup<T extends string>({
  value,
  onValueChange,
  disabled = false,
  busy = false,
  manual = false,
  className,
  children,
  onFocus,
  onBlur,
  ...props
}: Omit<ComponentProps<"div">, "onChange"> & {
  value: T;
  onValueChange: (value: T) => void;
  disabled?: boolean;
  busy?: boolean;
  manual?: boolean;
}) {
  const [focused, setFocused] = useState<string | null>(null);
  const tabStop = focused ?? value;
  const context = useMemo<RadioGroupContextValue>(
    () => ({
      value,
      onValueChange: (next) => onValueChange(next as T),
      disabled,
      busy,
      manual,
      tabStop,
    }),
    [value, onValueChange, disabled, busy, manual, tabStop],
  );

  return (
    <RadioGroupContext value={context}>
      <div
        role="radiogroup"
        data-slot="radio-group"
        className={cn("inline-flex items-center", className)}
        onFocus={(e) => {
          onFocus?.(e);
          setFocused(e.target.dataset.value ?? null);
        }}
        onBlur={(e) => {
          onBlur?.(e);
          setFocused(null);
        }}
        {...props}
      >
        {children}
      </div>
    </RadioGroupContext>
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
    if (e.defaultPrevented || isDisabled || group?.busy || checked) return;
    group?.onValueChange(value);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    onKeyDown?.(e);
    // With a modifier it is the browser's: Alt+Left goes back.
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key !== "ArrowRight" && e.key !== "ArrowDown" && e.key !== "ArrowLeft" && e.key !== "ArrowUp") return;

    const container = e.currentTarget.closest<HTMLElement>('[role="radiogroup"]');
    if (!container) return;

    const enabled = Array.from(container.querySelectorAll<HTMLButtonElement>('[role="radio"]')).filter(
      (el) => !el.disabled,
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
    if (group && !group.manual && !group.busy && nextValue !== undefined && nextValue !== group.value) {
      group.onValueChange(nextValue);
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
      aria-disabled={group.busy || undefined}
      tabIndex={group.tabStop === value && !isDisabled ? 0 : -1}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      className={cn(
        // Pressed only while it can be picked: browsers match :active on a disabled button too.
        "focus-ring enabled:not-aria-disabled:data-[state=unchecked]:active:bg-interactive-hover enabled:not-aria-disabled:data-[state=checked]:active:opacity-80 disabled:cursor-not-allowed disabled:opacity-60 aria-disabled:cursor-not-allowed aria-disabled:opacity-60",
        className,
      )}
      {...props}
    />
  );
}

export { RadioGroup, RadioGroupItem };
