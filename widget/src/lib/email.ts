import type { EmailCaptureMode } from "@tellfix/shared";

const EMAIL_STORAGE_PREFIX = "tellfix:reporter-email";
const NAME_STORAGE_PREFIX = "tellfix:reporter-name";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_EMAIL_LENGTH = 254;
export const MAX_NAME_LENGTH = 120;

function storageKey(prefix: string, scope?: string): string {
  const normalized = scope?.trim();
  return normalized ? `${prefix}:${normalized}` : prefix;
}

/** Basic syntax check matching the backend's validation. */
export function isValidEmail(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_EMAIL_LENGTH && EMAIL_PATTERN.test(trimmed);
}

/** Whether the current email input satisfies the capture mode. */
export function isEmailReady(mode: EmailCaptureMode, value: string): boolean {
  if (mode === "off") return true;
  const trimmed = value.trim();
  if (mode === "required") return isValidEmail(trimmed);
  return trimmed === "" || isValidEmail(trimmed);
}

/** Move keyboard focus to an invalid email input and scroll its whole field
 *  into view, label and message included. Call once the message is rendered. */
export function focusInvalidEmail(input: HTMLInputElement | null): void {
  if (!input) return;
  input.focus({ preventScroll: true });
  (input.parentElement ?? input).scrollIntoView?.({ block: "nearest" });
}

/** Reads the visitor's remembered email from localStorage for this project, or "". */
export function loadReporterEmail(scope?: string): string {
  try {
    return window.localStorage.getItem(storageKey(EMAIL_STORAGE_PREFIX, scope)) ?? "";
  } catch {
    return "";
  }
}

/** Remembers a valid email for this project. A blank field forgets the previous value. */
export function saveReporterEmail(value: string, scope?: string): void {
  const trimmed = value.trim();
  if (trimmed && !isValidEmail(trimmed)) return;
  try {
    const key = storageKey(EMAIL_STORAGE_PREFIX, scope);
    if (trimmed) window.localStorage.setItem(key, trimmed);
    else window.localStorage.removeItem(key);
  } catch {
    // Storage unavailable (sandboxed iframe, private mode): ignore.
  }
}

/** Reads the visitor's remembered name from localStorage for this project, or "". */
export function loadReporterName(scope?: string): string {
  try {
    return window.localStorage.getItem(storageKey(NAME_STORAGE_PREFIX, scope)) ?? "";
  } catch {
    return "";
  }
}

/** Remembers a guest name for this project. A blank field forgets the previous value. */
export function saveReporterName(value: string, scope?: string): void {
  const trimmed = value.trim().slice(0, MAX_NAME_LENGTH);
  try {
    const key = storageKey(NAME_STORAGE_PREFIX, scope);
    if (trimmed) window.localStorage.setItem(key, trimmed);
    else window.localStorage.removeItem(key);
  } catch {
    // Storage unavailable (sandboxed iframe, private mode): ignore.
  }
}
