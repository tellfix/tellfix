import type { BillingPeriod } from "@tellfix/shared";

import { RadioGroup, RadioGroupItem } from "./ui/radio-group";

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
    <RadioGroup
      aria-label="Billing period"
      value={period}
      onValueChange={onChange}
      disabled={disabled}
      className="rounded-lg border border-interactive p-1"
    >
      {PERIODS.map((p) => (
        <RadioGroupItem
          key={p.value}
          value={p.value}
          className="rounded-md px-5 py-1.5 text-sm text-muted hover:text-emphasis data-[state=checked]:bg-brand data-[state=checked]:text-on-brand data-[state=checked]:hover:text-on-brand"
        >
          {p.label}
        </RadioGroupItem>
      ))}
    </RadioGroup>
  );
}
