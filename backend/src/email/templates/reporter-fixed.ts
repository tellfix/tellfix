// Sent to the person who reported a bug once it is resolved, when the project
// turned that on (notify/). Same shape as the other templates: subject + html
// + text, inline styles only.
//
// Everything here except the layout is typed by someone: the project's name
// and message by its team, the report and its page by the reporter. All of it
// is escaped before it goes into the html.

import type { RenderedEmail } from "./early-access.ts";

export interface ReporterFixedEmailInput {
  projectName: string;
  /** The project's own words, or the default. Plain text; line breaks kept. */
  message: string;
  /** What the reporter wrote, cut short; null when they wrote nothing. */
  excerpt: string | null;
  /** The page they reported from. */
  pageUrl: string | null;
  /** Stops these emails from this project to this address. */
  unsubscribeUrl: string;
}

export function reporterFixedEmail(input: ReporterFixedEmailInput): RenderedEmail {
  const { projectName, message, excerpt, pageUrl, unsubscribeUrl } = input;
  const subject = `Fixed: the bug you reported in ${projectName}`;

  const about = [
    ...(excerpt ? [`You wrote: "${excerpt}"`] : []),
    ...(pageUrl ? [`On: ${pageUrl}`] : []),
  ];
  const text = [
    message,
    "",
    ...(about.length > 0 ? [...about, ""] : []),
    `You're getting this because you reported a bug in ${projectName}.`,
    `To stop these emails: ${unsubscribeUrl}`,
  ].join("\n");

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#f5f5f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f5f5f5;padding:40px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border:1px solid #e5e5e5;border-radius:16px;padding:32px;">
            <tr>
              <td>
                <h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:#0a0a0a;letter-spacing:-0.02em;">
                  The bug you reported is fixed
                </h1>
                <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#262626;">
                  ${escapeHtml(message).replaceAll("\n", "<br>")}
                </p>${
                  excerpt
                    ? `
                <p style="margin:0 0 8px;padding:12px 16px;border-left:3px solid #e5e5e5;font-size:14px;line-height:1.6;color:#525252;">
                  ${escapeHtml(excerpt)}
                </p>`
                    : ""
                }${
                  pageUrl
                    ? `
                <p style="margin:0 0 8px;font-size:13px;line-height:1.6;color:#737373;word-break:break-all;">
                  ${escapeHtml(pageUrl)}
                </p>`
                    : ""
                }
                <p style="margin:24px 0 0;font-size:12px;line-height:1.6;color:#a3a3a3;">
                  You're getting this because you reported a bug in ${escapeHtml(projectName)}.
                  <a href="${escapeHtml(unsubscribeUrl)}" style="color:#737373;">Stop these emails</a>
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

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
