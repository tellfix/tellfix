import type { CrashSummary } from "./app-events.ts";
import type { Importance, IssueKind } from "./feedback.ts";
import type { Delivery } from "./integrations.ts";
import type { CapturedMetadata } from "./metadata.ts";
import type { Region } from "./region.ts";
import type { IssueSentry } from "./sentry.ts";

/** A stored R2 object: its key, plus an optional short-lived presigned URL the
 *  dashboard uses to display it. */
export interface StoredFile {
  key: string;
  url?: string;
}

/** Lifecycle of the voice-note transcription. Absent when transcription is
 *  disabled or the issue has no audio. */
export type TranscriptStatus = "pending" | "done" | "failed";

/** Where an issue is in triage. Every report arrives as `new`; `closed` means
 *  it won't be acted on, with a `closeReason` saying why. */
export type IssueStatus = "new" | "open" | "in_progress" | "resolved" | "closed";

/** Linear's and GitHub Projects' scale, so it maps across without translation. */
export type IssuePriority = "none" | "low" | "medium" | "high" | "urgent";

export type IssueCloseReason = "wont_fix" | "duplicate" | "not_reproducible" | "spam";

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

/** One change on an issue's activity log. `actor` is absent for changes the
 *  system made. `from`/`to` are the field's values; null is "none" (a close
 *  reason being set or cleared). */
export interface IssueEvent {
  id: string;
  issueId: string;
  /** `duplicate_of`'s `from`/`to` are report ids. */
  kind: "status" | "priority" | "close_reason" | "duplicate_of";
  from: string | null;
  to: string | null;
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
  /** How many open reports look like the same problem (`SimilarIssue`), when
   *  any do. On the project's issue list, for its newest 200 open reports. */
  similarCount?: number;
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
