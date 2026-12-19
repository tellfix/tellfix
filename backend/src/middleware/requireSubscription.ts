import { createMiddleware } from "hono/factory";

import { accountHasAccess, userCoveredByTeam } from "../lib/billing.ts";
import type { AppEnv } from "../types.ts";

/**
 * The paywall. Runs after verifyAuth(), so a valid session is a given and the
 * only question is whether the Account has paid, has an active 14-day trial,
 * or belongs to a Team whose Owner does. Each Team's routes then check that
 * Team (lib/access.ts), so getting past here on one Team's plan opens no other
 * Team.
 *
 * Returns 402 Payment Required rather than 403: the dashboard distinguishes
 * "you cannot do this" from "you have not subscribed yet" and only the latter
 * should redirect to the plan picker.
 *
 * Mounted only on a deployment with billing. Deliberately NOT applied to:
 *   - /api/billing/*  an unsubscribed Account must be able to reach checkout
 *   - /api/me         the dashboard needs an identity to render the shell
 *   - /ingest         a lapsed Account's users should never have feedback
 *                     silently dropped; we keep accepting and lock the
 *                     dashboard instead.
 */
export const requireSubscription = createMiddleware<AppEnv>(async (c, next) => {
  const token = c.get("authUser").token;
  const uid = token?.sub;
  if (!uid) return c.json({ error: "Unauthorized" }, 401);

  const deps = c.get("deps");
  const { billing } = deps;
  if (!billing) return next();
  // Check existing personal access first (paid, active trial, or exempt).
  if (await accountHasAccess(billing, uid, token?.email)) return next();

  // Next, check if the user belongs to a Team whose Owner has access so
  // invited members inherit the Team's access without burning a personal trial.
  if (await userCoveredByTeam(deps, uid)) return next();

  // Otherwise, grant a brand-new eligible Account its one-time 14-day trial.
  if (await accountHasAccess(billing, uid, token?.email, { ensureTrial: true })) return next();
  return c.json({ error: "Subscription required", code: "subscription_required" }, 402);
});
