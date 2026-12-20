import type { BackendModule, Me } from "@tellfix/shared";
import { Hono } from "hono";

import type { Deps } from "../deps.ts";
import { billingConfigured } from "../lib/dodo.ts";
import type { AppEnv } from "../types.ts";

/** The optional parts of this deployment the dashboard shows: those the
 *  store has, and billing only when Dodo is set up to take a payment. With
 *  the paywall off but Dodo set up (e.g. testing checkout in Dodo's test
 *  mode) the billing page stays; with Dodo unset there is nothing to buy. */
function dashboardModules({ store, billing }: Deps): BackendModule[] {
  const modules: BackendModule[] = [];
  if (store.teams) modules.push("teams");
  if (store.triage) modules.push("triage");
  if (store.collaboration) modules.push("collaboration");
  if (store.features) modules.push("features");
  if (store.integrations) modules.push("integrations");
  if (billing && billingConfigured(billing.dodo)) modules.push("billing");
  if (store.tokens) modules.push("tokens");
  if (store.reviewLinks) modules.push("reviewLinks");
  if (store.shares) modules.push("shares");
  return modules;
}

// Mounted behind the /api gate, so reaching the handler implies a valid
// session or API token. Returns who that is, how they proved it, and what
// this deployment offers them.
export const me = new Hono<AppEnv>().get("/", (c) => {
  const auth = c.get("authUser");
  return c.json<Me & typeof auth>({ ...auth, modules: dashboardModules(c.get("deps")), via: c.get("authVia") });
});
