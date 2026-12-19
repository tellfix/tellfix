import type { EmailCaptureMode } from "@tellfix/shared";

const STORAGE_KEY = "tellfix:reporter-email";
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_EMAIL_LENGTH = 254;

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

/** Reads the visitor's remembered email from sessionStorage, or "". */
export function loadReporterEmail(): string {
  try {
    return window.sessionStorage.getItem(STORAGE_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Remembers a valid email in sessionStorage for subsequent reports in this tab. */
export function saveReporterEmail(value: string): void {
  const trimmed = value.trim();
  if (!isValidEmail(trimmed)) return;
  try {
    window.sessionStorage.setItem(STORAGE_KEY, trimmed);
  } catch {
    // Storage unavailable (sandboxed iframe, private mode): ignore.
  }
}
