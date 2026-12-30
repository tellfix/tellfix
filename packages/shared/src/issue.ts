import type { CrashSummary } from "./app-events.ts";
import type { IssueAssignee, ProjectTag } from "./collaboration.ts";
import type { Importance, IssueKind } from "./feedback.ts";
import type { Delivery } from "./integrations.ts";
import type { CapturedMetadata, IssueSummaryMetadata } from "./metadata.ts";
import type { Region } from "./region.ts";
import type { IssueSentry } from "./sentry.ts";

/** A stored R2 object: its key, plus an optional short-lived presigned URL the
 *  dashboard uses to display it. */
export interface StoredFile {
  key: string;
  url?: string;
}

/** Metadata for a user-uploaded supporting file stored on an issue. */
export interface StoredAttachment {
  id: string;
  key: string;
  filename: string;
  mime: string;
  sizeBytes: number;
}

/** A user-uploaded file attachment returned on an `Issue` or `SharedIssue`,
 *  with its optional short-lived signed download URL. */
export interface IssueAttachment extends StoredAttachment {
  url?: string;
}

/** Lifecycle of the voice-note transcription. Absent when transcription is
 *  disabled or the issue has no audio. */
export type TranscriptStatus = "pending" | "done" | "failed";

/** Where an issue is in triage. Every report arrives as `new`; `closed` means
 *  it won't be acted on, with a `closeReason` saying why. */
export const ISSUE_STATUSES = ["new", "open", "in_progress", "resolved", "closed"] as const;
export type IssueStatus = (typeof ISSUE_STATUSES)[number];

/** GET /api/projects/:id/issues/counts: how many of a project's reports match
 *  the list's filters, in each status and in all. */
export interface IssueCounts {
  byStatus: Record<IssueStatus, number>;
  total: number;
}

/** Linear's and GitHub Projects' scale, so it maps across without translation. */
export const ISSUE_PRIORITIES = ["none", "low", "medium", "high", "urgent"] as const;
export type IssuePriority = (typeof ISSUE_PRIORITIES)[number];

export const ISSUE_CLOSE_REASONS = ["wont_fix", "duplicate", "not_reproducible", "spam"] as const;
export type IssueCloseReason = (typeof ISSUE_CLOSE_REASONS)[number];

/** The triage fields a Customer can change, all optional. A `closeReason`
 *  only goes with `status: "closed"`; leaving `closed` clears it. */
export interface IssueTriagePatch {
  status?: IssueStatus;
  priority?: IssuePriority;
  closeReason?: IssueCloseReason | null;
  /** Merge into this report of the same project: closes it as a `duplicate`
   *  pointing there. Null removes the pointer and leaves it closed. Leaving
   *  `closed`, or closing for another reason, removes it too. */
  duplicateOf?: string | null;
  /** When transitioning to `resolved`, whether to send the automated
   *  resolution email to the reporter if enabled on the project. Defaults to
   *  `true`. */
  notifyReporter?: boolean;
  /** Teammate assigned to this report; null unassigns. */
  assigneeId?: string | null;
  /** Replace the report's governed tags with this exact set of project tag ids. */
  tagIds?: string[];
  /** Attach these project tag ids (for single or bulk updates). */
  addTagIds?: string[];
  /** Detach these project tag ids (for single or bulk updates). */
  removeTagIds?: string[];
}

/** Delivery timestamps for automated transactional emails sent to the reporter. */
export interface IssueEmailStatus {
  /** ISO 8601 timestamp when the receipt email was sent. */
  receiptSentAt?: string;
  /** ISO 8601 timestamp when the resolution email was sent. */
  resolutionSentAt?: string;
}

/** Why two reports look like the same problem (`SimilarIssue.reasons`). */
export type SimilarityReason = "same_page" | "same_element" | "same_error" | "similar_text" | "similar_meaning";

/** An open report that looks like the same problem as the one asked about.
 *  `score` runs from 0 to 1. Found by comparing the page, element, console
 *  errors and words of each report, and when the project has an AI key of
 *  its own, what the words mean. Nothing is ever merged or closed by it. */
export interface SimilarIssue {
  issue: Issue;
  score: number;
  reasons: SimilarityReason[];
}

/** Summary of the report an issue was merged into (`Issue.duplicateTarget`). */
export interface DuplicateTarget {
  id: string;
  title: string;
  status: IssueStatus;
}

/** One change on an issue's activity log. `actor` is absent for changes the
 *  system made. `from`/`to` are the field's values; null is "none" (a close
 *  reason being set or cleared). */
export interface IssueEvent {
  id: string;
  issueId: string;
  /** `duplicate_of`'s `from`/`to` are report ids. `assignee`'s are user ids or
   *  display names; `tags`'s are comma-separated tag names or ids. */
  kind: "status" | "priority" | "close_reason" | "duplicate_of" | "assignee" | "tags";
  from: string | null;
  to: string | null;
  /** Display title of `to` on a `duplicate_of` event, when the target still exists. */
  targetTitle?: string;
  /** Name of the triage rule that triggered this automated change, when applicable. */
  ruleName?: string;
  actor?: { id: string; name?: string };
  createdAt: string;
}

/** Where an imported report came from. */
export interface IssueImport {
  /** The tool, lower case: `bugherd`, `markerio`. */
  source: string;
  /** The report's id in that tool. */
  originalId: string;
}

/** A feedback submission as stored by the backend and rendered by the dashboard.
 *  `createdAt` is an ISO 8601 string for serialization safety across the wire. */
export interface Issue {
  id: string;
  projectId: string;
  createdAt: string;
  status: IssueStatus;
  priority: IssuePriority;
  /** Only when `status` is `closed`, and only if one was given. */
  closeReason?: IssueCloseReason;
  /** The report this one was merged into: only when it is closed as a
   *  `duplicate`, and only if one was named. */
  duplicateOf?: string;
  /** Summary of `duplicateOf` (its title and status), when it still exists. */
  duplicateTarget?: DuplicateTarget;
  /** Teammate assigned to this report, when one is set. */
  assigneeId?: string;
  /** Resolved assignee profile for display. */
  assignee?: IssueAssignee;
  /** Normalized project tags attached to this report. */
  tags?: ProjectTag[];
  /** Number of unresolved root discussion threads on this report. */
  unresolvedThreadCount?: number;
  /** How many open reports look like the same problem (`SimilarIssue`), when
   *  any do. On the project's issue list, for its newest 200 open reports. */
  similarCount?: number;
  /** How many reports have been merged into this one, when any have.
   *  On the project's issue list. */
  mergedCount?: number;
  /** When `status` last changed; absent until it first does. */
  statusChangedAt?: string;
  /** A bug report or a feature request. */
  kind: IssueKind;
  /** How much a feature request matters to whoever asked; never on a bug. */
  importance?: Importance;
  /** The Feature a feature request is attached to. Absent means it is new
   *  and waiting to be sorted into one. Never on a bug. */
  featureId?: string;
  text?: string;
  /** Present for screenshot submissions (absent for screen recordings). */
  screenshot?: StoredFile;
  /** Auto-generated close-up: the highlighted `region` cropped out of the
   *  screenshot server-side. Absent on recordings, older issues, or if cropping failed. */
  crop?: StoredFile;
  /** Present for screen-recording submissions (a webm video with mic audio). */
  video?: StoredFile & {
    mime: string;
    /** Speech-to-text of the recording's mic audio; present once done. */
    transcript?: string;
    transcriptStatus?: TranscriptStatus;
  };
  /** Present for session-replay submissions: a gzipped rrweb event log,
   *  replayed in the dashboard. No permission prompt, records only the app. */
  session?: StoredFile;
  /** From a native app: the steps the user took before the report, as the
   *  SDK sent them (an `AppEventLog`, JSON). */
  events?: StoredFile;
  /** From a native app after a crash, ANR or hang: what the system recorded
   *  about it. The file is the whole `CrashContext`, stack and all. */
  crash?: CrashSummary & StoredFile;
  audio?: StoredFile & {
    mime: string;
    /** Speech-to-text of the voice note; present once transcription is done. */
    transcript?: string;
    transcriptStatus?: TranscriptStatus;
  };
  /** Supporting files uploaded with the report (optional, up to 5 files). */
  attachments?: IssueAttachment[];
  /** The highlighted area - only for screenshot submissions. */
  region?: Region;
  metadata: CapturedMetadata;
  /** The report's Sentry ids, links and event, when the page ran Sentry. */
  sentry?: IssueSentry;
  /** Present when the report was imported from another tool: which, and its
   *  id there (`POST /api/projects/:id/issues/import`). */
  imported?: IssueImport;
  /** Where this issue was sent (GitHub, ...). Only on the single-issue endpoint. */
  deliveries?: Delivery[];
  /** Delivery status of automated reporter emails (receipt, resolution). */
  emails?: IssueEmailStatus;
}

/** Lean projection of an issue returned by `GET /api/projects/:id/issues?view=summary`.
 *  Omits embeddings, media transcripts, region, and full console/network logs. */
export interface IssueSummary {
  id: string;
  projectId: string;
  createdAt: string;
  status: IssueStatus;
  priority: IssuePriority;
  closeReason?: IssueCloseReason;
  duplicateOf?: string;
  duplicateTarget?: DuplicateTarget;
  assigneeId?: string;
  assignee?: IssueAssignee;
  tags?: ProjectTag[];
  unresolvedThreadCount?: number;
  similarCount?: number;
  mergedCount?: number;
  statusChangedAt?: string;
  kind: IssueKind;
  importance?: Importance;
  featureId?: string;
  text?: string;
  /** Short single-line title from the audio or video transcript when `text` is absent. */
  transcriptTitle?: string;
  /** Presigned thumbnail when the report has a crop. */
  crop?: StoredFile;
  /** Presigned screenshot when the report has a screenshot (and no crop). */
  screenshot?: StoredFile;
  /** Present when the report has a screen recording; `url` is included when
   *  needed for preview (no crop or screenshot). Never includes `transcript`. */
  video?: { url?: string };
  /** Present when the report has a session replay (flag only). */
  session?: true;
  /** Present when the report has a crash summary. */
  crash?: CrashSummary;
  /** Present when the report has a voice note (flag only). */
  audio?: true;
  /** Number of captured console errors / error log lines. */
  consoleErrorCount: number;
  metadata: IssueSummaryMetadata;
  deliveries?: Delivery[];
}

/** An issue row held in dashboard lists: either a lean `IssueSummary` from the
 *  list endpoint or a full `Issue` returned by triage mutations. */
export type IssueListItem = IssueSummary | Issue;
