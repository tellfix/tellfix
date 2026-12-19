import { createHash } from "node:crypto";
import type { Adapter } from "@auth/core/adapters";

/**
 * The one account that app directories' reviewers (Claude's, ChatGPT's,
 * Grok's...) sign in to when they test the Tellfix connector. They can't read
 * our inbox for a sign-in code, and with no free plan they can't make an
 * account of their own that gets anywhere. So for this one address the code
 * is fixed (AUTH_REVIEWER_CODE) and no email is sent; the reviewer types it on
 * the login page like any other code.
 *
 * The attempt limit still applies (five tries in any 15 minutes,
 * code-attempts.ts), but it protects a fixed code less than a random one:
 * a wrong guess rules a code out for good, so someone who knows the address
 * can work through about 480 codes a day. So the code stops working at
 * `until`, after which the address signs in like any other, and the account
 * holds demo data only. Keep the window to the review, and change the code
 * for the next one.
 *
 * Reviewers share the address, so five wrong tries by anyone lock all of them
 * out for 15 minutes, and a code one reviewer used is gone for the next: they
 * press "Send a new code" and type the same code again.
 */
export interface ReviewerSignIn {
  /** Lower-cased, the way Auth.js passes addresses along. */
  email: string;
  /** Six digits, the length the login page takes. */
  code: string;
  /** When the code stops working. */
  until: Date;
}

export function isReviewerCode(code: string): boolean {
  return /^\d{6}$/.test(code);
}

/** A plain address, nothing Auth.js would rewrite: no name, no spaces, no
 *  second domain after a comma. */
export function isReviewerEmail(email: string): boolean {
  return /^[^\s@,<>"]+@[^\s@,<>"]+\.[^\s@,<>"]+$/.test(email);
}

/** The reviewer, while the code still works. */
export function activeReviewer(reviewer: ReviewerSignIn | null, now = new Date()): ReviewerSignIn | null {
  return reviewer && now < reviewer.until ? reviewer : null;
}

/**
 * The adapter with the reviewer's code put in place of the one Auth.js made,
 * for that address only. Auth.js stores sha256(code + secret), hex, and hashes
 * a typed code the same way, so the stored hash is all that needs to change.
 * The code also expires no later than `until`, so one asked for just before
 * then doesn't keep working for its usual 15 minutes.
 */
export function withReviewerCode(adapter: Adapter, reviewer: ReviewerSignIn | null, secret: string): Adapter {
  const { createVerificationToken } = adapter;
  if (!reviewer || !createVerificationToken) return adapter;
  const fixed = createHash("sha256").update(`${reviewer.code}${secret}`).digest("hex");
  return {
    ...adapter,
    async createVerificationToken(token) {
      if (token.identifier !== activeReviewer(reviewer)?.email) return createVerificationToken(token);
      const expires = token.expires < reviewer.until ? token.expires : reviewer.until;
      return createVerificationToken({ ...token, token: fixed, expires });
    },
  };
}
