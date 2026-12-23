import { boolean, index, pgTable, text, timestamp, uniqueIndex, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { FeatureStatus } from "@tellfix/shared";

import { users } from "./auth-schema.ts";
import { projects } from "./projects.ts";

// One thing a project's users want built, as the customer tracks it. Its
// requests are the feature-request issues pointing at it (issues.feature_id).
export const features = pgTable(
  "features",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    status: text("status").$type<FeatureStatus>().notNull().default("under_review"),
    isPublic: boolean("is_public").notNull().default(false),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("features_project_id_idx").on(t.projectId)],
);

// Public portal upvotes: one per feature per voter (the hash of a random id the
// browser keeps), with the email they left for news of it shipping, if any. An
// email may be on several votes: it decides who is mailed, never who counts,
// so nothing the portal answers tells whether an address has voted.
export const featureVotes = pgTable(
  "feature_votes",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    featureId: text("feature_id")
      .notNull()
      .references(() => features.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    voterHash: text("voter_hash").notNull(),
    voterEmail: text("voter_email"),
    shippedEmailSentAt: timestamp("shipped_email_sent_at", { mode: "date", withTimezone: true }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("feature_votes_feature_voter_uidx").on(t.featureId, t.voterHash),
    index("feature_votes_project_id_idx").on(t.projectId),
  ],
);

// Public roadmap comments on features, supporting 1-level threaded replies from
// both guests (`authorId === null`, `guestName !== null`) and team members
// (`authorId !== null`, `guestName === null`).
export const featureComments = pgTable(
  "feature_comments",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    featureId: text("feature_id")
      .notNull()
      .references(() => features.id, { onDelete: "cascade" }),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    authorId: text("author_id").references(() => users.id, { onDelete: "set null" }),
    guestName: text("guest_name"),
    guestEmail: text("guest_email"),
    parentCommentId: text("parent_comment_id").references((): AnyPgColumn => featureComments.id, {
      onDelete: "cascade",
    }),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("feature_comments_feature_created_idx").on(t.featureId, t.createdAt),
    index("feature_comments_parent_idx").on(t.parentCommentId),
    index("feature_comments_project_id_idx").on(t.projectId),
  ],
);
