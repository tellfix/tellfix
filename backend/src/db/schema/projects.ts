import { boolean, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { ProjectKey } from "@tellfix/shared";

import type { SealedCredentials } from "../../store/credentials.ts";

import { teams } from "./teams.ts";

export const projects = pgTable("projects", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  teamId: text("team_id")
    .notNull()
    .references(() => teams.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  key: text("key").$type<ProjectKey>().notNull().unique(),
  // CORS / ingest allowlist (empty = allow all in v0). Used in step 3.
  allowedOrigins: jsonb("allowed_origins")
    .$type<string[]>()
    .notNull()
    .default([]),
  // Bundle IDs and package names whose reports it takes (empty = any app).
  // A filter against mistakes: an app's ID is only a string in the report.
  allowedApps: jsonb("allowed_apps")
    .$type<string[]>()
    .notNull()
    .default([]),
  // The Sentry organization's slug, for links from a report to its Sentry
  // event, replay and trace. Null when unset.
  sentryOrg: text("sentry_org"),
  // The project's own OpenAI key, sealed (store/credentials.ts), used only to
  // embed reports for duplicate detection. Null without one.
  aiKey: text("ai_key").$type<SealedCredentials>(),
  // The widget shows only to visitors who came through a working review link
  // (review-links.ts), and reports without one are refused.
  reviewLinksOnly: boolean("review_links_only").notNull().default(false),
  createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
    .notNull()
    .defaultNow(),
});
