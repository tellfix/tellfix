import { useId, type ReactNode } from "react";

import { cn } from "@/lib/utils";
import { StatusBanner } from "./status-banner";

export interface FormFieldControlProps {
  id: string;
  "aria-describedby"?: string;
  "aria-invalid"?: true;
}

export interface FormFieldIds {
  controlId: string;
  labelId: string;
  hintId: string;
  errorId: string;
}

export interface FormFieldProps {
  label: ReactNode;
  hideLabel?: boolean;
  hint?: ReactNode;
  error?: string | null;
  id?: string;
  className?: string;
  labelClassName?: string;
  hintClassName?: string;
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
  id,
  className,
  labelClassName,
  hintClassName,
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

  const describedBy = [hasHint ? hintId : null, hasError ? errorId : null].filter(Boolean).join(" ") || undefined;

  const control: FormFieldControlProps = {
    id: controlId,
    ...(describedBy ? { "aria-describedby": describedBy } : {}),
    ...(hasError ? { "aria-invalid": true } : {}),
  };

  const ids: FormFieldIds = { controlId, labelId, hintId, errorId };

  return (
    <div className={className}>
      <label
        id={labelId}
        htmlFor={controlId}
        className={hideLabel ? "sr-only" : cn("block text-sm text-emphasis", labelClassName)}
      >
        {label}
      </label>
      {children(control, ids)}
      {hasHint && (
        <p id={hintId} className={cn("mt-1.5 text-xs text-muted", hintClassName)}>
          {hint}
        </p>
      )}
      {hasError && (
        <StatusBanner id={errorId} className={cn("mt-2 text-xs", errorClassName)}>
          {error}
        </StatusBanner>
      )}
    </div>
  );
}
