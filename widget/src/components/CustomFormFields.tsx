import { useId, useState } from "react";
import type { WidgetFormField } from "@tellfix/shared";
import { ChevronDown } from "./icons.tsx";
import { useWidgetMessages } from "../lib/i18n/context.ts";
import { formatMessage } from "../lib/i18n/types.ts";
import { formFieldText, isFormFieldMissing, MAX_FORM_FIELD_VALUE, type FormFieldValues } from "../lib/form-fields.ts";

export interface CustomFormFieldsProps {
  fields: WidgetFormField[];
  values: FormFieldValues;
  onChange: (id: string, value: string | boolean) => void;
  /** Reveal required-field validation errors after a submit attempt. */
  showErrors?: boolean;
  /** Register each rendered control element by field id so submit can focus the
   *  first invalid field. */
  registerControl?: (id: string, el: HTMLElement | null) => void;
}

/** Schema-driven custom form inputs rendered inside bug and feature composers
 *  when the project configures `widgetFormFields`. */
export function CustomFormFields({
  fields,
  values,
  onChange,
  showErrors = false,
  registerControl,
}: CustomFormFieldsProps) {
  if (fields.length === 0) return null;

  return (
    <div className="mt-3 space-y-3">
      {fields.map((field) => (
        <CustomFieldRow
          key={field.id}
          field={field}
          value={values[field.id]}
          onChange={(next) => onChange(field.id, next)}
          showError={showErrors}
          registerControl={registerControl}
        />
      ))}
    </div>
  );
}

function CustomFieldRow({
  field,
  value,
  onChange,
  showError,
  registerControl,
}: {
  field: WidgetFormField;
  value: string | boolean | undefined;
  onChange: (next: string | boolean) => void;
  showError: boolean;
  registerControl?: (id: string, el: HTMLElement | null) => void;
}) {
  const m = useWidgetMessages();
  const inputId = useId();
  const errorId = useId();
  const [touched, setTouched] = useState(false);

  const invalid = (touched || showError) && isFormFieldMissing(field, value);
  const errorMessage = formatMessage(m.fieldRequiredError, { label: field.label });

  if (field.type === "checkbox") {
    const checked = value === true;
    return (
      <div data-form-field={field.id}>
        <label htmlFor={inputId} className="flex cursor-pointer items-start gap-2.5 pt-0.5">
          <input
            ref={(el) => registerControl?.(field.id, el)}
            id={inputId}
            type="checkbox"
            checked={checked}
            required={field.required}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errorId : undefined}
            onChange={(e) => {
              onChange(e.target.checked);
              setTouched(true);
            }}
            onBlur={() => setTouched(true)}
            className={`mt-0.5 h-4 w-4 shrink-0 rounded border bg-background accent-current forced-focus-ring ${
              invalid ? "border-error" : "border-default"
            }`}
          />
          <span className="text-sm text-default">
            {field.label}
            {field.required && (
              <span aria-hidden="true" className="ml-0.5 text-muted">
                *
              </span>
            )}
          </span>
        </label>
        {invalid && (
          <p id={errorId} role="alert" className="mt-1 text-xs text-error">
            {errorMessage}
          </p>
        )}
      </div>
    );
  }

  const textValue = formFieldText(field, value);
  const borderClass = invalid ? "border-error" : "border-default focus:border-interactive";

  return (
    <div data-form-field={field.id}>
      <label htmlFor={inputId} className="mb-1 block text-xs text-muted">
        {field.label}
        {field.required && (
          <span aria-hidden="true" className="ml-0.5">
            *
          </span>
        )}
      </label>

      {field.type === "select" ? (
        <div className="relative">
          <select
            ref={(el) => registerControl?.(field.id, el)}
            id={inputId}
            value={textValue}
            required={field.required}
            aria-invalid={invalid || undefined}
            aria-describedby={invalid ? errorId : undefined}
            onChange={(e) => onChange(e.target.value)}
            onBlur={() => setTouched(true)}
            className={`w-full appearance-none rounded-xl border bg-background py-2 pl-3 pr-8 text-sm pointer-coarse:text-[16px] forced-focus-ring ${
              textValue ? "text-default" : "text-muted"
            } ${borderClass}`}
          >
            <option value="">{m.fieldSelectPlaceholder}</option>
            {(field.options ?? []).map((opt) => (
              <option key={opt} value={opt} className="bg-elevated text-default">
                {opt}
              </option>
            ))}
          </select>
          <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted" />
        </div>
      ) : field.type === "textarea" ? (
        <textarea
          ref={(el) => registerControl?.(field.id, el)}
          id={inputId}
          rows={2}
          value={textValue}
          maxLength={MAX_FORM_FIELD_VALUE}
          required={field.required}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errorId : undefined}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => setTouched(true)}
          placeholder={field.placeholder}
          className={`w-full resize-none rounded-xl border bg-background px-3 py-2 text-sm text-default pointer-coarse:text-[16px] forced-focus-ring placeholder:text-muted ${borderClass}`}
        />
      ) : (
        <input
          ref={(el) => registerControl?.(field.id, el)}
          id={inputId}
          type="text"
          value={textValue}
          maxLength={MAX_FORM_FIELD_VALUE}
          required={field.required}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errorId : undefined}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => setTouched(true)}
          placeholder={field.placeholder}
          className={`w-full rounded-xl border bg-background px-3 py-2 text-sm text-default pointer-coarse:text-[16px] forced-focus-ring placeholder:text-muted ${borderClass}`}
        />
      )}

      {invalid && (
        <p id={errorId} role="alert" className="mt-1 text-xs text-error">
          {errorMessage}
        </p>
      )}
    </div>
  );
}
