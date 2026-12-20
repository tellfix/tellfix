// Email syntax validation and normalization shared across ingest, project
// settings, and automated lifecycle email delivery.

/** Maximum team alert email recipients allowed per project. */
export const MAX_TEAM_ALERT_EMAILS = 20;

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

/** Trims and lowercases an email address. */
export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** True when `value` is a syntactically valid email address of sane length. */
export function isValidEmail(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 254) return false;
  if (!EMAIL_RE.test(trimmed)) return false;
  const at = trimmed.indexOf("@");
  const local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  if (local.length > 64 || domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) {
    return false;
  }
  return true;
}
