// Automated email sent to feature-request reporters when the linked feature
// moves to `shipped`. Inline styles only; omits internal dashboard URLs,
// private triage notes, and sensitive session metadata.

import { escapeHtml, renderEmailLayout, type RenderedEmail } from "./layout.ts";

export interface ReporterShippedEmailInput {
  projectName: string;
  /** The feature's title, once the team has published it on its portal. Leave
   *  it out otherwise: it can come directly from another reporter's text. */
  featureTitle?: string | null;
  /** The project's reporter-facing resolution message. Never include internal
   *  feature details, which can come directly from another reporter's text. */
  message?: string | null;
  unsubscribeUrl: string;
}

export function reporterShippedEmail(input: ReporterShippedEmailInput): RenderedEmail {
  const { projectName, unsubscribeUrl } = input;
  const message = input.message?.trim() || null;
  const title = input.featureTitle?.trim().replace(/\s+/g, " ") || null;
  const what = title ? `"${title}"` : "A feature you requested";
  const subject = `${what} has shipped in ${projectName}`;

  const text = [
    title ? `The ${projectName} team shipped ${what}.` : `The ${projectName} team shipped a feature you requested.`,
    ...(message ? ["", message] : []),
    "",
    `Thanks for helping shape ${projectName}.`,
    "",
    `Unsubscribe from automated updates for ${projectName}: ${unsubscribeUrl}`,
  ].join("\n");

  const html = renderEmailLayout({
    body: `<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:#fafafa;letter-spacing:-0.02em;">
                  ${escapeHtml(what)} has shipped
                </h1>
                <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#a3a3a3;">
                  The <strong style="color:#fafafa;">${escapeHtml(projectName)}</strong> team shipped ${title ? escapeHtml(what) : "a feature you requested"}.
                </p>
                ${
                  message
                    ? `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#e5e5e5;white-space:pre-line;">${escapeHtml(message)}</p>`
                    : ""
                }
                <p style="margin:24px 0 0;font-size:12px;line-height:1.6;color:#737373;">
                  Thanks for helping shape ${escapeHtml(projectName)}.
                  <a href="${escapeHtml(unsubscribeUrl)}" style="color:#a3a3a3;text-decoration:underline;">Unsubscribe</a>
                </p>`,
  });

  return { subject, html, text };
}
