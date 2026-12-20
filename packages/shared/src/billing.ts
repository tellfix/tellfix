/** A paid plan. Account-level: a plan covers every project the Account owns.
 *  `starter`, `team` and `agency` are on sale; `pro` is the Founding plan that
 *  subscribers from before the tiers keep, and `business` a legacy id. The
 *  catalogue (prices, allowances, caps) is @tellfix/pricing. */
export type PlanId = "starter" | "team" | "agency" | "pro" | "business";

/** How often the plan renews. Annual is one payment for twelve months. */
export type BillingPeriod = "monthly" | "annual";

/**
 * Subscription lifecycle, mirroring the states Dodo reports on its webhooks.
 * Only `active` grants access - see `hasAccess` on the Subscription contract.
 *
 * - `active`     paid and current
 * - `on_hold`    payment failed, Dodo is retrying; access is suspended
 * - `cancelled`  ended, by the customer or after retries were exhausted
 * - `expired`    ran past its term without renewing
 * - `pending`    checkout completed, waiting on the first payment to confirm
 */
export type SubscriptionStatus = "pending" | "active" | "on_hold" | "cancelled" | "expired";

/** An Account's subscription as the dashboard sees it. */
export interface Subscription {
  plan: PlanId;
  period: BillingPeriod;
  status: SubscriptionStatus;
  /** Tickets included per billing cycle. */
  ticketsPerPeriod: number;
  /** Non-imported tickets created across subscriber-owned team projects in the current cycle. */
  ticketsUsed: number;
  /** Projects across the Teams the Account owns. */
  projectsUsed: number;
  /** The plan's project cap; null is unlimited. Past it is a nudge to
   *  upgrade, never a block. */
  projectLimit: number | null;
  /** Charged per ticket past the allowance, in cents; null on a plan without
   *  overage (Founding, legacy Business), which shows no price or spend cap. */
  overageCentsPerTicket: number | null;
  /** The Owner's monthly cap on overage spend, in cents; null when none is
   *  set. Past it reports are still stored, just no longer billed. */
  spendCapCents: number | null;
  /** Start of the current billing period, ISO 8601. */
  currentPeriodStart: string;
  /** End of the paid period, ISO 8601. Null until Dodo reports one. */
  currentPeriodEnd: string | null;
  /** True when the Account may use the product. Computed server-side so the
   *  dashboard never has to re-derive the rule from `status`. */
  hasAccess: boolean;
}

export type TrialStatus = "active" | "expired";

/** An Account's one-time 14-day cardless free trial, as the dashboard sees it. */
export interface Trial {
  status: TrialStatus;
  /** When the trial started, ISO 8601. */
  startedAt: string;
  /** When the trial ends (or ended), ISO 8601. */
  endsAt: string;
  /** Total trial length in days (14), so the dashboard can render progress. */
  totalDays: number;
  /** Whole days remaining (0 when expired, 1..14 while active). */
  daysRemaining: number;
}

/**
 * What `GET /api/billing/subscription` returns.
 *
 * `subscription` is null for an Account that has never paid. `trial` is present
 * for non-exempt accounts that have started a cardless trial and do not hold a
 * paid subscription. `exempt` marks an Account allowed through without one (our
 * own accounts, via BILLING_EXEMPT_EMAILS) - the dashboard shows no upgrade nag
 * for those. `coveredByTeam` marks a member without an active personal plan who
 * has access through a Team whose Owner pays or holds an active trial.
 */
export interface BillingState {
  subscription: Subscription | null;
  trial: Trial | null;
  exempt: boolean;
  coveredByTeam: boolean;
  hasAccess: boolean;
}
