import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { ApiTokenKind, DeviceGrantStatus } from "@tellfix/shared";

import { users } from "./auth-schema.ts";

// API tokens: what the CLI, CI or an agent sends as `Authorization: Bearer`
// instead of the dashboard's session cookie. Only the SHA-256 of a token is
// kept, so a copy of this table opens nothing. Revoking deletes the row.
export const apiTokens = pgTable(
  "api_tokens",
  {
    id: text("id")
      .primaryKey()
      .$defaultFn(() => crypto.randomUUID()),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").$type<ApiTokenKind>().notNull(),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
      .notNull()
      .defaultNow(),
    lastUsedAt: timestamp("last_used_at", { mode: "date", withTimezone: true }),
    // Null never expires.
    expiresAt: timestamp("expires_at", { mode: "date", withTimezone: true }),
  },
  (t) => [index("api_tokens_user_id_idx").on(t.userId)],
);

// CLI logins in progress (RFC 8628): the CLI polls with the device code while
// its owner answers the user code in the dashboard. Redeeming one for its
// token deletes it; the rest are deleted once expired, when the next starts.
export const deviceGrants = pgTable("device_grants", {
  id: text("id")
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID()),
  deviceCodeHash: text("device_code_hash").notNull().unique(),
  userCode: text("user_code").notNull().unique(),
  clientName: text("client_name").notNull(),
  ip: text("ip"),
  status: text("status").$type<DeviceGrantStatus>().notNull().default("pending"),
  // Who approved.
  userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
  createdAt: timestamp("created_at", { mode: "date", withTimezone: true })
    .notNull()
    .defaultNow(),
  expiresAt: timestamp("expires_at", { mode: "date", withTimezone: true }).notNull(),
  lastPolledAt: timestamp("last_polled_at", { mode: "date", withTimezone: true }),
});
