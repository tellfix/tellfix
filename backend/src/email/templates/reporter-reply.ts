// Public reply email sent to a reporter when a teammate posts a public comment
// on their report. Inline styles only.

import type { IssueKind } from "@tellfix/shared";

import { escapeHtml, renderCtaButton, renderEmailLayout, type RenderedEmail } from "./layout.ts";

export interface ReporterReplyEmailInput {
  projectName: string;
  authorName: string;
  issueId: string;
  issueTitle: string;
  kind: IssueKind;
  commentBody: string;
  replyUrl?: string;
  unsubscribeUrl: string;
}

export function reporterReplyEmail(input: ReporterReplyEmailInput): RenderedEmail {
  const { projectName, authorName, issueId, issueTitle, kind, commentBody, replyUrl, unsubscribeUrl } = input;
  const kindLabel = kind === "feature" ? "feature request" : "report";
  const shortId = issueId.slice(0, 8);
  const snippet = truncate(commentBody.trim(), 1200);
  const subject = `New reply on your ${kindLabel} for ${projectName}`;

  const text = [
    `${authorName} from ${projectName} replied to your ${kindLabel} (#${shortId}: ${issueTitle}):`,
    "",
    snippet,
    ...(replyUrl ? ["", "View the report and reply:", replyUrl] : []),
    "",
    `Unsubscribe from updates for ${projectName}: ${unsubscribeUrl}`,
  ].join("\n");

  const html = renderEmailLayout({
    body: `<h1 style="margin:0 0 8px;font-size:18px;line-height:1.35;font-weight:600;color:#fafafa;letter-spacing:-0.02em;">
                  New reply from ${escapeHtml(projectName)}
                </h1>
                <p style="margin:0 0 16px;font-size:13px;line-height:1.5;color:#737373;">
                  ${escapeHtml(authorName)} replied to your ${escapeHtml(kindLabel)} #${escapeHtml(shortId)} · ${escapeHtml(issueTitle)}
                </p>
                <div style="margin:0 0 24px;padding:14px 16px;background:#171717;border:1px solid #262626;border-radius:10px;font-size:14px;line-height:1.6;color:#e5e5e5;white-space:pre-wrap;">
                  ${escapeHtml(snippet)}
                </div>
                ${replyUrl ? renderCtaButton(replyUrl, "View report and reply", { size: "compact" }) : ""}
                <p style="margin:24px 0 0;font-size:12px;line-height:1.6;color:#737373;">
                  You received this because you submitted a ${escapeHtml(kindLabel)} to ${escapeHtml(projectName)}.
                  <a href="${escapeHtml(unsubscribeUrl)}" style="color:#a3a3a3;text-decoration:underline;">Unsubscribe</a>
                </p>`,
  });

  return { subject, html, text };
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}
