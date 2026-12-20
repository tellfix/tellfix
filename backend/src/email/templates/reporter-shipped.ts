// Automated email sent to feature-request reporters when the linked feature
// moves to `shipped`. Inline styles only; omits internal dashboard URLs,
// private triage notes, and sensitive session metadata.

import { escapeHtml, renderEmailLayout, type RenderedEmail } from "./layout.ts";

export interface ReporterShippedEmailInput {
  projectName: string;
  featureTitle: string;
  featureDescription?: string | null;
  /** The project's own words (`resolutionMessage`), shown after the feature
   *  summary; null for none. Plain text. */
  message?: string | null;
  unsubscribeUrl: string;
}

export function reporterShippedEmail(input: ReporterShippedEmailInput): RenderedEmail {
  const { projectName, featureTitle, unsubscribeUrl } = input;
  const description = input.featureDescription?.trim() ? truncate(input.featureDescription.trim(), 280) : null;
  const message = input.message?.trim() || null;
  const subject = `Feature shipped in ${projectName}: ${truncate(featureTitle.trim(), 80)}`;

  const text = [
    `Good news: the ${projectName} team shipped a feature you requested: ${featureTitle.trim()}.`,
    ...(description ? ["", description] : []),
    ...(message ? ["", message] : []),
    "",
    `Thanks for helping shape ${projectName}.`,
    "",
    `Unsubscribe from automated updates for ${projectName}: ${unsubscribeUrl}`,
  ].join("\n");

  const html = renderEmailLayout({
    body: `<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:#fafafa;letter-spacing:-0.02em;">
                  A feature you requested has shipped
                </h1>
                <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#a3a3a3;">
                  The <strong style="color:#fafafa;">${escapeHtml(projectName)}</strong> team shipped <strong style="color:#fafafa;">${escapeHtml(featureTitle.trim())}</strong>.
                </p>
                ${
                  description
                    ? `<div style="margin:0 0 16px;padding:14px 16px;background:#0a0a0a;border:1px solid #262626;border-radius:10px;font-size:14px;line-height:1.6;color:#e5e5e5;">${escapeHtml(description)}</div>`
                    : ""
                }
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

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}
