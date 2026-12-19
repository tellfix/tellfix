import { escapeHtml, renderCtaButton, renderEmailLayout } from "./layout.ts";
import type { RenderedEmail } from "./layout.ts";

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

  const html = renderEmailLayout({
    body: `<h1 style="margin:0 0 8px;font-size:18px;line-height:1.35;font-weight:600;color:#fafafa;letter-spacing:-0.02em;">
                  ${escapeHtml(authorName)} mentioned you
                </h1>
                <p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#737373;">
                  ${escapeHtml(projectName)} · ${escapeHtml(issueTitle)}
                </p>
                <div style="margin:0 0 24px;padding:14px 16px;background:#171717;border:1px solid #262626;border-radius:10px;font-size:14px;line-height:1.6;color:#e5e5e5;white-space:pre-wrap;">
                  ${escapeHtml(snippet)}
                </div>
                ${renderCtaButton(url, "View discussion", { size: "compact" })}`,
  });

  return { subject, html, text };
}
