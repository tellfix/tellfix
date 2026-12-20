import { createMiddleware } from "hono/factory";

import { cachedTeamsWithAccess, getAccessCache, teamsOf } from "../lib/access.ts";
import { mayStartTrial, ownBilling, startTrial, userCoveredByTeam } from "../lib/billing.ts";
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
  // The Account's own access first: exempt, paid, or on a trial that counts.
  const own = await ownBilling(billing, uid, token?.email);
  if (own.hasAccess) return next();
  // Then a Team whose Owner has access, so invited members inherit it without
  // spending a trial of their own. Request-memoized, so the route behind this
  // reuses the Teams and answers.
  const covered = await userCoveredByTeam(deps, uid, {
    teamIdsOf: async (id) => (await teamsOf(c, id)).map((t) => t.id),
    teamsWithAccess: (ids) => cachedTeamsWithAccess(c, ids),
  });
  if (covered) return next();
  // Otherwise a brand-new Account starts its one-time 14-day trial, unless it
  // is only a member of other people's Teams (mayStartTrial).
  const email = token?.email;
  if (own.trialAvailable && email && mayStartTrial(await teamsOf(c, uid))) {
    const trial = await startTrial(billing, uid, email);
    if (trial.endsAt.getTime() > Date.now()) {
      // The Teams this Account owns were judged without the trial just now.
      getAccessCache(c).teamAccess.clear();
      return next();
    }
  }
  return c.json({ error: "Subscription required", code: "subscription_required" }, 402);
});
