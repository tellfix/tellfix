import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type {
  CapturedMetadata,
  CrashSummary,
  Importance,
  IssueCloseReason,
  IssueEvent,
  IssueKind,
  IssuePriority,
  IssueStatus,
  Region,
  StoredAttachment,
  TranscriptStatus,
} from "@tellfix/shared";

import { users } from "./auth-schema.ts";
import { features } from "./features.ts";
import { projects } from "./projects.ts";

// jsonb columns are typed straight from the @tellfix/shared contract - this is
// the first cross-package consumer of the shared types.
//
// DB ↔ shared `Issue` seam (handled at the API boundary in step 5, not here):
//   - `createdAt` is a JS Date → `.toISOString()` for the API response.
//   - flat `screenshotKey`/`audioKey`/`audioMime` compose into the shared
//     `Issue.screenshot` / `Issue.audio` objects (+ presigned `url` once R2 lands).
//   - `region` / `metadata` jsonb pass through 1:1.
export const issues = pgTable(
  "issues",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
    // Triage. New reports arrive as "new"; the migration that added these set
    // older issues to "open", so nobody opens an inbox of every report ever sent.
    status: text("status").$type<IssueStatus>().notNull().default("new"),
    priority: text("priority").$type<IssuePriority>().notNull().default("none"),
    closeReason: text("close_reason").$type<IssueCloseReason>(),
    statusChangedAt: timestamp("status_changed_at", { mode: "date", withTimezone: true }),
    // The issue this one was merged into, set only with close_reason
    // "duplicate". Deleting that issue leaves this one closed, pointing nowhere.
    duplicateOf: text("duplicate_of").references((): AnyPgColumn => issues.id, { onDelete: "set null" }),
    // Teammate assigned to triage or resolve this issue.
    assigneeId: text("assignee_id").references(() => users.id, { onDelete: "set null" }),
    // What the report says as a vector, when its project has an AI key of its
    // own: compared to find duplicates. Null otherwise.
    embedding: jsonb("embedding").$type<number[]>(),
    // A bug report or a feature request; rows from before feature requests are bugs.
    kind: text("kind").$type<IssueKind>().notNull().default("bug"),
    // How much a feature request matters to whoever asked; null on bugs.
    importance: text("importance").$type<Importance>(),
    // The Feature a feature request is attached to; null while it waits to be
    // sorted. Deleting the Feature sends its requests back to waiting.
    featureId: text("feature_id").references(() => features.id, { onDelete: "set null" }),
    text: text("text"),
    // A submission is a screenshot OR a screen recording - so screenshot_key,
    // crop_key and region are all nullable (a recording has a last-frame
    // screenshot, and a region only if marks were in view when it stopped).
    screenshotKey: text("screenshot_key"),
    // Auto-generated crop of the highlighted region (null if cropping failed).
    cropKey: text("crop_key"),
    // Screen recording (webm video with mic audio).
    videoKey: text("video_key"),
    videoMime: text("video_mime"),
    // Speech-to-text of the recording's mic audio; null when there's no video
    // or transcription was disabled at ingest time.
    videoTranscript: text("video_transcript"),
    videoTranscriptStatus: text("video_transcript_status").$type<TranscriptStatus>(),
    // Session replay: gzipped rrweb event log (prompt-free DOM recording).
    sessionKey: text("session_key"),
    // From a native app: its steps as sent (events.json), and after a crash
    // the whole crash (crash.json) with a short copy here for every reader.
    eventsKey: text("events_key"),
    crashKey: text("crash_key"),
    crash: jsonb("crash").$type<CrashSummary>(),
    audioKey: text("audio_key"),
    audioMime: text("audio_mime"),
    // Speech-to-text of the voice note. Status is null when the issue has no
    // audio or transcription was disabled at ingest time.
    audioTranscript: text("audio_transcript"),
    audioTranscriptStatus: text("audio_transcript_status").$type<TranscriptStatus>(),
    attachments: jsonb("attachments").$type<StoredAttachment[]>(),
    region: jsonb("region").$type<Region>(),
    metadata: jsonb("metadata").$type<CapturedMetadata>().notNull(),
    // An issue imported from another tool: which, and its id there. Null on
    // every report the widget sent.
    importSource: text("import_source"),
    importId: text("import_id"),
    // When automated reporter emails were sent for this issue.
    receiptEmailSentAt: timestamp("receipt_email_sent_at", { mode: "date", withTimezone: true }),
    resolutionEmailSentAt: timestamp("resolution_email_sent_at", { mode: "date", withTimezone: true }),
  },
  (t) => [
    index("issues_feature_id_idx").on(t.featureId),
    // the issues merged into one, and the cascade when it is deleted
    index("issues_duplicate_of_idx").on(t.duplicateOf),
    index("issues_assignee_id_idx").on(t.assigneeId),
    // A project's issues, newest first (the id settles a tie): the list
    // reads a page of them
    index("issues_project_created_idx").on(t.projectId, t.createdAt, t.id),
    // A project's issues in priority order (urgent=4 .. none=0, then newest,
    // then higher id): supports keyset pagination for sort=priority without sorting
    index("issues_project_priority_created_idx").on(
      t.projectId,
      sql`(case ${t.priority} when 'urgent' then 4 when 'high' then 3 when 'medium' then 2 when 'low' then 1 else 0 end)`,
      t.createdAt,
      t.id,
    ),
    // No index on created_at alone, though the daily retention job would use
    // it: Postgres then reads a quiet project's list by walking every newer
    // report of the other projects.
    // Importing the same export twice adds each issue once. Rows that were
    // not imported have nulls here, which never collide.
    uniqueIndex("issues_project_import_idx").on(t.projectId, t.importSource, t.importId),
  ],
);

// Append-only log of triage changes, written in the same transaction as the
// change itself. A deleted Account leaves its events with `actor_id` null.
export const issueEvents = pgTable(
  "issue_events",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    actorId: text("actor_id").references(() => users.id, { onDelete: "set null" }),
    kind: text("kind").$type<IssueEvent["kind"]>().notNull(),
    from: text("from"),
    to: text("to"),
    ruleName: text("rule_name"),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("issue_events_issue_idx").on(t.issueId, t.createdAt)],
);

// An upload's Idempotency-Key, so a client that retries after a timeout gets
// the report it already made instead of a second one. A key is reused after
// IDEMPOTENCY_WINDOW_MS (store/types.ts); it goes with its issue.
export const ingestKeys = pgTable(
  "ingest_keys",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.key] }), index("ingest_keys_issue_idx").on(t.issueId)],
);

// Revocable per-report guest share links. Only the SHA-256 hash of the token
// is stored; revoking keeps the row for auditing. Deleting the issue cascades.
export const issueShares = pgTable(
  "issue_shares",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    includeReporter: boolean("include_reporter").notNull().default(false),
    allowGuestComments: boolean("allow_guest_comments").notNull().default(false),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { mode: "date", withTimezone: true }),
    revokedAt: timestamp("revoked_at", { mode: "date", withTimezone: true }),
  },
  (t) => [
    index("issue_shares_issue_id_idx").on(t.issueId),
    // At most one active link per report.
    uniqueIndex("issue_shares_active_issue_idx").on(t.issueId).where(sql`${t.revokedAt} IS NULL`),
  ],
);
