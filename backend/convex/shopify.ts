import { v } from "convex/values";

import type { DatabaseReader } from "./_generated/server";
import { serverMutation, serverQuery, strip } from "./lib/server.ts";
import { nullable } from "./validators.ts";

// Store.shopify. See src/store/types.ts for the contract.

const customer = v.object({ id: v.string(), email: nullable(v.string()) });

async function find(db: DatabaseReader, shop: string) {
  return db
    .query("shopifyShops")
    .withIndex("by_shop", (q) => q.eq("shop", shop))
    .unique();
}

/** The project's issues whose identity names the customer: by id, or by
 *  email in any case. */
async function customerIssues(db: DatabaseReader, projectId: string, who: { id: string; email: string | null }) {
  const email = who.email?.toLowerCase() ?? null;
  const rows = await db
    .query("issues")
    .withIndex("by_project", (q) => q.eq("projectId", projectId))
    .collect();
  return rows.filter(({ metadata: { identity } }) => {
    if (!identity) return false;
    return identity.id === who.id || (email !== null && identity.email?.toLowerCase() === email);
  });
}

export const get = serverQuery({
  args: { shop: v.string() },
  handler: async (ctx, { shop }) => {
    const row = await find(ctx.db, shop);
    return row && strip(row);
  },
});

export const install = serverMutation({
  args: { shop: v.string(), credentials: v.string(), scopes: v.string(), installedAt: v.number() },
  handler: async (ctx, { shop, credentials, scopes, installedAt }) => {
    const row = await find(ctx.db, shop);
    if (row) {
      await ctx.db.patch("shopifyShops", row._id, { credentials, scopes, installedAt, uninstalledAt: null });
    } else {
      await ctx.db.insert("shopifyShops", {
        shop,
        credentials,
        scopes,
        installedAt,
        tokenHash: null,
        projectId: null,
        uninstalledAt: null,
      });
    }
    const saved = await find(ctx.db, shop);
    if (!saved) throw new Error("shop upsert left no row");
    return strip(saved);
  },
});

export const update = serverMutation({
  args: {
    shop: v.string(),
    credentials: v.optional(nullable(v.string())),
    tokenHash: v.optional(nullable(v.string())),
    projectId: v.optional(nullable(v.string())),
    uninstalledAt: v.optional(nullable(v.number())),
  },
  handler: async (ctx, { shop, ...patch }) => {
    const row = await find(ctx.db, shop);
    if (!row) return null;
    await ctx.db.patch("shopifyShops", row._id, patch);
    const updated = await ctx.db.get("shopifyShops", row._id);
    return updated && strip(updated);
  },
});

export const remove = serverMutation({
  args: { shop: v.string() },
  handler: async (ctx, { shop }) => {
    const row = await find(ctx.db, shop);
    if (row) await ctx.db.delete("shopifyShops", row._id);
  },
});

/** The customer's issues. customers/redact deletes their files, then these
 *  through issues.removeMany, as retention does. */
export const listCustomer = serverQuery({
  args: { projectId: v.string(), customer },
  handler: async (ctx, { projectId, customer: who }) => (await customerIssues(ctx.db, projectId, who)).map(strip),
});

export const countCustomer = serverQuery({
  args: { projectId: v.string(), customer },
  handler: async (ctx, { projectId, customer: who }) => (await customerIssues(ctx.db, projectId, who)).length,
});
