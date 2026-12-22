import type { EmailCaptureMode, ReportReviewLink, WidgetAccess, WidgetFormField } from "@tellfix/shared";

import { hashToken, randomBase64Url } from "../auth/tokens.ts";
import type { ProjectRecord, ReviewLinkRecord, Store } from "../store/types.ts";

// Review links (packages/shared/src/review-links.ts): the rules about them,
// beside the stores, which only keep the rows. Every widget page load and
// every report looks its link up again, so a revoked or expired link stops
// working on the very next request: nothing about a link is cached.

/** Every review link's token starts with this, so a leaked one is
 *  recognisable. */
const REVIEW_TOKEN_PREFIX = "tfr_";

/** The query parameter a review link adds to a page's address
 *  (packages/core/src/review.ts). */
export const REVIEW_LINK_PARAM = "tellfix_review";

/** How stale a link's "last used" may get before a page view records it
 *  again: a reviewer clicking around isn't a write per page. */
export const REVIEW_TOUCH_INTERVAL_MS = 5 * 60_000;

/** A new review link token: the prefix and 256 random bits, as unguessable as
 *  an API token. */
export function newReviewToken(): string {
  return `${REVIEW_TOKEN_PREFIX}${randomBase64Url(32)}`;
}

/** Whether the link works at `now`: not revoked, not expired. */
function linkWorks(link: Pick<ReviewLinkRecord, "revokedAt" | "expiresAt">, now: Date): boolean {
  return link.revokedAt === null && (link.expiresAt === null || now < link.expiresAt);
}

/** What a request with this project and (maybe) review token comes to. */
interface ReviewCheck {
  /** The project shows its widget only to visitors with a working link. */
  required: boolean;
  /** The link, when the token is one of this project's and works. */
  link: ReviewLinkRecord | null;
  /** Whether a token was sent at all. */
  sent: boolean;
}

/** Looks the token up for this project. A store without review links has
 *  none, and no project of its requires one. Whether the project requires a
 *  link comes with the project when the store loaded it there. */
export async function checkReview(
  store: Store,
  project: ProjectRecord,
  token: string | undefined,
  now: Date,
): Promise<ReviewCheck> {
  const sent = typeof token === "string" && token.length > 0;
  if (!store.reviewLinks) return { required: false, link: null, sent };
  const [required, found] = await Promise.all([
    project.reviewLinksOnly ?? store.reviewLinks.required(project.id),
    sent ? store.reviewLinks.find(await hashToken(token)) : null,
  ]);
  const link = found && found.projectId === project.id && linkWorks(found, now) ? found : null;
  return { required, link, sent };
}

/** The answer to the widget's access check. */
export function widgetAccess(
  { required, link, sent }: ReviewCheck,
  emailCapture?: EmailCaptureMode,
  nameCapture?: boolean,
  formFields?: WidgetFormField[],
): WidgetAccess {
  return {
    show: !required || link !== null,
    review: link ? "valid" : sent ? "invalid" : "none",
    ...(link && { reviewer: { name: link.name, ...(link.email && { email: link.email }) } }),
    // "off" is what a widget assumes when it isn't told
    ...(emailCapture && emailCapture !== "off" && { emailCapture }),
    ...(nameCapture && { nameCapture: true }),
    ...(formFields && formFields.length > 0 && { formFields }),
  };
}

/** What a report sent through the link records of it. */
export function reportReviewLink(link: ReviewLinkRecord): ReportReviewLink {
  return { id: link.id, name: link.name };
}

/** Records the link's use, unless that was done in the last few minutes. */
export async function touchLink(store: Store, link: ReviewLinkRecord, now: Date): Promise<void> {
  if (link.lastUsedAt && now.getTime() - link.lastUsedAt.getTime() < REVIEW_TOUCH_INTERVAL_MS) return;
  await store.reviewLinks?.touch(link.id, now);
}

/** `params` (`a=1&b=2`) without the review link's parameter; null when that
 *  leaves none. */
function dropReviewParam(params: string): string | null {
  const kept = params.split("&").filter((pair) => {
    const name = pair.split("=", 1)[0] ?? "";
    let decoded = name;
    try {
      decoded = decodeURIComponent(name);
    } catch {
      // a malformed escape: compare the name as written
    }
    return decoded !== REVIEW_LINK_PARAM;
  });
  return kept.length > 0 ? kept.join("&") : null;
}

/**
 * A report's page address without the review link's token. The widget takes
 * it off the address as it starts, but one that doesn't (an older widget, a
 * transport with review links off, a token after `#` under hash routing)
 * would otherwise put a live link into the report, its tickets and what
 * agents read. Taken out of the query string and the fragment's; everything
 * else is left as written.
 */
export function stripReviewToken(url: string): string {
  if (!/tellfix(_|%5f)review/i.test(url)) return url;
  const hashAt = url.indexOf("#");
  const beforeHash = hashAt < 0 ? url : url.slice(0, hashAt);
  const hash = hashAt < 0 ? null : url.slice(hashAt + 1);
  let out = withoutReviewParam(beforeHash);
  if (hash === null) return out;
  if (hash.includes("?")) out += `#${withoutReviewParam(hash)}`;
  else if (hash.includes("=")) {
    const kept = dropReviewParam(hash);
    if (kept !== null) out += `#${kept}`;
  } else out += `#${hash}`;
  return out;
}

/** `path?query` without the review link's parameter, and without the `?`
 *  when nothing else is left. */
function withoutReviewParam(address: string): string {
  const at = address.indexOf("?");
  if (at < 0) return address;
  const kept = dropReviewParam(address.slice(at + 1));
  return kept === null ? address.slice(0, at) : `${address.slice(0, at + 1)}${kept}`;
}
