import type { Issue, SimilarIssue } from "@tellfix/shared";
import { isAppReport, placeName } from "@tellfix/cli/src/environment.ts";
import { oneLine as formatOneLine } from "@tellfix/cli/src/format.ts";
import { formatIssueLines, saidIn, STEPS_SHOWN } from "@tellfix/cli/src/issue-format.ts";

import { failedRequests, type Step } from "./steps.ts";

// Reports as the MCP tools hand them to a model: the same reading order as
// `tellfix issue view` (packages/cli), with links in place of saved files.

/** One line, at most `max` characters. */
function oneLine(value: string, max: number): string {
  return formatOneLine(value, max, { trimEnd: false });
}

/** A report's title, for search results: what it says, or where it was sent from. */
export function title(issue: Issue): string {
  const where = issue.metadata.url || placeName(issue.metadata);
  const kind = issue.kind === "feature" ? "Feature request" : "Bug report";
  return oneLine(saidIn(issue) || (where ? `${kind} on ${where}` : kind), 100);
}

/** A report in a list: enough to choose which to read. */
export function issueSummary(issue: Issue) {
  return {
    id: issue.id,
    kind: issue.kind,
    status: issue.status,
    ...(issue.closeReason && { closeReason: issue.closeReason }),
    ...(issue.duplicateOf && { duplicateOf: issue.duplicateOf }),
    priority: issue.priority,
    ...(issue.similarCount && { similarOpenReports: issue.similarCount }),
    ...(issue.metadata.forAgent && { forAgent: true }),
    createdAt: issue.createdAt,
    said: oneLine(saidIn(issue), 200),
    page: issue.metadata.url,
    ...(isAppReport(issue.metadata) && {
      screen: issue.metadata.title,
      ...(issue.metadata.app && { app: `${issue.metadata.app.version} (${issue.metadata.app.build})` }),
    }),
    consoleErrors: issue.metadata.consoleErrors.length,
    ...(issue.metadata.requests && { failedRequests: failedRequests(issue.metadata).length }),
    has: [
      issue.screenshot && "screenshot",
      issue.video && "recording",
      issue.audio && "voice note",
      issue.session && "session replay",
      issue.events && "steps",
      issue.crash && issue.crash.kind,
    ].filter(Boolean),
  };
}

/** How a similar report is listed: its id, how alike, why, and what it says. */
export function similarLine({ issue, score, reasons }: SimilarIssue): string {
  const why = reasons.map((reason) => reason.replaceAll("_", " ")).join(", ");
  return `${issue.id}  ${Math.round(score * 100)}% (${why})  ${oneLine(saidIn(issue) || issue.metadata.url, 80)}`;
}

/** One report as text, top to bottom: what was said, where, by whom, what
 *  broke, what they did (`steps`, read from the session replay: null when it
 *  couldn't be read), its files, and the open reports that look like it. */
export function issueText(
  issue: Issue,
  link: string,
  steps?: readonly Step[] | null,
  similar: readonly SimilarIssue[] = [],
): string {
  const viewAll = `npx -y @tellfix/cli issue view ${issue.id}`;
  const lines = formatIssueLines(issue, {
    steps,
    includeReviewLink: true,
    extraFields: [["Dashboard", link]],
    formatCreated: (iso) => iso,
    fieldGap: " ",
    trimEllipsis: false,
    moreStepsSuffix: `more: \`${viewAll}\` saves them all`,
    unreadableReplayNote: `Steps: the session replay couldn't be read here; \`${viewAll}\` reads it on your machine.`,
    unreadableAppStepsNote: `Steps: the app's steps couldn't be read here; \`${viewAll}\` saves them.`,
    maxTrailLines: STEPS_SHOWN,
    linksHeading: "Files (links expire; get the report again for new ones):",
  });
  if (similar.length > 0) {
    lines.push("", `Similar open reports (${similar.length}; merge with update_issues duplicate_of):`);
    for (const match of similar) lines.push(`  ${similarLine(match)}`);
  }
  return lines.join("\n");
}
