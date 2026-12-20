import { sql } from "drizzle-orm";
import { boolean, index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type { FeatureStatus } from "@tellfix/shared";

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

// Public portal upvotes: one vote per feature per voter identifier (hashed
// browser fingerprint or email) plus an optional normalized email for shipped
// notifications.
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
    uniqueIndex("feature_votes_feature_email_uidx")
      .on(t.featureId, t.voterEmail)
      .where(sql`${t.voterEmail} is not null`),
    index("feature_votes_project_id_idx").on(t.projectId),
  ],
);
