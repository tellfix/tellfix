// The plan catalogue as the picker renders it. Prices, allowances and caps come
// from @tellfix/pricing, the one catalogue the marketing page and the backend
// read too. Dodo is what actually charges, so if it ever disagrees with the
// catalogue, Dodo wins and the catalogue is the bug.
import { ALL_PLANS, TIERS, type Plan } from "@tellfix/pricing";
import type { PlanId } from "@tellfix/shared";

export {
  DEFAULT_BILLING_PERIOD,
  EVERY_PLAN_INCLUDES,
  FEATURED_PLAN_LABEL,
  annualSavingsLabel,
  annualSavingsPercent,
  displayPriceCents,
  formatUsd,
  historyLabel,
  brandingLabel,
  overProjectLimit,
  planHighlights,
  projectsLabel,
  reportsPerPeriod,
  tierForProjects,
} from "@tellfix/pricing";

export type PlanOption = Plan;

/** The tiers on sale, cheapest first. */
export const PLAN_OPTIONS: readonly PlanOption[] = TIERS;

/** Any plan an Account may hold, on sale or not (Founding, legacy Business). */
export function planOption(id: PlanId): PlanOption | undefined {
  return ALL_PLANS.find((plan) => plan.id === id);
}
