import type { BillingState, PlanId, SubscriptionStatus } from "@tellfix/shared";

import { PLAN_OPTIONS } from "./plans";

const FALLBACK_PLAN_NAMES: Record<PlanId, string> = {
  pro: "Pro",
  business: "Business",
};

/** Plain-language display name for a plan ID, preferring the active catalogue. */
export function planDisplayName(planId: PlanId): string {
  return PLAN_OPTIONS.find((plan) => plan.id === planId)?.name ?? FALLBACK_PLAN_NAMES[planId];
}

const STATUS_MESSAGES: Record<SubscriptionStatus, string> = {
  active: "Your subscription is active.",
  pending:
    "Your payment is still being confirmed. If it does not clear shortly, restart your plan below.",
  on_hold:
    "Your last payment did not go through. Update your payment method to pick up where you left off - your projects and history are untouched.",
  cancelled:
    "Your subscription ended. Pick a plan to pick up where you left off - your projects and history are untouched.",
  expired:
    "Your billing period ended without renewing. Pick a plan to pick up where you left off - your projects and history are untouched.",
};

/** Plain-language sentence explaining a subscription status. */
export function subscriptionStatusMessage(status: SubscriptionStatus): string {
  return STATUS_MESSAGES[status];
}

const LAPSED_HEADINGS: Record<SubscriptionStatus, string> = {
  active: "Your subscription is active",
  pending: "Your payment is still confirming",
  on_hold: "Your payment didn't go through",
  cancelled: "Your subscription ended",
  expired: "Your subscription expired",
};

/** Plain-language heading for the paywall when a subscription has lapsed. */
export function lapsedHeading(status: SubscriptionStatus): string {
  return LAPSED_HEADINGS[status];
}

/** Heading and supporting sentence for accounts that already have access. */
export function accessSummary(state: Pick<BillingState, "exempt" | "subscription">): {
  heading: string;
  description: string;
} {
  if (state.exempt) {
    return {
      heading: "Complimentary access",
      description: "No subscription needed on this account.",
    };
  }
  if (state.subscription) {
    return {
      heading: `You're on ${planDisplayName(state.subscription.plan)}`,
      description: subscriptionStatusMessage(state.subscription.status),
    };
  }
  return {
    heading: "Your subscription is active",
    description: STATUS_MESSAGES.active,
  };
}

/** Plan pitch derived from the number of plans currently offered. */
export function planPitchCopy(planCount: number = PLAN_OPTIONS.length): string {
  if (planCount === 1) {
    return "Unlimited projects, seats and pageviews included.";
  }
  return "Unlimited projects, seats and pageviews on all plans. You only pay for the tickets you actually get.";
}
