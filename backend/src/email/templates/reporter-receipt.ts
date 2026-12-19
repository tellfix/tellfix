// Automated receipt email sent to a reporter after submitting a bug report or
// feature request. It carries nothing the sender of the report wrote: /ingest
// is public, so its text and page address could be anyone's words.

import type { IssueKind } from "@tellfix/shared";

import { escapeHtml, renderEmailLayout, type RenderedEmail } from "./layout.ts";

export interface ReporterReceiptEmailInput {
  projectName: string;
  issueId: string;
  kind: IssueKind;
  unsubscribeUrl: string;
}

export function reporterReceiptEmail(input: ReporterReceiptEmailInput): RenderedEmail {
  const { projectName, issueId, kind, unsubscribeUrl } = input;
  const kindLabel = kind === "feature" ? "feature request" : "report";
  const shortId = issueId.slice(0, 8);
  const subject = `We received your ${kindLabel} for ${projectName}`;

  const text = [
    `Thanks for sending a ${kindLabel} to ${projectName}.`,
    "",
    `Reference: #${shortId}`,
    "",
    "The team has received your feedback and will follow up when there is an update.",
    "",
    `Unsubscribe from automated updates for ${projectName}: ${unsubscribeUrl}`,
  ].join("\n");

  const html = renderEmailLayout({
    body: `<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:#fafafa;letter-spacing:-0.02em;">
                  We received your ${escapeHtml(kindLabel)}
                </h1>
                <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#a3a3a3;">
                  Thanks for letting the <strong style="color:#fafafa;">${escapeHtml(projectName)}</strong> team know. Reference <span style="color:#e5e5e5;">#${escapeHtml(shortId)}</span>.
                </p>
                <p style="margin:0;font-size:15px;line-height:1.6;color:#a3a3a3;">
                  The team will follow up when there is an update.
                </p>
                <p style="margin:24px 0 0;font-size:12px;line-height:1.6;color:#737373;">
                  You are receiving this confirmation because you shared your email with ${escapeHtml(projectName)}.
                  <a href="${escapeHtml(unsubscribeUrl)}" style="color:#a3a3a3;text-decoration:underline;">Unsubscribe</a>
                </p>`,
  });

  return { subject, html, text };
}
