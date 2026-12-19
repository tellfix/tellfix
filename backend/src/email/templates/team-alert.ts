// Automated team alert email sent to configured project recipients when a new
// bug report or feature request arrives. Inline styles only.

import type { IssueKind } from "@tellfix/shared";

import type { RenderedEmail } from "./early-access.ts";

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

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#0a0a0a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0a0a0a;padding:40px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#111111;border:1px solid #262626;border-radius:16px;padding:32px;">
            <tr>
              <td>
                <h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:#fafafa;letter-spacing:-0.02em;">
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
                <table role="presentation" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="border-radius:10px;background:#fafafa;">
                      <a href="${escapeHtml(dashboardUrl)}" style="display:inline-block;padding:12px 24px;font-size:15px;font-weight:600;color:#0a0a0a;text-decoration:none;border-radius:10px;">
                        Open report
                      </a>
                    </td>
                  </tr>
                </table>
                <p style="margin:24px 0 0;font-size:12px;line-height:1.6;color:#737373;">
                  Manage team alert recipients in your ${escapeHtml(projectName)} project settings.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, html, text };
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
