import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import { users } from "./auth-schema.ts";
import { projects } from "./projects.ts";

// Review links: secrets a project's team hands to people without an account,
// which name them on every report they send. Only the SHA-256 of a link's
// token is kept, so a copy of this table opens nothing. Revoking stamps
// `revoked_at` and keeps the row, so reports keep saying whose they were.
export const reviewLinks = pgTable(
  "review_links",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    email: text("email"),
    tokenHash: text("token_hash").notNull().unique(),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .defaultNow(),
    // Null never expires.
    expiresAt: timestamp("expires_at", { mode: "date", withTimezone: true }),
    revokedAt: timestamp("revoked_at", { mode: "date", withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { mode: "date", withTimezone: true }),
  },
  (t) => [index("review_links_project_id_idx").on(t.projectId)],
);
