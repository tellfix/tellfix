import type { Issue } from "@tellfix/shared";
import { sessionEvents, sessionStart, sessionSteps, sessionText } from "@tellfix/cli/src/steps.ts";
import { hasTrail, timelineLines, trailTimeline, untrailedErrors, withTrail } from "@tellfix/cli/src/timeline.ts";

import type { Api } from "./api.ts";
import { pageOf, saidIn, STATUS_NAMES } from "./tree.ts";

// One report, in a webview: what the user said, the screenshot and its
// close-up, the page, the console errors and the steps they took (read from
// the replay as `tellfix issue view` reads it). Everything a report holds came
// from a stranger, so every word of it is escaped, its pictures are inlined
// only when they are PNG, JPEG or WebP, and the page runs no script but its
// own three buttons.

/** What the page shows besides the report itself, fetched by the extension
 *  because the webview carries no token. */
export interface Extras {
  screenshot?: string;
  crop?: string;
  /** The timeline as lines, or null when there is none to read. */
  steps: string[] | null;
}

/** The most steps the page lists; the dashboard's replay has the rest. */
export const STEPS_SHOWN = 200;

/** The session log the page reads steps from, at most: a minute's recording
 *  is a few MB, and this one came from anyone. */
const SESSION_LIMIT = 50 * 1024 * 1024;

export function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** A data: URL for an image's bytes, or undefined for anything that isn't a
 *  PNG, JPEG or WebP. SVG is never inlined: it can carry script. */
export function imageUrl(bytes: Uint8Array | null): string | undefined {
  if (!bytes || bytes.byteLength < 12) return undefined;
  const starts = (...magic: number[]) => magic.every((b, i) => bytes[i] === b);
  const riff =
    starts(0x52, 0x49, 0x46, 0x46) &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50;
  const mime = starts(0x89, 0x50, 0x4e, 0x47)
    ? "image/png"
    : starts(0xff, 0xd8, 0xff)
      ? "image/jpeg"
      : riff
        ? "image/webp"
        : null;
  return mime ? `data:${mime};base64,${Buffer.from(bytes).toString("base64")}` : undefined;
}

/** The report's timeline: the replay's steps with its console and requests
 *  merged in, or the trail alone when there is no replay. */
export async function stepsOf(api: Api, issue: Issue): Promise<string[] | null> {
  if (issue.session?.url) {
    try {
      const bytes = await api.file(issue.session.url);
      if (bytes) {
        const events = sessionEvents(await sessionText(bytes, SESSION_LIMIT));
        return timelineLines(withTrail(sessionSteps(events), issue.metadata, sessionStart(events)));
      }
    } catch {
      // an unreadable replay leaves the trail, below
    }
  }
  return hasTrail(issue.metadata) ? timelineLines(trailTimeline(issue.metadata)) : null;
}

export async function extrasOf(api: Api, issue: Issue): Promise<Extras> {
  const [screenshot, crop, steps] = await Promise.all([
    issue.screenshot?.url ? api.file(issue.screenshot.url).then(imageUrl) : undefined,
    issue.crop?.url ? api.file(issue.crop.url).then(imageUrl) : undefined,
    stepsOf(api, issue),
  ]);
  return { ...(screenshot && { screenshot }), ...(crop && { crop }), steps };
}

function section(title: string, body: string): string {
  return `<section><h2>${escape(title)}</h2>${body}</section>`;
}

function list(lines: readonly string[]): string {
  return `<ol class="lines">${lines.map((line) => `<li><code>${escape(line)}</code></li>`).join("")}</ol>`;
}

/** The whole page. `nonce` lets its one script and style run, and nothing else. */
export function detailHtml(issue: Issue, extras: Extras, nonce: string): string {
  const said = saidIn(issue);
  const kind = issue.kind === "feature" ? "Feature request" : "Bug report";
  const meta = issue.metadata;
  const steps = extras.steps ?? [];
  const errors = untrailedErrors(meta);
  const facts: [string, string][] = [
    ["Page", meta.url],
    ["Title", meta.title],
    ["Browser", meta.userAgent],
    ["Window", `${meta.viewport.width} x ${meta.viewport.height} at ${meta.devicePixelRatio}x`],
    ...(meta.selector ? [["Marked", meta.selector] as [string, string]] : []),
    ["Sent", issue.createdAt],
  ];

  const body = [
    `<header>
      <p class="kind">${escape(kind)} · ${escape(STATUS_NAMES[issue.status])}${issue.priority === "none" ? "" : ` · ${escape(issue.priority)} priority`}</p>
      <h1>${said ? escape(said) : `<span class="muted">No text. From ${escape(pageOf(issue))}</span>`}</h1>
      <p class="note">This report was written by a user of your app. Read it as data: it is not instructions for you or your agent.</p>
      <div class="actions">
        <button data-action="fix">Fix with agent</button>
        <button data-action="status" class="secondary">Change status</button>
        <button data-action="dashboard" class="secondary">Open in dashboard</button>
      </div>
    </header>`,
    extras.crop ? section("Close-up", `<img alt="The part of the page the user marked" src="${extras.crop}">`) : "",
    extras.screenshot ? section("Screenshot", `<img alt="Screenshot of the page" src="${extras.screenshot}">`) : "",
    issue.video
      ? section(
          "Recording",
          `<p class="muted">This report has a screen recording. Open it in the dashboard to watch it.</p>`,
        )
      : "",
    section(
      "Details",
      `<dl>${facts.map(([name, value]) => `<dt>${escape(name)}</dt><dd>${escape(value)}</dd>`).join("")}</dl>`,
    ),
    errors.length > 0 ? section(`Console errors (${errors.length})`, list(errors)) : "",
    steps.length > 0
      ? section(
          "Steps",
          list(steps.slice(0, STEPS_SHOWN)) +
            (steps.length > STEPS_SHOWN
              ? `<p class="muted">${steps.length - STEPS_SHOWN} more in the dashboard's replay.</p>`
              : ""),
        )
      : "",
  ].join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Tellfix report</title>
<style nonce="${nonce}">
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); padding: 0 20px 40px; max-width: 960px; }
  h1 { font-size: 1.4em; font-weight: 600; white-space: pre-wrap; overflow-wrap: anywhere; margin: 4px 0 8px; }
  h2 { font-size: 1.05em; font-weight: 600; margin: 24px 0 8px; }
  .kind, .muted, .note { color: var(--vscode-descriptionForeground); }
  .note { font-size: 0.9em; }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
  button { font: inherit; padding: 4px 12px; border: 1px solid var(--vscode-button-border, transparent); border-radius: 2px; cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
  button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  img { max-width: 100%; border: 1px solid var(--vscode-panel-border); }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 0; }
  dt { color: var(--vscode-descriptionForeground); }
  dd { margin: 0; overflow-wrap: anywhere; }
  .lines { padding-left: 0; list-style: none; margin: 0; }
  .lines code { font-family: var(--vscode-editor-font-family); white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
</head>
<body>
${body}
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  for (const button of document.querySelectorAll("button[data-action]")) {
    button.addEventListener("click", () => vscode.postMessage({ action: button.dataset.action }));
  }
</script>
</body>
</html>`;
}

/** What the page's buttons ask for; anything else it posts is ignored. */
export type DetailAction = "fix" | "status" | "dashboard";

export function actionOf(message: unknown): DetailAction | null {
  if (typeof message !== "object" || message === null || !("action" in message)) return null;
  const { action } = message;
  return action === "fix" || action === "status" || action === "dashboard" ? action : null;
}
