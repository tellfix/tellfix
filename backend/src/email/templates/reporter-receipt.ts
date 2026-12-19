// Automated receipt email sent to a reporter after submitting a bug report or
// feature request. Inline styles only (email clients strip <style>/external CSS).

import type { IssueKind } from "@tellfix/shared";

import type { RenderedEmail } from "./early-access.ts";

export interface ReporterReceiptEmailInput {
  projectName: string;
  issueId: string;
  kind: IssueKind;
  summary: string | null;
  pageUrl: string | null;
  unsubscribeUrl: string;
}

export function reporterReceiptEmail(input: ReporterReceiptEmailInput): RenderedEmail {
  const { projectName, issueId, kind, summary, pageUrl, unsubscribeUrl } = input;
  const kindLabel = kind === "feature" ? "feature request" : "report";
  const shortId = issueId.slice(0, 8);
  const subject = `We received your ${kindLabel} for ${projectName}`;
  const snippet = summary ? truncate(summary.trim(), 280) : null;

  const text = [
    `Thanks for sending a ${kindLabel} to ${projectName}.`,
    "",
    `Reference: #${shortId}`,
    ...(snippet ? ["", `Summary: ${snippet}`] : []),
    ...(pageUrl ? [`Page: ${pageUrl}`] : []),
    "",
    "The team has received your feedback and will follow up when there is an update.",
    "",
    `Unsubscribe from automated updates for ${projectName}: ${unsubscribeUrl}`,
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
                  We received your ${escapeHtml(kindLabel)}
                </h1>
                <p style="margin:0 0 20px;font-size:15px;line-height:1.6;color:#a3a3a3;">
                  Thanks for letting the <strong style="color:#fafafa;">${escapeHtml(projectName)}</strong> team know. Reference <span style="color:#e5e5e5;">#${escapeHtml(shortId)}</span>.
                </p>
                ${
                  snippet
                    ? `<div style="margin:0 0 16px;padding:14px 16px;background:#0a0a0a;border:1px solid #262626;border-radius:10px;font-size:14px;line-height:1.6;color:#e5e5e5;">${escapeHtml(snippet)}</div>`
                    : ""
                }
                ${
                  pageUrl
                    ? `<p style="margin:0 0 20px;font-size:13px;line-height:1.5;color:#737373;word-break:break-all;">Page: ${escapeHtml(pageUrl)}</p>`
                    : ""
                }
                <p style="margin:24px 0 0;font-size:12px;line-height:1.6;color:#737373;">
                  You are receiving this confirmation because you shared your email with ${escapeHtml(projectName)}.
                  <a href="${escapeHtml(unsubscribeUrl)}" style="color:#a3a3a3;text-decoration:underline;">Unsubscribe</a>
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
