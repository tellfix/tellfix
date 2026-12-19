import type { ApiToken, ApiTokenKind } from "@tellfix/shared";

import { fromBrowserExtension } from "./cli-login";
import { timeAgo } from "./utils";

export const TOKEN_KIND_LABELS: Record<ApiTokenKind, string> = {
  cli: "CLI login",
  personal: "Personal token",
};

/** How a token is listed: a CLI login the browser extension made says so. */
export function tokenKindLabel(token: Pick<ApiToken, "kind" | "name">): string {
  return token.kind === "cli" && fromBrowserExtension(token.name) ? "Browser extension" : TOKEN_KIND_LABELS[token.kind];
}

/** How long a new personal token lasts. The value is what the picker holds. */
export const EXPIRY_OPTIONS = [
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "365", label: "1 year" },
  { value: "never", label: "No expiry" },
] as const;

export const DEFAULT_EXPIRY = "90";

/** The picker's choice as the API takes it: days, or null for never. */
export function expiresInDays(choice: string): number | null {
  const days = Number(choice);
  return Number.isInteger(days) && days > 0 ? days : null;
}

function day(iso: string, now: number): string {
  const date = new Date(iso);
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  });
}

export function tokenExpired(token: Pick<ApiToken, "expiresAt">, now = Date.now()): boolean {
  return token.expiresAt !== undefined && new Date(token.expiresAt).getTime() <= now;
}

/** When a token ends. A CLI login's date moves forward each time it is used,
 *  so it is the day it would log out if left alone. */
export function expiryLabel(token: Pick<ApiToken, "kind" | "expiresAt">, now = Date.now()): string {
  if (token.expiresAt === undefined) return "No expiry";
  if (tokenExpired(token, now)) return "Expired";
  const on = day(token.expiresAt, now);
  return token.kind === "cli" ? `Logs out ${on} if unused` : `Expires ${on}`;
}

export function lastUsedLabel(token: Pick<ApiToken, "lastUsedAt">): string {
  return token.lastUsedAt === undefined ? "Never used" : `Used ${timeAgo(token.lastUsedAt)}`;
}
