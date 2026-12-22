import type { IssueKind, ReportField, WidgetFormField } from "@tellfix/shared";

/** Maximum length for custom text/textarea answers, matching REPORT_FIELD_LIMITS.value. */
export const MAX_FORM_FIELD_VALUE = 500;

/** In-progress values keyed by `WidgetFormField.id`. */
export type FormFieldValues = Record<string, string | boolean>;

/** Returns custom form fields configured for the given composer kind. */
export function filterFormFields(fields: WidgetFormField[] | undefined, kind: IssueKind): WidgetFormField[] {
  if (!fields || fields.length === 0) return [];
  return fields.filter((field) => field.appliesTo === "both" || field.appliesTo === kind);
}

/** Whether a required custom form field is missing a valid answer. */
export function isFormFieldMissing(field: WidgetFormField, value: string | boolean | undefined): boolean {
  if (!field.required) return false;
  if (field.type === "checkbox") return value !== true;
  return typeof value !== "string" || value.trim().length === 0;
}

/** Returns the id of the first invalid required custom field, or null when ready. */
export function findFirstInvalidFormField(fields: WidgetFormField[], values: FormFieldValues): string | null {
  for (const field of fields) {
    if (isFormFieldMissing(field, values[field.id])) return field.id;
  }
  return null;
}

/** Whether the user has entered or checked any custom form field value. */
export function hasAnyFormValues(values: FormFieldValues): boolean {
  return Object.values(values).some((v) => (typeof v === "boolean" ? v : v.trim().length > 0));
}

/** Converts non-empty custom field answers into `ReportField[]` entries. */
export function toReportFormFields(fields: WidgetFormField[], values: FormFieldValues): ReportField[] {
  const out: ReportField[] = [];
  for (const field of fields) {
    const raw = values[field.id];
    if (field.type === "checkbox") {
      if (raw === true) out.push({ label: field.label, value: "Yes" });
      continue;
    }
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim().slice(0, MAX_FORM_FIELD_VALUE);
    if (trimmed) out.push({ label: field.label, value: trimmed });
  }
  return out;
}

/** Moves keyboard focus to an invalid custom form control and scrolls its whole
 *  field (label and error message included) into view. */
export function focusInvalidFormField(el: HTMLElement | null): void {
  if (!el) return;
  el.focus({ preventScroll: true });
  (el.closest("[data-form-field]") ?? el.parentElement ?? el).scrollIntoView?.({ block: "nearest" });
}
