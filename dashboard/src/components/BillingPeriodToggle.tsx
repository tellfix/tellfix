import type { BillingPeriod } from "@tellfix/shared";

import { cn } from "../lib/utils";

const PERIODS: { value: BillingPeriod; label: string }[] = [
  { value: "monthly", label: "Monthly" },
  { value: "annual", label: "Annual" },
];

export function BillingPeriodToggle({
  period,
  onChange,
  disabled = false,
}: {
  period: BillingPeriod;
  onChange: (period: BillingPeriod) => void;
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label="Billing period" className="inline-flex rounded-lg border border-default p-1">
      {PERIODS.map((p, i) => (
        <button
          key={p.value}
          type="button"
          role="radio"
          aria-checked={period === p.value}
          disabled={disabled}
          // Roving tabindex + arrow keys: a radio group is one tab stop.
          tabIndex={period === p.value ? 0 : -1}
          onKeyDown={(e) => {
            if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key)) return;
            e.preventDefault();
            const delta = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
            const idx = (i + delta + PERIODS.length) % PERIODS.length;
            const next = PERIODS[idx];
            if (!next) return;
            onChange(next.value);
            const radios = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
            radios?.[idx]?.focus();
          }}
          onClick={() => onChange(p.value)}
          className={cn(
            "rounded-md px-5 py-1.5 text-sm",
            period === p.value ? "bg-brand text-on-brand" : "text-muted hover:text-emphasis",
          )}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}
