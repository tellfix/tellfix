import type { ReviewLink } from "@tellfix/shared";

import { timeAgo } from "./utils";

/** The query parameter the widget takes a review link's token from
 *  (`REVIEW_LINK_PARAM` in @tellfix/core). */
export const REVIEW_LINK_PARAM = "tellfix_review";

/** How long a new review link lasts. The value is what the picker holds. */
export const REVIEW_EXPIRY_OPTIONS = [
  { value: "7", label: "7 days" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "never", label: "No expiry" },
] as const;

export const DEFAULT_REVIEW_EXPIRY = "30";

type ReviewLinkStatus = "active" | "expired" | "revoked";

export function reviewLinkStatus(
  link: Pick<ReviewLink, "revokedAt" | "expiresAt">,
  now = Date.now(),
): ReviewLinkStatus {
  if (link.revokedAt !== undefined) return "revoked";
  if (link.expiresAt !== undefined && new Date(link.expiresAt).getTime() <= now) return "expired";
  return "active";
}

export const REVIEW_STATUS_LABELS: Record<ReviewLinkStatus, string> = {
  active: "Active",
  expired: "Expired",
  revoked: "Revoked",
};

/**
 * The link to send: the page the reviewer should land on, with the token
 * added to its address. Null when the page isn't a concrete http(s) address.
 * The widget takes the token off the address as the page loads.
 */
export function reviewLinkUrl(page: string, token: string): string | null {
  let url: URL;
  try {
    url = new URL(page.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.hostname.includes("*")) return null;
  url.searchParams.set(REVIEW_LINK_PARAM, token);
  return url.href;
}

/** The page a new link opens on unless someone picks another: the project's
 *  first concrete allowed site (skipping wildcards), or nothing for the admin
 *  to fill in. */
export function defaultReviewPage(allowedOrigins: readonly string[]): string {
  const first = allowedOrigins.find((origin) => origin.length > 0 && !origin.includes("*"));
  return first ? `${first}/` : "";
}

/** Whether a page address is an http(s) one with a "*" in its host or port,
 *  as an allowed-origin pattern has (`https://*.myapp.com`,
 *  `http://localhost:*`). No page lives at one, so it can't take a link. */
export function hasWildcardHost(page: string): boolean {
  return /^https?:\/\/[^/?#]*\*/i.test(page.trim());
}

/** Whether to say why no link shows: the page typed is an origin pattern, or
 *  it's empty because every allowed site the project has is one. */
export function showWildcardHint(page: string, allowedOrigins: readonly string[]): boolean {
  if (hasWildcardHost(page)) return true;
  return (
    page.trim() === "" &&
    defaultReviewPage(allowedOrigins) === "" &&
    allowedOrigins.some((origin) => origin.includes("*"))
  );
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** The line under a link's name: who it's for, and where it stands. */
export function reviewLinkDetail(link: ReviewLink, now = Date.now()): string {
  const status = reviewLinkStatus(link, now);
  const parts = [
    link.email,
    `made ${timeAgo(link.createdAt)}`,
    link.lastUsedAt === undefined ? "never opened" : `opened ${timeAgo(link.lastUsedAt)}`,
    status === "revoked" && link.revokedAt
      ? `revoked ${timeAgo(link.revokedAt)}`
      : link.expiresAt === undefined
        ? "no expiry"
        : `${status === "expired" ? "expired" : "expires"} ${day(link.expiresAt)}`,
  ];
  return parts.filter(Boolean).join(" · ");
}
