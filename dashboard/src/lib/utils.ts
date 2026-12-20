import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/** "2m ago" / "3h ago" / "5d ago" - falls back to "Jul 5" (with the year once
 *  it differs) for older items, so the column never mixes date styles. */
export function timeAgo(iso: string): string {
  const s = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  const date = new Date(iso);
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" }),
  });
}

/** Same local calendar day as `now` - the "Today" group boundary, so a report
 *  from 11pm yesterday is "Earlier" even if it's less than 24h old. */
export function isToday(iso: string, now: Date = new Date()): boolean {
  const d = new Date(iso);
  return d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
}

/** Single-letter avatar fallback: first letter of the name, else of the email,
 *  else "?" for a session with neither. */
export function userInitial(name?: string | null, email?: string | null): string {
  const source = name?.trim() || email?.trim();
  const first = source?.[0];
  return first ? first.toUpperCase() : "?";
}

export const LOCALHOST_ORIGIN = "http://localhost:*";

/** Second-level labels countries sell under: `*.co.uk` is as wide as `*.com`.
 *  The same rule as the backend's (backend/src/lib/origins.ts). */
const PUBLIC_SECOND_LEVELS = new Set([
  "ac",
  "co",
  "com",
  "edu",
  "gob",
  "go",
  "gov",
  "ltd",
  "mil",
  "ne",
  "net",
  "nic",
  "or",
  "org",
  "plc",
]);

function isSafeWildcardDomain(domain: string): boolean {
  const labels = domain.toLowerCase().split(".");
  const tld = labels.at(-1) ?? "";
  if (labels.length < 2 || /^\d+$/.test(tld)) return false;
  return !(labels.length === 2 && tld.length === 2 && PUBLIC_SECOND_LEVELS.has(labels[0] ?? ""));
}

/** Turn user input ("myapp.com/path", "*.myapp.com", "http://localhost:3000",
 *  "http://localhost:*") into an allowed origin pattern. Null if invalid. */
export function normalizeOrigin(input: string): string | null {
  const raw = input.trim();
  if (!raw) return null;

  const localhostMatch = raw.match(/^(https?:\/\/)?(localhost|127\.0\.0\.1):\*([/?#].*)?$/i);
  if (localhostMatch) {
    const [, rawScheme, host] = localhostMatch;
    if (!host) return null;
    const scheme = rawScheme ? rawScheme.toLowerCase() : "http://";
    return `${scheme}${host.toLowerCase()}:*`;
  }

  const withScheme = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const authority = withScheme.replace(/^https?:\/\//i, "").split(/[/?#]/, 1)[0] ?? "";
  if (authority.includes("*")) {
    const match = withScheme.match(/^(https?):\/\/\*\.([a-z0-9-]+(?:\.[a-z0-9-]+)+)(:\d+)?(?:[/?#].*)?$/i);
    const [, scheme, domain, port] = match ?? [];
    if (!scheme || !domain || !isSafeWildcardDomain(domain)) return null;
    return `${scheme.toLowerCase()}://*.${domain.toLowerCase()}${port ?? ""}`;
  }

  try {
    return new URL(withScheme).origin.toLowerCase();
  } catch {
    return null;
  }
}

/** A bundle ID or package name as the API takes it (reverse-DNS, two parts
 *  or more), or null. Kept as typed otherwise: IDs are case-sensitive. */
export function normalizeAppId(input: string): string | null {
  const id = input.trim();
  return id.length <= 255 && /^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$/i.test(id) ? id : null;
}

/** `s` without the slashes it ends with. A loop rather than /\/+$/, which
 *  backtracks quadratically on a long run of slashes. */
export function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}
