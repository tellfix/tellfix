// The sign-in link sent when someone enters their email instead of using
// Google. Same shape as the other templates: a subject + html + text triple the
// caller hands to the active emailer. Inline styles only (email clients strip
// <style>/external CSS).

import { renderCtaButton, renderEmailLayout } from "./layout.ts";
import type { RenderedEmail } from "./layout.ts";

/**
 * @param url  The one-time callback URL Auth.js generated. Never log it - it is
 *             a bearer credential for the duration of `expiresMinutes`.
 */
export function magicLinkEmail(url: string, expiresMinutes: number): RenderedEmail {
  const subject = "Your Tellfix sign-in link";

  const text = [
    "Sign in to Tellfix.",
    "",
    "Open this link and you're in - no password to remember:",
    url,
    "",
    `The link works once and expires in ${expiresMinutes} minutes.`,
    "",
    "If you didn't ask to sign in, you can ignore this email. Nobody can get",
    "into your account without the link above.",
    "",
    "Ganesh",
  ].join("\n");

  const html = renderEmailLayout({
    body: `<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:#fafafa;letter-spacing:-0.02em;">
                  Sign in to Tellfix
                </h1>
                <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#a3a3a3;">
                  Click the button below and you're in - no password to remember.
                </p>
                ${renderCtaButton(url, "Sign in")}
                <p style="margin:24px 0 0;font-size:13px;line-height:1.6;color:#737373;">
                  The link works once and expires in ${expiresMinutes} minutes.
                </p>
                <p style="margin:16px 0 0;font-size:13px;line-height:1.6;color:#737373;">
                  If you didn't ask to sign in, you can ignore this email. Nobody
                  can get into your account without this link.
                </p>`,
  });

  return { subject, html, text };
}
