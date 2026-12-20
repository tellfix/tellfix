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

/** Reads the visitor's remembered email from localStorage for this project, or "". */
export function loadReporterEmail(scope?: string): string {
  try {
    return window.localStorage.getItem(storageKey(EMAIL_STORAGE_PREFIX, scope)) ?? "";
  } catch {
    return "";
  }
}

/** Remembers a valid email in localStorage for this project so returning visitors do not retype it. */
export function saveReporterEmail(value: string, scope?: string): void {
  const trimmed = value.trim();
  if (!isValidEmail(trimmed)) return;
  try {
    window.localStorage.setItem(storageKey(EMAIL_STORAGE_PREFIX, scope), trimmed);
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

/** Remembers a non-empty guest name in localStorage for this project. */
export function saveReporterName(value: string, scope?: string): void {
  const trimmed = value.trim().slice(0, MAX_NAME_LENGTH);
  if (!trimmed) return;
  try {
    window.localStorage.setItem(storageKey(NAME_STORAGE_PREFIX, scope), trimmed);
  } catch {
    // Storage unavailable (sandboxed iframe, private mode): ignore.
  }
}
