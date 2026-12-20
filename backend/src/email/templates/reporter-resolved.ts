// Automated resolution email sent to a reporter when their issue status
// transitions to `resolved`. Inline styles only.

import type { IssueKind } from "@tellfix/shared";

import { escapeHtml, renderEmailLayout, type RenderedEmail } from "./layout.ts";

export interface ReporterResolvedEmailInput {
  projectName: string;
  issueId: string;
  kind: IssueKind;
  summary: string | null;
  /** The project's own words (`resolutionMessage`), shown after the report;
   *  null for none. Plain text. */
  message?: string | null;
  unsubscribeUrl: string;
}

export function reporterResolvedEmail(input: ReporterResolvedEmailInput): RenderedEmail {
  const { projectName, issueId, kind, summary, unsubscribeUrl } = input;
  const message = input.message?.trim() || null;
  const kindLabel = kind === "feature" ? "feature request" : "report";
  const shortId = issueId.slice(0, 8);
  const subject = `Your ${kindLabel} for ${projectName} has been resolved`;
  const snippet = summary ? truncate(summary.trim(), 280) : null;

  const text = [
    `Good news: the ${projectName} team marked your ${kindLabel} (#${shortId}) as resolved.`,
    ...(snippet ? ["", `Original ${kindLabel}: ${snippet}`] : []),
    ...(message ? ["", message] : []),
    "",
    "Thanks for helping improve the product.",
    "",
    `Unsubscribe from automated updates for ${projectName}: ${unsubscribeUrl}`,
  ].join("\n");

  const html = renderEmailLayout({
    body: `<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:#fafafa;letter-spacing:-0.02em;">
                  Your ${escapeHtml(kindLabel)} has been resolved
                </h1>
                <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#a3a3a3;">
                  The <strong style="color:#fafafa;">${escapeHtml(projectName)}</strong> team marked your ${escapeHtml(kindLabel)} <span style="color:#e5e5e5;">#${escapeHtml(shortId)}</span> as resolved.
                </p>
                ${
                  snippet
                    ? `<div style="margin:0 0 16px;padding:14px 16px;background:#0a0a0a;border:1px solid #262626;border-radius:10px;font-size:14px;line-height:1.6;color:#e5e5e5;">${escapeHtml(snippet)}</div>`
                    : ""
                }
                ${
                  message
                    ? `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#e5e5e5;white-space:pre-line;">${escapeHtml(message)}</p>`
                    : ""
                }
                <p style="margin:24px 0 0;font-size:12px;line-height:1.6;color:#737373;">
                  Thanks for helping improve ${escapeHtml(projectName)}.
                  <a href="${escapeHtml(unsubscribeUrl)}" style="color:#a3a3a3;text-decoration:underline;">Unsubscribe</a>
                </p>`,
  });

  return { subject, html, text };
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}
