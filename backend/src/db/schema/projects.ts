import { boolean, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import type { ProjectKey, ReporterNotify } from "@tellfix/shared";

import { REPORTER_NOTIFY_OFF } from "../../notify/settings.ts";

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
  // Telling reporters their bug was fixed (notify/): off until turned on.
  reporterNotify: jsonb("reporter_notify")
    .$type<ReporterNotify>()
    .notNull()
    .default(REPORTER_NOTIFY_OFF),
  createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
    .notNull()
    .defaultNow(),
});

// Reporters who asked for no more "your bug was fixed" emails from a project,
// by lower-cased address. Kept per project: each is a different sender to them.
export const reporterOptOuts = pgTable(
  "reporter_opt_outs",
  {
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.email] })],
);
