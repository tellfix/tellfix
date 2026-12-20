import type { BillingState, PlanId, Subscription, SubscriptionStatus } from "@tellfix/shared";

import { planOption } from "./plans";

/** Plain-language display name for a plan ID: `pro` reads "Founding", the
 *  plan every subscriber from before the tiers keeps. */
export function planDisplayName(planId: PlanId): string {
  return planOption(planId)?.name ?? planId;
}

/** Whether the plan is the grandfathered Founding plan. */
export function isFounding(planId: PlanId): boolean {
  return planId === "pro";
}

const STATUS_MESSAGES: Record<SubscriptionStatus, string> = {
  active: "Your subscription is active.",
  pending: "Your payment is still being confirmed. If it does not clear shortly, restart your plan below.",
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

/** The pitch above the plan picker. */
export function planPitchCopy(): string {
  return "Unlimited seats, every integration, MCP and CLI on every plan. Plans differ in projects, reports and history.";
}

/**
 * The nudge shown when an Account has more projects than its plan includes:
 * never a block, only a suggestion. Null when within the cap.
 */
export function projectNudge(
  sub: Pick<Subscription, "plan" | "projectsUsed" | "projectLimit">,
  nextTier: { name: string; projectLimit: number | null } | null,
): string | null {
  if (sub.projectLimit === null || sub.projectsUsed <= sub.projectLimit) return null;
  const have = `You have ${sub.projectsUsed} projects; ${planDisplayName(sub.plan)} includes ${sub.projectLimit}.`;
  const keep = "Everything keeps working and no report is ever blocked.";
  if (!nextTier) return `${have} ${keep} Contact us for more.`;
  const up = nextTier.projectLimit === null ? "unlimited projects" : `up to ${nextTier.projectLimit}`;
  return `${have} ${keep} Move to ${nextTier.name} for ${up}.`;
}
