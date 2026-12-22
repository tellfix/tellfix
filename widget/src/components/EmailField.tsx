import { useId, useState, type Ref } from "react";
import { isValidEmail, MAX_NAME_LENGTH } from "../lib/email.ts";

export interface EmailFieldProps {
  mode: "optional" | "required";
  value: string;
  onChange: (value: string) => void;
  /** Reveal validation errors immediately after a parent submit attempt. */
  showError?: boolean;
  /** Optional id for the inline error message so a parent submit button can reference it. */
  errorId?: string;
  /** Forwarded ref to the underlying email input so parents can focus it on submit error. */
  ref?: Ref<HTMLInputElement>;
}

/** Compact email input shown inside widget composers when the project
 *  collects reporter email addresses from unauthenticated visitors. */
export function EmailField({ mode, value, onChange, showError = false, errorId, ref }: EmailFieldProps) {
  const id = useId();
  const generatedErrorId = useId();
  const resolvedErrorId = errorId ?? generatedErrorId;
  const [touched, setTouched] = useState(false);

  const trimmed = value.trim();
  const invalid =
    (touched || showError) &&
    (mode === "required" ? !isValidEmail(trimmed) : trimmed.length > 0 && !isValidEmail(trimmed));
  const errorMessage =
    mode === "required" && trimmed.length === 0 ? "Email is required" : "Enter a valid email address";

  return (
    <div className="mt-3">
      <label htmlFor={id} className="mb-1 block text-xs text-muted">
        {mode === "required" ? "Your email (required)" : "Your email (optional)"}
      </label>
      <input
        ref={ref}
        id={id}
        type="email"
        inputMode="email"
        autoComplete="email"
        value={value}
        maxLength={254}
        required={mode === "required"}
        aria-invalid={invalid || undefined}
        aria-describedby={invalid ? resolvedErrorId : undefined}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => setTouched(true)}
        placeholder="you@company.com"
        className={`w-full rounded-xl border bg-background px-3 py-2 text-sm text-default pointer-coarse:text-[16px] forced-focus-ring placeholder:text-muted ${
          invalid ? "border-error" : "border-default focus:border-interactive"
        }`}
      />
      {invalid && (
        <p id={resolvedErrorId} role="alert" aria-live="assertive" className="mt-1 text-xs text-error">
          {errorMessage}
        </p>
      )}
    </div>
  );
}

export interface NameFieldProps {
  value: string;
  onChange: (value: string) => void;
}

/** Compact optional name input shown inside widget composers when the project
 *  collects guest names from unauthenticated visitors. */
export function NameField({ value, onChange }: NameFieldProps) {
  const id = useId();
  return (
    <div className="mt-3">
      <label htmlFor={id} className="mb-1 block text-xs text-muted">
        Your name (optional)
      </label>
      <input
        id={id}
        type="text"
        autoComplete="name"
        value={value}
        maxLength={MAX_NAME_LENGTH}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Jane Doe"
        className="w-full rounded-xl border border-default bg-background px-3 py-2 text-sm text-default pointer-coarse:text-[16px] forced-focus-ring focus:border-interactive placeholder:text-muted"
      />
    </div>
  );
}
