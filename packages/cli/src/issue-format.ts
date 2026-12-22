import type { Issue } from "@tellfix/shared";

import { crashLines } from "./crash.ts";
import { logsLabel, whereFields } from "./environment.ts";
import { fields, oneLine, when } from "./format.ts";
import { sentrySection } from "./sentry.ts";
import { stepsHeading, type Step } from "./steps.ts";
import {
  componentText,
  hasTrail,
  requestsSummary,
  shownTimeline,
  timelineLines,
  trailTimeline,
  untrailedErrors,
} from "./timeline.ts";

/** What a report says, in whichever form it was given: typed, or spoken and
 *  transcribed. */
export function saidIn(issue: Issue): string {
  return issue.text?.trim() || issue.audio?.transcript?.trim() || issue.video?.transcript?.trim() || "";
}

/** The most steps a report shows inline. */
export const STEPS_SHOWN = 80;

export function indent(body: string): string[] {
  return body.split("\n").map((line) => `  ${line}`.trimEnd());
}

export interface IssueFormatOptions {
  /** Steps from the session replay (or an app's events); `null` when there
   *  is one but it couldn't be read. */
  steps?: readonly Step[] | null | undefined;
  /** Where `steps` came from (defaults to the session replay when the report
   *  has one, else the app). */
  stepsFrom?: "session" | "app" | undefined;
  /** Whether to include the `Review link` row when present in metadata. */
  includeReviewLink?: boolean | undefined;
  /** Extra metadata rows appended after custom fields. */
  extraFields?: readonly (readonly [string, string | undefined])[] | undefined;
  /** How to format the `Created` timestamp (defaults to `when`). */
  formatCreated?: ((iso: string) => string) | undefined;
  /** Column separator in `fields` (defaults to `"  "`). */
  fieldGap?: string | undefined;
  /** Whether `oneLine` trims trailing spaces before the ellipsis (defaults to `true`). */
  trimEllipsis?: boolean | undefined;
  /** Suffix for the truncated replay steps line (`  ... N <moreStepsSuffix>`). */
  moreStepsSuffix: string;
  /** Note shown when `steps === null` and `issue.session` is present. */
  unreadableReplayNote?: string | undefined;
  /** Note shown when `steps === null` and an app's `issue.events` is present. */
  unreadableAppStepsNote?: string | undefined;
  /** Maximum standalone trail entries to show (unlimited when omitted). */
  maxTrailLines?: number | undefined;
  /** Saved local files, if downloaded to disk. */
  savedFiles?:
    | {
        readonly dir: string;
        readonly rows: readonly (readonly [string, string | undefined])[];
        /** What was saved, by name: `crash` when the whole crash was. */
        readonly files?: Readonly<Record<string, unknown>>;
      }
    | null
    | undefined;
  /** Heading used when rendering expiring attachment links instead of saved files. */
  linksHeading: string;
}

/** One report as text lines, top to bottom: what was said, where, by whom,
 *  what broke, what they did, its files, and where it was sent. */
export function formatIssueLines(issue: Issue, options: IssueFormatOptions): string[] {
  const { metadata } = issue;
  const who = metadata.identity;
  const reporter = who && [who.name, who.email && `<${who.email}>`, who.id && `id ${who.id}`].filter(Boolean).join(" ");
  const gap = options.fieldGap ?? "  ";
  const formatCreated = options.formatCreated ?? when;
  const trimEnd = options.trimEllipsis ?? true;

  const lines = [
    oneLine(saidIn(issue) || "(no text)", 100, { trimEnd }),
    ...fields(
      [
        ["ID", issue.id],
        ["Project", issue.projectId],
        ["Kind", issue.kind === "feature" ? "feature request" : "bug report"],
        ["Status", issue.closeReason ? `${issue.status} (${issue.closeReason})` : issue.status],
        ["Duplicate of", issue.duplicateOf],
        ["Priority", issue.priority],
        ["Importance", issue.importance],
        ["Created", formatCreated(issue.createdAt)],
        ["Reporter", reporter || undefined],
        ...(options.includeReviewLink ? ([["Review link", metadata.reviewLink?.name]] as const) : []),
        ...whereFields(metadata),
        ["Comment on", metadata.comment?.element],
        ["For agent", metadata.forAgent ? "yes, the user sent this for a coding agent" : undefined],
        ["Component", componentText(metadata.component)],
        ["Requests", requestsSummary(metadata)],
        ...(metadata.fields ?? []).map((field) => [field.label, field.value] as const),
        ...(options.extraFields ?? []),
      ],
      gap,
    ),
  ];

  if (metadata.comment?.quote) lines.push("", "Quoted from the page:", ...indent(metadata.comment.quote));
  if (issue.text?.trim()) lines.push("", "Text:", ...indent(issue.text.trim()));
  for (const [label, spoken] of [
    ["Voice note transcript", issue.audio?.transcript],
    ["Recording transcript", issue.video?.transcript],
  ] as const) {
    if (spoken?.trim()) lines.push("", `${label}:`, ...indent(spoken.trim()));
  }

  lines.push(...sentrySection(issue));

  // A report with a trail has its console errors on the timeline below, with
  // their times; an older one (or one without the trail's console) has only
  // this list.
  const trail = hasTrail(metadata);
  const errors = untrailedErrors(metadata);
  if (errors.length > 0) {
    lines.push("", `${logsLabel(metadata)} (${errors.length}):`);
    for (const error of errors) lines.push(...indent(`- ${error}`));
  }

  if (issue.crash) {
    const saved = options.savedFiles;
    const whole = saved ? (saved.files?.crash ? "crash.json" : undefined) : issue.crash.url;
    lines.push("", ...crashLines(issue.crash, whole));
  }

  const { steps } = options;
  if (steps && steps.length > 0) {
    const shown = shownTimeline(steps, STEPS_SHOWN);
    lines.push(
      "",
      stepsHeading(steps, options.stepsFrom ?? (issue.session ? "session" : "app"), trail),
      ...(shown.earlier > 0 ? [`  ... ${shown.earlier} earlier, from before the recording`] : []),
      ...timelineLines(shown.lines).map((line) => `  ${line}`),
    );
    if (shown.later > 0) lines.push(`  ... ${shown.later} ${options.moreStepsSuffix}`);
  } else {
    if (steps === null && issue.session && options.unreadableReplayNote) {
      lines.push("", options.unreadableReplayNote);
    } else if (steps === null && issue.events && options.unreadableAppStepsNote) {
      lines.push("", options.unreadableAppStepsNote);
    }
    const timeline = trail ? trailTimeline(metadata) : [];
    if (timeline.length > 0) {
      const cap = options.maxTrailLines;
      const truncated = cap !== undefined && timeline.length > cap;
      const visible = truncated ? timeline.slice(-cap) : timeline;
      lines.push(
        "",
        "Requests, console and user actions (oldest first, times from the first):",
        ...(truncated ? [`  ... ${timeline.length - cap} earlier`] : []),
        ...timelineLines(visible).map((line) => `  ${line}`),
      );
    }
  }

  if (options.savedFiles) {
    lines.push(
      "",
      `Files (saved in ${options.savedFiles.dir}):`,
      ...fields(options.savedFiles.rows, gap).map((line) => `  ${line}`),
    );
  } else {
    const attachments = fields(
      [
        ["Screenshot", issue.screenshot?.url],
        ["Close-up", issue.crop?.url],
        ["Recording", issue.video?.url],
        ["Voice note", issue.audio?.url],
        ["Session replay", issue.session?.url && `${issue.session.url} (gzipped rrweb events)`],
        ["App steps", issue.events?.url && `${issue.events.url} (the app's events, JSON)`],
        ["Crash", issue.crash?.url && `${issue.crash.url} (the whole crash, JSON)`],
      ],
      gap,
    );
    if (attachments.length > 0) {
      lines.push("", options.linksHeading, ...attachments.map((line) => `  ${line}`));
    }
  }

  if (issue.deliveries && issue.deliveries.length > 0) {
    lines.push("", "Sent to:");
    for (const delivery of issue.deliveries) {
      lines.push(
        `  ${delivery.provider}: ${[delivery.status, delivery.url, delivery.error].filter(Boolean).join(" ")}`,
      );
    }
  }
  return lines;
}
