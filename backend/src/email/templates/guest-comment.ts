// Team notification email sent to the issue assignee (or project alert emails)
// when an external guest posts a comment on a shared report. Inline styles only.

import { escapeHtml, renderCtaButton, renderEmailLayout, type RenderedEmail } from "./layout.ts";

export interface GuestCommentEmailInput {
  guestName: string;
  guestEmail?: string | null;
  projectName: string;
  issueTitle: string;
  commentBody: string;
  url: string;
}

export function guestCommentEmail(input: GuestCommentEmailInput): RenderedEmail {
  const { guestName, guestEmail, projectName, issueTitle, commentBody, url } = input;
  const snippet = commentBody.length > 280 ? `${commentBody.slice(0, 277)}...` : commentBody;
  const guestLabel = guestEmail ? `${guestName} (${guestEmail})` : guestName;
  const subject = `${guestName} commented on a shared report in ${projectName}`;

  const text = [
    `${guestLabel} posted a guest comment on "${issueTitle}" (${projectName}):`,
    "",
    snippet,
    "",
    "Open the discussion in Tellfix:",
    url,
  ].join("\n");

  const html = renderEmailLayout({
    body: `<h1 style="margin:0 0 8px;font-size:18px;line-height:1.35;font-weight:600;color:#fafafa;letter-spacing:-0.02em;">
                  New guest comment from ${escapeHtml(guestName)}
                </h1>
                <p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#737373;">
                  ${escapeHtml(projectName)} · ${escapeHtml(issueTitle)}${guestEmail ? ` · ${escapeHtml(guestEmail)}` : ""}
                </p>
                <div style="margin:0 0 24px;padding:14px 16px;background:#171717;border:1px solid #262626;border-radius:10px;font-size:14px;line-height:1.6;color:#e5e5e5;white-space:pre-wrap;">
                  ${escapeHtml(snippet)}
                </div>
                ${renderCtaButton(url, "View discussion", { size: "compact" })}`,
  });

  return { subject, html, text };
}
