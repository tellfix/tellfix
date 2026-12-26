import type { BillingState, PlanId, Subscription, SubscriptionStatus } from "@tellfix/shared";

import type { PlanCharge } from "./api";
import { formatUsd, planOption, type PlanOption } from "./plans";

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

/** What an Account gives up, or starts paying for, by moving to `to`. Said
 *  before it confirms; empty for a plain upgrade. */
export function planChangeEffects(sub: Pick<Subscription, "plan" | "projectsUsed">, to: PlanOption): string[] {
  const from = planOption(sub.plan);
  if (!from) return [];
  const effects: string[] = [];
  if (!from.onSale) effects.push(`${from.name} is no longer sold, so you can't move back to it.`);
  if (to.projectLimit !== null && (from.projectLimit === null || from.projectLimit > to.projectLimit)) {
    effects.push(
      `Projects go from ${from.projectLimit ?? "unlimited"} to ${to.projectLimit}. You have ${sub.projectsUsed}.`,
    );
  }
  if (to.historyMonths !== null && (from.historyMonths === null || from.historyMonths > to.historyMonths)) {
    effects.push(`Reports older than ${to.historyMonths} months are hidden.`);
  }
  if (from.branding !== to.branding) {
    if (to.branding === "powered-by") effects.push("“Powered by Tellfix” shows on your widget again.");
    else if (from.branding === "white-label") effects.push("Your own branding comes off the widget.");
  }
  if (from.overageCentsPerReport === null && to.overageCentsPerReport !== null) {
    effects.push(
      `Reports past your allowance cost ${formatUsd(to.overageCentsPerReport)} each, unless you set a spend cap.`,
    );
  }
  return effects;
}

/** What confirming a plan change does to their card and billing period. */
export function planChangeCharge({ amount, currency }: PlanCharge): string {
  if (amount <= 0) {
    return "Nothing is due now. A new billing period starts today. What is left of your current one becomes credit for your next payments, not a refund.";
  }
  const format = new Intl.NumberFormat("en-US", { style: "currency", currency });
  const due = format.format(amount / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
  return `${due} is due now. A new billing period starts today, and the unused part of your current one is already taken off.`;
}
