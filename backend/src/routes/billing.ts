import { Hono } from "hono";
import { z } from "zod";
import { hasOverage, planFor, TIER_IDS } from "@tellfix/pricing";
import type { BillingPeriod, PlanId } from "@tellfix/shared";

import { billingStateFor, isExempt, requireBilling } from "../lib/billing.ts";
import {
  billingConfigured,
  changeSubscriptionPlan,
  createCheckoutSession,
  createCustomerPortalSession,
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

  .post("/change-plan", async (c) => {
    const token = c.get("authUser").token;
    const uid = token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);

    const parsed = checkoutSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid plan or period" }, 400);
    }
    const { plan, period } = parsed.data as { plan: PlanId; period: BillingPeriod };

    const billing = requireBilling(c);
    const row = await billing.store.subscriptionFor(uid);
    if (!row || !row.dodoSubscriptionId) {
      if (isExempt(billing, token?.email)) {
        return c.json({ error: "Comped accounts do not have a paid subscription to change" }, 409);
      }
      return c.json({ error: "No active subscription found" }, 404);
    }

    if (row.status !== "active") {
      return c.json({ error: "Only active subscriptions can change plans" }, 409);
    }

    if (row.plan === plan && row.period === period) {
      return c.json({ error: "Already on this plan and billing period" }, 409);
    }

    if (!billingConfigured(billing.dodo)) {
      return c.json({ error: "Billing is not configured" }, 503);
    }

    try {
      await changeSubscriptionPlan(billing.dodo, {
        subscriptionId: row.dodoSubscriptionId,
        productId: productIdFor(billing.dodo, plan, period),
      });
      return c.json({ ok: true, plan, period });
    } catch (err) {
      // Never surface the provider error verbatim: it can echo request details.
      console.error("[billing] change-plan failed:", err);
      return c.json({ error: "Could not change plan" }, 502);
    }
  });
