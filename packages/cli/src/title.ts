import type { CapturedMetadata, CrashSummary } from "@tellfix/shared";

import { crashHeadline, crashKindLabel } from "./crash.ts";

/** "app.example.com/settings" from a full URL; returns the input if unparseable. */
export function pageLabel(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return url;
  }
}

/** One-line label for a report: the end-user's note if they wrote one, else
 *  a crash's headline, else the page's document title. The bare host+path is
 *  a last resort - inside a project the domain is constant context, not a
 *  title. The dashboard's lists and the API's merge summaries both use it. */
export function issueTitle(issue: {
  text?: string | null;
  metadata: Pick<CapturedMetadata, "title" | "url" | "app">;
  crash?: CrashSummary | null;
}): string {
  const text = issue.text?.trim();
  if (text) return text;
  // Nothing said: a crash names itself, as its ticket does.
  if (issue.crash) return `${crashKindLabel(issue.crash.kind).split(" ")[0]}: ${crashHeadline(issue.crash)}`;
  return issue.metadata.title || pageLabel(issue.metadata.url) || issue.metadata.app?.name || "Untitled report";
}
