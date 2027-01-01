import type { CommentSyncErrorCode, CommentSyncStatus, CommentVisibility, IntegrationProvider } from "@tellfix/shared";
import {
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

import { users } from "./auth-schema.ts";
import { projectDestinations } from "./integrations.ts";
import { issues } from "./issues.ts";
import { projects } from "./projects.ts";

// Normalized project-level tags governed by team admins. Renaming a tag updates
// its display name everywhere immediately; deleting it removes its issue_tags
// rows by foreign-key cascade.
export const projectTags = pgTable(
  "project_tags",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    description: text("description"),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("project_tags_project_slug_idx").on(t.projectId, t.slug),
    index("project_tags_project_idx").on(t.projectId),
  ],
);

// Many-to-many join between issues and normalized project tags.
export const issueTags = pgTable(
  "issue_tags",
  {
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => projectTags.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.issueId, t.tagId] }), index("issue_tags_tag_idx").on(t.tagId)],
);

// Internal threaded discussion comments on an issue. Nesting is limited to one
// level: replies carry `parentCommentId` pointing to a root comment.
export const issueComments = pgTable(
  "issue_comments",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    authorId: text("author_id").references(() => users.id, { onDelete: "set null" }),
    guestName: text("guest_name"),
    guestEmail: text("guest_email"),
    parentCommentId: text("parent_comment_id").references((): AnyPgColumn => issueComments.id, { onDelete: "cascade" }),
    visibility: text("visibility").$type<CommentVisibility>().notNull().default("internal"),
    body: text("body").notNull(),
    resolvedAt: timestamp("resolved_at", { mode: "date", withTimezone: true }),
    resolvedBy: text("resolved_by").references(() => users.id, { onDelete: "set null" }),
    externalProvider: text("external_provider").$type<IntegrationProvider>(),
    externalDestinationId: text("external_destination_id").references(() => projectDestinations.id, {
      onDelete: "set null",
    }),
    externalCommentId: text("external_comment_id"),
    externalAuthorName: text("external_author_name"),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("issue_comments_issue_created_idx").on(t.issueId, t.createdAt),
    index("issue_comments_parent_idx").on(t.parentCommentId),
  ],
);

// Deduplication and mapping between Tellfix comments and external tracker comments.
// `commentId` is nullable with `onDelete: "set null"` so deleting a synced comment
// leaves a tombstone that prevents webhook redeliveries from recreating it.
// Scoped by `(provider, destinationId, externalCommentId)` so providers with
// site-local comment IDs (such as Jira) never collide across Teams or sites.
export const issueCommentLinks = pgTable(
  "issue_comment_links",
  {
    commentId: text("comment_id").references(() => issueComments.id, { onDelete: "set null" }),
    provider: text("provider").$type<IntegrationProvider>().notNull(),
    destinationId: text("destination_id")
      .notNull()
      .references(() => projectDestinations.id, { onDelete: "cascade" }),
    externalCommentId: text("external_comment_id").notNull(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("issue_comment_links_provider_dest_external_id_idx").on(
      t.provider,
      t.destinationId,
      t.externalCommentId,
    ),
    index("issue_comment_links_comment_idx").on(t.commentId),
    index("issue_comment_links_destination_idx").on(t.destinationId),
  ],
);

// Per-destination outbound sync status for public Tellfix comments, enabling
// inline failure notices and idempotent manual retry. Separate from
// `issue_comment_links` so deduplication tombstones stay intact on delete.
export const issueCommentSyncs = pgTable(
  "issue_comment_syncs",
  {
    commentId: text("comment_id")
      .notNull()
      .references(() => issueComments.id, { onDelete: "cascade" }),
    destinationId: text("destination_id")
      .notNull()
      .references(() => projectDestinations.id, { onDelete: "cascade" }),
    provider: text("provider").$type<IntegrationProvider>().notNull(),
    status: text("status").$type<CommentSyncStatus>().notNull(),
    error: text("error"),
    errorCode: text("error_code").$type<CommentSyncErrorCode>(),
    attempts: integer("attempts").notNull().default(1),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.commentId, t.destinationId] }),
    index("issue_comment_syncs_destination_idx").on(t.destinationId),
  ],
);

// Teammates @mentioned in an issue comment, for lookup and email alerts.
export const commentMentions = pgTable(
  "comment_mentions",
  {
    commentId: text("comment_id")
      .notNull()
      .references(() => issueComments.id, { onDelete: "cascade" }),
    mentionedUserId: text("mentioned_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.commentId, t.mentionedUserId] }),
    index("comment_mentions_user_idx").on(t.mentionedUserId),
  ],
);
