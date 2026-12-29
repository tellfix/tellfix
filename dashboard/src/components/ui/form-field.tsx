import { useId, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { StatusBanner } from "./status-banner";

interface FormFieldControlProps {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
}

interface FormFieldIds {
  controlId: string;
  labelId: string;
  hintId: string;
  errorId: string;
}

type FormFieldLayout = "stacked" | "inline";

interface FormFieldProps {
  label: ReactNode;
  hideLabel?: boolean;
  hint?: ReactNode;
  error?: string | null;
  invalid?: boolean;
  describedBy?: string;
  id?: string;
  layout?: FormFieldLayout;
  className?: string;
  labelClassName?: string;
  hintClassName?: string;
  /** Put the hint between the label and the control, not below it. */
  hintAbove?: boolean;
  errorClassName?: string;
  children: (control: FormFieldControlProps, ids: FormFieldIds) => ReactNode;
}

/**
 * Shared accessible form field wrapper. Generates unique IDs via `useId()`,
 * associates `<label htmlFor>` with the control, wires optional hint and error
 * elements through `aria-describedby`, sets `aria-invalid="true"` when an error
 * is present, and announces errors with `role="alert"`.
 */
export function FormField({
  label,
  hideLabel = false,
  hint,
  error,
  invalid = false,
  describedBy,
  id,
  layout = "stacked",
  className,
  labelClassName,
  hintClassName,
  hintAbove = false,
  errorClassName,
  children,
}: FormFieldProps) {
  const generatedId = useId();
  const controlId = id ?? generatedId;
  const labelId = `${controlId}-label`;
  const hintId = `${controlId}-hint`;
  const errorId = `${controlId}-error`;

  const hasHint = hint !== undefined && hint !== null && hint !== false && hint !== "";
  const hasError = Boolean(error);
  const isInvalid = hasError || invalid;
  const externalDescribedBy = describedBy?.trim() || null;

  const ariaDescribedBy =
    [hasHint ? hintId : null, hasError ? errorId : null, externalDescribedBy].filter(Boolean).join(" ") || undefined;

  const control: FormFieldControlProps = {
    id: controlId,
    ...(ariaDescribedBy ? { "aria-describedby": ariaDescribedBy } : {}),
    ...(isInvalid ? { "aria-invalid": true } : {}),
  };

  const ids: FormFieldIds = { controlId, labelId, hintId, errorId };

  const labelEl = (
    <label
      id={labelId}
      htmlFor={controlId}
      className={hideLabel ? "sr-only" : cn("block text-sm text-emphasis", labelClassName)}
    >
      {label}
    </label>
  );

  const hintText = hasHint && (
    <p
      id={hintId}
      className={cn(
        "text-xs text-muted",
        layout === "inline" ? undefined : hintAbove ? "mt-0.5" : "mt-1.5",
        hintClassName,
      )}
    >
      {hint}
    </p>
  );

  const errorEl = hasError && (
    <StatusBanner id={errorId} className={cn("mt-2 text-xs", errorClassName)}>
      {error}
    </StatusBanner>
  );

  if (layout === "inline") {
    return (
      <div className={className}>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0">
            {labelEl}
            {hintText}
          </div>
          {children(control, ids)}
        </div>
        {errorEl}
      </div>
    );
  }

  return (
    <div className={className}>
      {labelEl}
      {hintAbove && hintText}
      {children(control, ids)}
      {!hintAbove && hintText}
      {errorEl}
    </div>
  );
}
