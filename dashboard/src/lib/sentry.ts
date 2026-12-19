import { isSentryOrgSlug } from "@tellfix/cli/src/sentry.ts";

/** What the field takes: a slug, or the organization's address pasted whole
 *  (`https://acme.sentry.io/issues/`), which is read for its slug. */
export function sentryOrgFrom(input: string): string | null {
  const value = input.trim().toLowerCase();
  if (!value) return "";
  const host = /^(?:https?:\/\/)?([a-z0-9_-]+)\.sentry\.io(?:[/?#]|$)/.exec(value)?.[1];
  const slug = host ?? value;
  return isSentryOrgSlug(slug) ? slug : null;
}
