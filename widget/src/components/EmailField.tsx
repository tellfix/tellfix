import { useId, useState } from "react";
import { isValidEmail } from "../lib/email.ts";

export interface EmailFieldProps {
  mode: "optional" | "required";
  value: string;
  onChange: (value: string) => void;
}

/** Compact email input shown inside widget composers when the project
 *  collects reporter email addresses from unauthenticated visitors. */
export function EmailField({ mode, value, onChange }: EmailFieldProps) {
  const id = useId();
  const errorId = useId();
  const [touched, setTouched] = useState(false);

  const trimmed = value.trim();
  const invalid =
    touched && (mode === "required" ? !isValidEmail(trimmed) : trimmed.length > 0 && !isValidEmail(trimmed));
  const errorMessage =
    mode === "required" && trimmed.length === 0
      ? "Email is required"
      : "Enter a valid email address";

  return (
    <div className="mt-3">
      <label htmlFor={id} className="mb-1 block text-xs text-muted">
        {mode === "required" ? "Your email" : "Your email (optional)"}
      </label>
      <input
        id={id}
        type="email"
        inputMode="email"
        autoComplete="email"
        value={value}
        maxLength={254}
        required={mode === "required"}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? errorId : undefined}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => setTouched(true)}
        placeholder="you@company.com"
        className={`w-full rounded-xl border bg-background px-3 py-2 text-sm text-default pointer-coarse:text-[16px] forced-focus-ring placeholder:text-muted ${
          invalid ? "border-error" : "border-default focus:border-interactive"
        }`}
      />
      {invalid && (
        <p id={errorId} role="alert" className="mt-1 text-xs text-error">
          {errorMessage}
        </p>
      )}
    </div>
  );
}
