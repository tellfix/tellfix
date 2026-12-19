// Automated team alert email sent to configured project recipients when a new
// bug report or feature request arrives. Inline styles only.

import type { IssueKind } from "@tellfix/shared";

import { escapeHtml, renderCtaButton, renderEmailLayout, type RenderedEmail } from "./layout.ts";

export interface TeamAlertEmailInput {
  projectName: string;
  issueId: string;
  kind: IssueKind;
  summary: string | null;
  reporter: string | null;
  pageUrl: string | null;
  dashboardUrl: string;
}

export function teamAlertEmail(input: TeamAlertEmailInput): RenderedEmail {
  const { projectName, issueId, kind, summary, reporter, pageUrl, dashboardUrl } = input;
  const kindLabel = kind === "feature" ? "feature request" : "bug report";
  const shortId = issueId.slice(0, 8);
  const subject = `New ${kindLabel} in ${projectName} (#${shortId})`;
  const snippet = summary ? truncate(summary.trim(), 320) : null;

  const text = [
    `A new ${kindLabel} arrived in ${projectName} (#${shortId}).`,
    ...(reporter ? [`Reporter: ${reporter}`] : []),
    ...(pageUrl ? [`Page: ${pageUrl}`] : []),
    ...(snippet ? ["", snippet] : []),
    "",
    `View in dashboard: ${dashboardUrl}`,
  ].join("\n");

  const html = renderEmailLayout({
    body: `<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:#fafafa;letter-spacing:-0.02em;">
                  New ${escapeHtml(kindLabel)} in ${escapeHtml(projectName)}
                </h1>
                ${
                  reporter
                    ? `<p style="margin:0 0 8px;font-size:14px;line-height:1.5;color:#a3a3a3;">Reporter: <span style="color:#e5e5e5;">${escapeHtml(reporter)}</span></p>`
                    : ""
                }
                ${
                  pageUrl
                    ? `<p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#737373;word-break:break-all;">Page: ${escapeHtml(pageUrl)}</p>`
                    : ""
                }
                ${
                  snippet
                    ? `<div style="margin:0 0 24px;padding:14px 16px;background:#0a0a0a;border:1px solid #262626;border-radius:10px;font-size:14px;line-height:1.6;color:#e5e5e5;">${escapeHtml(snippet)}</div>`
                    : ""
                }
                ${renderCtaButton(dashboardUrl, "Open report")}
                <p style="margin:24px 0 0;font-size:12px;line-height:1.6;color:#737373;">
                  Manage team alert recipients in your ${escapeHtml(projectName)} project settings.
                </p>`,
  });

  return { subject, html, text };
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}
