import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

// Request counters for rate limits that must hold across every instance of
// the app (lib/rate-limit.ts): one row per key, counting hits in a fixed
// window that ends at `reset_at`. Rows past their window are deleted now and
// then; nothing here outlives an hour.
export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").primaryKey(),
    count: integer("count").notNull(),
    resetAt: timestamp("reset_at", { mode: "date", withTimezone: true }).notNull(),
  },
  (t) => [index("rate_limits_reset_at_idx").on(t.resetAt)],
);
