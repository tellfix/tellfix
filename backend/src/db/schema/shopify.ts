import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

import type { SealedCredentials } from "../../store/credentials.ts";

import { projects } from "./projects.ts";

// Shopify stores that installed the Tellfix app (routes/shopify.ts). One row
// per shop, kept across an uninstall and a reinstall, and deleted when
// Shopify sends shop/redact 48 hours after an uninstall.
//
// `credentials` is the shop's Admin API grant, sealed (store/credentials.ts).
// `token_hash` is the SHA-256 of the API token the device login minted when
// a Tellfix Account connected the shop; no foreign key, so that revoking the
// token is enough to break the link without touching this row: the routes
// check the token on every use.
export const shopifyShops = pgTable(
  "shopify_shops",
  {
    shop: text("shop").primaryKey(),
    credentials: text("credentials").$type<SealedCredentials>(),
    scopes: text("scopes").notNull().default(""),
    tokenHash: text("token_hash"),
    projectId: text("project_id").references(() => projects.id, { onDelete: "set null" }),
    installedAt: timestamp("installed_at", { mode: "date", withTimezone: true }).notNull(),
    uninstalledAt: timestamp("uninstalled_at", { mode: "date", withTimezone: true }),
  },
  (t) => [index("shopify_shops_project_id_idx").on(t.projectId)],
);
