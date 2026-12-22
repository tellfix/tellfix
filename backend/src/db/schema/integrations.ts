import { sql } from "drizzle-orm";
import { boolean, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import type {
  ConnectionAuth,
  ConnectionStatus,
  DeliveryStatus,
  DestinationConfig,
  IntegrationProvider,
} from "@tellfix/shared";

import type { SealedCredentials } from "../../store/credentials.ts";

import { issues } from "./issues.ts";
import { projects } from "./projects.ts";
import { teams } from "./teams.ts";

// Team-level: one row per GitHub App install or Azure DevOps organization per
// Team, shared by its projects. `credentials` is sealed (store/credentials.ts).
export const integrationConnections = pgTable(
  "integration_connections",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    teamId: text("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    provider: text("provider").$type<IntegrationProvider>().notNull(),
    externalId: text("external_id").notNull(),
    label: text("label").notNull(),
    auth: text("auth").$type<ConnectionAuth>().notNull().default("app"),
    status: text("status").$type<ConnectionStatus>().notNull().default("active"),
    credentials: text("credentials").$type<SealedCredentials>(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("integration_connections_team_provider_external_id_key").on(t.teamId, t.provider, t.externalId),
    index("integration_connections_provider_idx").on(t.provider),
  ],
);

// Project-level: where a project's reports go. One per provider per project,
// except webhooks: one per endpoint (connection), several per project.
export const projectDestinations = pgTable(
  "project_destinations",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    connectionId: text("connection_id").notNull(),
    provider: text("provider").$type<IntegrationProvider>().notNull(),
    config: jsonb("config").$type<DestinationConfig>().notNull(),
    enabled: boolean("enabled").notNull().default(true),
    // A webhook's run of reports that failed for good, the automatic pause it
    // led to (all three set together, cleared by Resume), and when the Team's
    // admins were last emailed about it (store/webhook-health.ts).
    failureStreak: integer("failure_streak").notNull().default(0),
    autoPausedAt: timestamp("auto_paused_at", { mode: "date", withTimezone: true }),
    autoPausedFailures: integer("auto_paused_failures"),
    autoPausedError: text("auto_paused_error"),
    failureAlertAt: timestamp("failure_alert_at", { mode: "date", withTimezone: true }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("project_destinations_project_provider_key")
      .on(t.projectId, t.provider)
      .where(sql`${t.provider} <> 'webhook'`),
    uniqueIndex("project_destinations_project_webhook_key")
      .on(t.projectId, t.connectionId)
      .where(sql`${t.provider} = 'webhook'`),
    // The generated name is 64 characters, one over Postgres's identifier limit.
    foreignKey({
      name: "project_destinations_connection_id_fk",
      columns: [t.connectionId],
      foreignColumns: [integrationConnections.id],
    }).onDelete("cascade"),
    index("project_destinations_connection_id_idx").on(t.connectionId),
  ],
);

// The unique index is the idempotency guard for dispatch. destination_id is
// set null on disconnect so the "GitHub #42" link survives.
export const deliveries = pgTable(
  "deliveries",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    issueId: text("issue_id")
      .notNull()
      .references(() => issues.id, { onDelete: "cascade" }),
    destinationId: text("destination_id").references(() => projectDestinations.id, {
      onDelete: "set null",
    }),
    provider: text("provider").$type<IntegrationProvider>().notNull(),
    status: text("status").$type<DeliveryStatus>().notNull(),
    externalId: text("external_id"),
    externalUrl: text("external_url"),
    error: text("error"),
    attempts: integer("attempts").notNull().default(0),
    // The retry schedule (store/delivery-rules.ts): when a failed delivery is
    // tried again (null: not scheduled), and how many scheduled tries it has
    // had since it was first sent or sent by hand.
    nextAttemptAt: timestamp("next_attempt_at", { mode: "date", withTimezone: true }),
    autoAttempts: integer("auto_attempts").notNull().default(0),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("deliveries_issue_destination_key").on(t.issueId, t.destinationId),
    // A Linear webhook finds the report an issue was filed for by the issue's id.
    index("deliveries_provider_external_id_idx").on(t.provider, t.externalId),
    // Inbound tracker webhooks look up sent deliveries by (provider, external_url).
    index("deliveries_provider_external_url_idx").on(t.provider, t.externalUrl),
    // Deleting a destination clears it from its deliveries (ON DELETE SET NULL).
    index("deliveries_destination_id_idx").on(t.destinationId),
    // The retry job's every-minute look for due deliveries (dueDeliveries).
    index("deliveries_status_next_attempt_idx").on(t.status, t.nextAttemptAt),
  ],
);
