// Notification sent when a team member is @mentioned in an issue comment.
// Inline styles only (email clients strip <style>/external CSS).
// User-supplied text is escaped before going into HTML.

import type { RenderedEmail } from "./early-access.ts";

interface CommentMentionEmailInput {
  /** Who wrote the comment; null falls back to "A teammate". */
  author: string | null;
  /** The report's title or fallback label. */
  reportTitle: string;
  /** Comment body (trimmed and excerpted if long). */
  body: string;
  /** Direct dashboard URL to the report. */
  url: string;
}

const MAX_EXCERPT_LENGTH = 280;

function excerptOf(body: string): string {
  const trimmed = body.trim().replace(/\s+/g, " ");
  if (trimmed.length <= MAX_EXCERPT_LENGTH) return trimmed;
  return `${trimmed.slice(0, MAX_EXCERPT_LENGTH - 1).trimEnd()}…`;
}

export function commentMentionEmail(input: CommentMentionEmailInput): RenderedEmail {
  const who = input.author?.trim() || "A teammate";
  const title = input.reportTitle.trim() || "Untitled report";
  const excerpt = excerptOf(input.body);
  const subject = `${who} mentioned you on "${title}"`;

  const text = [
    `${who} mentioned you in a comment on "${title}":`,
    "",
    excerpt,
    "",
    "Open the report to reply:",
    input.url,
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
                <h1 style="margin:0 0 12px;font-size:18px;line-height:1.35;font-weight:600;color:#fafafa;letter-spacing:-0.02em;">
                  ${escapeHtml(who)} mentioned you
                </h1>
                <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#a3a3a3;">
                  On <strong style="color:#fafafa;font-weight:600;">${escapeHtml(title)}</strong>
                </p>
                <div style="margin:0 0 24px;padding:14px 16px;background:#171717;border:1px solid #262626;border-radius:10px;font-size:14px;line-height:1.6;color:#e5e5e5;">
                  ${escapeHtml(excerpt)}
                </div>
                <table role="presentation" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="border-radius:10px;background:#fafafa;">
                      <a href="${escapeHtml(input.url)}" style="display:inline-block;padding:12px 24px;font-size:14px;font-weight:600;color:#0a0a0a;text-decoration:none;border-radius:10px;">
                        View report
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
