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

/** What `field` holds, as text; empty for a checkbox. A saved draft can hold a
 *  dropdown option the project has since removed, which counts as no answer:
 *  the dropdown shows none. */
export function formFieldText(field: WidgetFormField, value: string | boolean | undefined): string {
  if (field.type === "checkbox" || typeof value !== "string") return "";
  if (field.type === "select" && !field.options?.includes(value)) return "";
  return value;
}

/** Whether a custom form field has an answer. */
function isFormFieldAnswered(field: WidgetFormField, value: string | boolean | undefined): boolean {
  return field.type === "checkbox" ? value === true : formFieldText(field, value).trim().length > 0;
}

/** Whether a required custom form field is missing a valid answer. */
export function isFormFieldMissing(field: WidgetFormField, value: string | boolean | undefined): boolean {
  return field.required && !isFormFieldAnswered(field, value);
}

/** Returns the id of the first invalid required custom field, or null when ready. */
export function findFirstInvalidFormField(fields: WidgetFormField[], values: FormFieldValues): string | null {
  for (const field of fields) {
    if (isFormFieldMissing(field, values[field.id])) return field.id;
  }
  return null;
}

/** Whether the user has answered any of `fields`. An answer left in a saved
 *  draft for a field that is gone doesn't count: nothing on screen shows it. */
export function hasAnyFormValues(fields: WidgetFormField[], values: FormFieldValues): boolean {
  return fields.some((field) => isFormFieldAnswered(field, values[field.id]));
}

/** Converts non-empty custom field answers into `ReportField[]` entries. */
export function toReportFormFields(fields: WidgetFormField[], values: FormFieldValues): ReportField[] {
  const out: ReportField[] = [];
  for (const field of fields) {
    const raw = values[field.id];
    if (!isFormFieldAnswered(field, raw)) continue;
    const value = field.type === "checkbox" ? "Yes" : formFieldText(field, raw).trim().slice(0, MAX_FORM_FIELD_VALUE);
    out.push({ label: field.label, value });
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
