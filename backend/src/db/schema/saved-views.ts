import type { SavedViewFilters, SavedViewVisibility } from "@tellfix/shared";
import { boolean, index, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { users } from "./auth-schema.ts";
import { projects } from "./projects.ts";
import { teams } from "./teams.ts";

// Named report filter views scoped to a single project (projectId set) or All
// projects (projectId null). Personal views are visible only to their creator;
// Team views are visible to every member of the owning team.
export const savedViews = pgTable(
  "saved_views",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    projectId: text("project_id").references(() => projects.id, { onDelete: "cascade" }),
    teamId: text("team_id").references(() => teams.id, { onDelete: "cascade" }),
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    visibility: text("visibility").$type<SavedViewVisibility>().notNull().default("personal"),
    pinned: boolean("pinned").notNull().default(false),
    filters: jsonb("filters").$type<SavedViewFilters>().notNull(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { mode: "date", withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("saved_views_project_idx").on(t.projectId),
    index("saved_views_team_idx").on(t.teamId),
    index("saved_views_created_by_idx").on(t.createdBy),
  ],
);
