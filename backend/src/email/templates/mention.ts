import type { RenderedEmail } from "./early-access.ts";

interface MentionEmailInput {
  authorName: string;
  projectName: string;
  issueTitle: string;
  commentBody: string;
  url: string;
}

export function commentMentionEmail(input: MentionEmailInput): RenderedEmail {
  const { authorName, projectName, issueTitle, commentBody, url } = input;
  const snippet = commentBody.length > 280 ? `${commentBody.slice(0, 277)}...` : commentBody;
  const subject = `${authorName} mentioned you in ${projectName}`;

  const text = [
    `${authorName} mentioned you on "${issueTitle}" (${projectName}):`,
    "",
    snippet,
    "",
    "Open the discussion in Tellfix:",
    url,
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
                <h1 style="margin:0 0 8px;font-size:18px;line-height:1.35;font-weight:600;color:#fafafa;letter-spacing:-0.02em;">
                  ${escapeHtml(authorName)} mentioned you
                </h1>
                <p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#737373;">
                  ${escapeHtml(projectName)} · ${escapeHtml(issueTitle)}
                </p>
                <div style="margin:0 0 24px;padding:14px 16px;background:#171717;border:1px solid #262626;border-radius:10px;font-size:14px;line-height:1.6;color:#e5e5e5;white-space:pre-wrap;">
                  ${escapeHtml(snippet)}
                </div>
                <table role="presentation" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="border-radius:10px;background:#fafafa;">
                      <a href="${escapeHtml(url)}" style="display:inline-block;padding:10px 20px;font-size:14px;font-weight:600;color:#0a0a0a;text-decoration:none;border-radius:10px;">
                        View discussion
                      </a>
                    </td>
                  </tr>
                </table>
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
