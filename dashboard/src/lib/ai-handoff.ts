import type { Issue } from "@tellfix/shared";

import { issueTitle } from "./issue";

/** Remember URLs minted in this browser session per issue so reopening the
 *  popover and clicking Copy for AI keep the link without storing tokens on disk. */
const sessionShareUrls = new Map<string, string>();

/** Returns the active share URL remembered in this browser session for an issue, if any. */
export function cachedShareUrl(issueId: string): string | null {
  return sessionShareUrls.get(issueId) ?? null;
}

/** Updates or clears the active share URL remembered in this browser session. */
export function setCachedShareUrl(issueId: string, url: string | null): void {
  if (url) sessionShareUrls.set(issueId, url);
  else sessionShareUrls.delete(issueId);
}

/**
 * Formats a structured prompt for handing a report off to a coding agent
 * (Claude Code, Cursor, Codex, etc.). Always includes the issue ID for the
 * Tellfix MCP `get_issue` tool, and includes the active public share link
 * when sharing is enabled.
 */
export function formatAiHandoff(issue: Issue, shareUrl?: string | null): string {
  const title = issueTitle(issue);
  const kind = issue.kind === "feature" ? "Feature request" : "Bug report";
  const lines = [
    `Investigate this Tellfix ${kind.toLowerCase()}: ${title}`,
    "",
    `- Issue ID: ${issue.id}`,
    `- Kind: ${kind}`,
    `- Status: ${issue.status}`,
    `- Priority: ${issue.priority}`,
  ];

  if (issue.metadata.url) {
    lines.push(`- Page: ${issue.metadata.url}`);
  }
  if (shareUrl) {
    lines.push(`- Share link: ${shareUrl}`);
  }

  const description = issue.text?.trim() || issue.audio?.transcript?.trim() || issue.video?.transcript?.trim() || "";
  if (description && description !== title) {
    lines.push("", "Report details:", description);
  }

  lines.push(
    "",
    `Use the Tellfix MCP \`get_issue\` tool with \`id: "${issue.id}"\` to load the full report, screenshot, console errors, network requests, and session replay steps.`,
  );

  return lines.join("\n");
}
