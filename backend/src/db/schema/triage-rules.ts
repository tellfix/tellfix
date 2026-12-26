import type { TriageRuleActions, TriageRuleCondition, TriageRuleDelivery } from "@tellfix/shared";
import { boolean, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { projects } from "./projects.ts";

// Ordered per-project IF/THEN triage rules evaluated synchronously during
// report ingest. Deleting a project cascades its rules.
export const triageRules = pgTable(
  "triage_rules",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    position: integer("position").notNull().default(0),
    conditions: jsonb("conditions").$type<TriageRuleCondition[]>().notNull(),
    actions: jsonb("actions").$type<TriageRuleActions>().notNull(),
    delivery: jsonb("delivery").$type<TriageRuleDelivery>().notNull(),
    stopOnMatch: boolean("stop_on_match").notNull().default(false),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("triage_rules_project_position_idx").on(t.projectId, t.position, t.createdAt)],
);
