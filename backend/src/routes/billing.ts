import { Hono, type Context } from "hono";
import { z } from "zod";
import { hasOverage, planFor, TIER_IDS } from "@tellfix/pricing";
import type { BillingPeriod, PlanId } from "@tellfix/shared";

import { billingStateFor, isExempt, requireBilling } from "../lib/billing.ts";
import {
  billingConfigured,
  changeSubscriptionPlan,
  createCheckoutSession,
  createCustomerPortalSession,
  DodoRefusedError,
  getSubscription,
  previewPlanChange,
  productIdFor,
} from "../lib/dodo.ts";
import type { AppEnv } from "../types.ts";

// Only the tiers on sale: Founding (pro) is kept by those who have it, never
// sold again.
const checkoutSchema = z.object({
  plan: z.enum(TIER_IDS),
  period: z.enum(["monthly", "annual"]),
});

/** The most a spend cap may be: $10,000 a month. */
export const MAX_SPEND_CAP_CENTS = 1_000_000;

const spendCapSchema = z.object({
  spendCapCents: z.number().int().min(0).max(MAX_SPEND_CAP_CENTS).nullable(),
});

/** How long after asking for a plan change the next one is refused. Dodo has no
 *  idempotency key, and our row only changes with its webhook, so without this
 *  a second tab or a retry would ask, and could charge, twice. */
const PLAN_CHANGE_WINDOW_MS = 60_000;

/** The change a request asks for, once it is one that can be made: checked
 *  against our row, then against Dodo, whose word is newer. */
async function requestedChange(c: Context<AppEnv>) {
  const token = c.get("authUser").token;
  const uid = token?.sub;
  if (!uid) return { refused: c.json({ error: "Unauthorized" }, 401) };

  const parsed = checkoutSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return { refused: c.json({ error: "Invalid plan or period" }, 400) };
  const { plan, period } = parsed.data;

  const billing = requireBilling(c);
  const row = await billing.store.subscriptionFor(uid);
  if (!row?.dodoSubscriptionId) {
    return {
      refused: isExempt(billing, token?.email)
        ? c.json({ error: "Comped accounts do not have a paid subscription to change" }, 409)
        : c.json({ error: "No active subscription found" }, 404),
    };
  }
  const inactive = () => ({ refused: c.json({ error: "Only active subscriptions can change plans" }, 409) });
  const unchanged = () => ({ refused: c.json({ error: "Already on this plan and billing period" }, 409) });
  if (row.status !== "active") return inactive();
  if (row.plan === plan && row.period === period) return unchanged();
  if (!billingConfigured(billing.dodo)) return { refused: c.json({ error: "Billing is not configured" }, 503) };

  const { dodo } = billing;
  const change = { subscriptionId: row.dodoSubscriptionId, productId: productIdFor(dodo, plan, period) };
  try {
    const live = await getSubscription(dodo, change.subscriptionId);
    if (live.status !== "active") return inactive();
    if (live.productId === change.productId) return unchanged();
    if (live.cancelling) {
      return {
        refused: c.json(
          { error: "Your subscription is set to cancel. Keep it in the billing portal first, then change plan." },
          409,
        ),
      };
    }
    if (live.changeScheduled) {
      return { refused: c.json({ error: "A plan change is already scheduled for your next billing date" }, 409) };
    }
  } catch (err) {
    console.error("[billing] reading the subscription failed:", err);
    return { refused: c.json({ error: "Could not check your subscription. Nothing was changed." }, 502) };
  }
  return { dodo, change, plan, period };
}

// Mounted behind verifyAuth() on a deployment with billing, but NOT behind the
// subscription gate - an Account with no subscription has to be able to reach
// checkout, or the paywall would have no exit.
export const billing = new Hono<AppEnv>()
  .get("/subscription", async (c) => {
    const token = c.get("authUser").token;
    const uid = token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    return c.json(await billingStateFor(requireBilling(c), uid, token?.email, c.get("deps"), { ensureTrial: true }));
  })

  // The Owner's monthly cap on overage spend. Past it reports are still
  // stored, only no longer sent to Dodo's meter (lib/billing.ts).
  .put("/spend-cap", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    const parsed = spendCapSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "spendCapCents must be a whole number of cents from 0 to 1000000, or null" }, 400);
    }
    const billing = requireBilling(c);
    const row = await billing.store.subscriptionFor(uid);
    if (!row) {
      return c.json({ error: "No subscription. A spend cap requires a paid plan." }, 404);
    }
    if (!hasOverage(planFor(row.plan))) {
      return c.json({ error: "Your plan has no overage, so there is nothing to cap." }, 409);
    }
    await billing.store.setSpendCap(uid, parsed.data.spendCapCents);
    return c.json({ spendCapCents: parsed.data.spendCapCents });
  })

  .post("/portal", async (c) => {
    const token = c.get("authUser").token;
    const uid = token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);

    const billing = requireBilling(c);
    const row = await billing.store.subscriptionFor(uid);
    if (!row || !row.dodoCustomerId) {
      if (isExempt(billing, token?.email)) {
        return c.json({ error: "Comped accounts do not have a billing portal" }, 409);
      }
      return c.json({ error: "No billing account found" }, 404);
    }

    if (!billingConfigured(billing.dodo)) {
      return c.json({ error: "Billing is not configured" }, 503);
    }

    try {
      const session = await createCustomerPortalSession(billing.dodo, {
        customerId: row.dodoCustomerId,
      });
      return c.json({ portalUrl: session.portalUrl });
    } catch (err) {
      console.error("[billing] portal failed:", err);
      return c.json({ error: "Could not open billing portal" }, 502);
    }
  })

  .post("/checkout", async (c) => {
    const token = c.get("authUser").token;
    const uid = token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);

    const email = typeof token?.email === "string" ? token.email : null;
    if (!email) {
      // Dodo needs an address to bill and to send the receipt to. Every
      // provider we support returns one, so this is a broken-token case.
      return c.json({ error: "Account has no email address" }, 400);
    }

    // Validate and check state before reaching for config, so a malformed or
    // duplicate request gets a meaningful answer rather than a blanket 503.
    const parsed = checkoutSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid plan or period" }, 400);
    }
    const { plan, period } = parsed.data as { plan: PlanId; period: BillingPeriod };

    // Already paying: sending them through checkout again would create a
    // second subscription and bill them twice.
    const billing = requireBilling(c);
    const state = await billingStateFor(billing, uid, email);
    if (state.subscription?.hasAccess) {
      return c.json({ error: "Already subscribed" }, 409);
    }

    if (!billingConfigured(billing.dodo)) {
      return c.json({ error: "Billing is not configured" }, 503);
    }

    try {
      const { dashboardOrigin } = c.get("deps").options;
      const session = await createCheckoutSession(billing.dodo, {
        productId: productIdFor(billing.dodo, plan, period),
        userId: uid,
        email,
        name: typeof token?.name === "string" ? token.name : null,
        // Dodo appends ?subscription_id&status to the return url.
        returnUrl: `${dashboardOrigin}/billing/return`,
        cancelUrl: `${dashboardOrigin}/billing`,
      });
      return c.json({ checkoutUrl: session.checkoutUrl });
    } catch (err) {
      // Never surface the provider error verbatim: it can echo request details.
      console.error("[billing] checkout failed:", err);
      return c.json({ error: "Could not start checkout" }, 502);
    }
  })

  /** What a plan change would charge now, for the page to show first. */
  .post("/change-plan/preview", async (c) => {
    const asked = await requestedChange(c);
    if (asked.refused) return asked.refused;
    try {
      return c.json({ charge: await previewPlanChange(asked.dodo, asked.change) });
    } catch (err) {
      console.error("[billing] change-plan preview failed:", err);
      return c.json({ error: "Could not work out what this change costs" }, 502);
    }
  })

  /** Asks for the change. The plan itself changes when Dodo's webhook says the
   *  charge went through, so this answers 202. */
  .post("/change-plan", async (c) => {
    const asked = await requestedChange(c);
    if (asked.refused) return asked.refused;

    const { count } = await c
      .get("deps")
      .hitCounter.hit(`plan-change:${asked.change.subscriptionId}`, PLAN_CHANGE_WINDOW_MS, new Date());
    if (count > 1) {
      return c.json({ error: "A plan change was just requested. Wait a minute, then check your plan." }, 409);
    }

    try {
      await changeSubscriptionPlan(asked.dodo, asked.change);
      return c.json({ plan: asked.plan, period: asked.period }, 202);
    } catch (err) {
      // Never surface the provider error verbatim: it can echo request details.
      console.error("[billing] change-plan failed:", err);
      if (!(err instanceof DodoRefusedError)) {
        return c.json(
          { error: "We couldn't confirm the change. It may still go through, so check your plan before trying again." },
          502,
        );
      }
      return err.status === 409
        ? c.json({ error: "An earlier plan change is still being paid for. Try again once it has finished." }, 409)
        : c.json({ error: "Could not change plan. You are still on your current one." }, 502);
    }
  });
