// Tellfix's plans and prices: the one catalogue the marketing site, the
// dashboard and the backend all read, so a price or an allowance is written
// once. Amounts are in cents because Dodo Payments, which actually charges,
// stores minor units: if this file and the Dodo products ever disagree, Dodo
// wins and this file is the bug.
//
// Three tiers are on sale (Starter, Team, Agency). Two older plan ids stay so
// subscriptions bought before the tiers keep working: `pro` is the Founding
// plan every earlier subscriber keeps at $19/$190 with unlimited projects for
// as long as the subscription stays active, and `business` was never sold
// publicly but the backend once took it.

import type { Project, BillingPeriod, IntegrationProvider, PlanId, StatusSyncProvider } from "@tellfix/shared";

export type { BillingPeriod, PlanId };

// Every tool a report can be sent to, in the order shown on plan cards. The
// Record keys come from IntegrationProvider and StatusSyncProvider, so adding
// a destination or a status sync in @tellfix/shared fails the type check here
// until it is listed.
const INTEGRATION_NAMES: Record<IntegrationProvider, string> = {
  github: "GitHub Issues",
  "azure-devops": "Azure DevOps",
  gitlab: "GitLab",
  jira: "Jira",
  linear: "Linear",
  shortcut: "Shortcut",
  clickup: "ClickUp",
  trello: "Trello",
  asana: "Asana",
  zendesk: "Zendesk",
  intercom: "Intercom",
  notion: "Notion",
  monday: "Monday.com",
  basecamp: "Basecamp",
  wrike: "Wrike",
  teamwork: "Teamwork",
  slack: "Slack",
  teams: "Microsoft Teams",
  discord: "Discord",
  webhook: "Webhooks",
};

const SYNCS_STATUS: Record<StatusSyncProvider, true> = {
  github: true,
  "azure-devops": true,
  gitlab: true,
  jira: true,
  linear: true,
  shortcut: true,
  clickup: true,
  trello: true,
  asana: true,
  zendesk: true,
  intercom: true,
  notion: true,
  monday: true,
  basecamp: true,
  wrike: true,
  teamwork: true,
};

/** `["A", "B", "C"]` -> `"A, B & C"`. */
function listNames(names: string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}

function integrationNames(syncing: boolean): string[] {
  return (Object.entries(INTEGRATION_NAMES) as [IntegrationProvider, string][])
    .filter(([provider]) => provider in SYNCS_STATUS === syncing)
    .map(([, name]) => name);
}

/** The tiers anyone can buy today. */
export type TierId = "starter" | "team" | "agency";

/** The billing period shown first on both the marketing page and dashboard picker. */
export const DEFAULT_BILLING_PERIOD: BillingPeriod = "monthly";

/** The label shown on the featured tier across marketing and dashboard surfaces. */
export const FEATURED_PLAN_LABEL = "Recommended";

/** How the widget is branded on a plan. */
export type Branding = NonNullable<Project["widgetBranding"]>;

export interface Plan {
  id: PlanId;
  name: string;
  tagline: string;
  /** Charged every month on the monthly plan. */
  monthlyCents: number;
  /** Charged once a year on the annual plan. */
  annualCents: number;
  /** Reports included each month before overage. Annual plans get 12x per year. */
  reportsPerMonth: number;
  /** Charged per report past the allowance; null when the plan has no
   *  overage (Founding and legacy Business: reports past the allowance are
   *  free, and nothing is sent to Dodo's meter for them). */
  overageCentsPerReport: number | null;
  /** Projects (apps or sites) included; null is unlimited. Going over is a
   *  nudge to upgrade, never a block. */
  projectLimit: number | null;
  /** Months of report history, or null for unrestricted legacy history. */
  historyMonths: number | null;
  branding: Branding;
  support: string;
  /** What the plan's card lists, after its numbers. */
  features: readonly string[];
  /** Features promised but not built yet: shown in the dashboard as "coming
   *  soon", never on the public pages. */
  comingSoon: readonly string[];
  /** On sale through checkout. */
  onSale: boolean;
  /** Shown on the public pricing page. */
  public: boolean;
  /** The tier the pricing page steers people toward. */
  featured: boolean;
}

/** Every tier has these: seats, capture and every integration, MCP and CLI
 *  included. Only projects, reports, history, branding and support differ. */
export const EVERY_PLAN_INCLUDES: readonly string[] = [
  "Unlimited seats & pageviews",
  "Voice notes, screen recording & session replay",
  "Screenshot with the broken area highlighted",
  `${listNames(integrationNames(true))} (two-way status sync)`,
  listNames(integrationNames(false)),
  "MCP server, CLI & agent install",
];

export const STARTER: Plan = {
  id: "starter",
  name: "Starter",
  tagline: "For founders and solo developers.",
  monthlyCents: 1_900,
  annualCents: 19_000,
  reportsPerMonth: 1_000,
  overageCentsPerReport: 5,
  projectLimit: 3,
  historyMonths: 12,
  branding: "powered-by",
  support: "Email support",
  features: EVERY_PLAN_INCLUDES,
  comingSoon: [],
  onSale: true,
  public: true,
  featured: false,
};

export const TEAM: Plan = {
  id: "team",
  name: "Team",
  tagline: "For product teams shipping several apps.",
  monthlyCents: 4_900,
  annualCents: 49_000,
  reportsPerMonth: 5_000,
  overageCentsPerReport: 4,
  projectLimit: 15,
  historyMonths: 24,
  branding: "removable",
  support: "Priority email support",
  features: EVERY_PLAN_INCLUDES,
  comingSoon: [],
  onSale: true,
  public: true,
  featured: true,
};

export const AGENCY: Plan = {
  id: "agency",
  name: "Agency",
  tagline: "For agencies running client sites.",
  monthlyCents: 9_900,
  annualCents: 99_000,
  reportsPerMonth: 15_000,
  overageCentsPerReport: 3,
  projectLimit: 50,
  historyMonths: 24,
  branding: "white-label",
  support: "Priority support & an onboarding call",
  features: EVERY_PLAN_INCLUDES,
  comingSoon: [],
  onSale: true,
  public: true,
  featured: false,
};

/** The plan every subscriber from before the tiers keeps. */
export const FOUNDING: Plan = {
  id: "pro",
  name: "Founding",
  tagline: "Your launch price, locked while your subscription stays active.",
  monthlyCents: 1_900,
  annualCents: 19_000,
  reportsPerMonth: 1_000,
  // Founding never had overage and keeps it that way: its Dodo products
  // carry no `tellfix.report` meter.
  overageCentsPerReport: null,
  projectLimit: null,
  historyMonths: null,
  branding: "powered-by",
  support: "Email support",
  features: EVERY_PLAN_INCLUDES,
  comingSoon: [],
  onSale: false,
  public: false,
  featured: false,
};

/** Never sold publicly; kept so a stored `business` subscription still reads. */
const LEGACY_BUSINESS: Plan = {
  ...FOUNDING,
  id: "business",
  name: "Business",
  tagline: "A legacy plan.",
  monthlyCents: 4_900,
  annualCents: 49_000,
  reportsPerMonth: 5_000,
};

/** Every plan, on sale or not, in the order they are shown. */
export const ALL_PLANS: readonly Plan[] = [STARTER, TEAM, AGENCY, FOUNDING, LEGACY_BUSINESS];

/** The tiers checkout sells, cheapest first. */
export const TIERS: readonly Plan[] = ALL_PLANS.filter((plan) => plan.onSale);

/** The tiers the public pricing page shows. */
export const PUBLIC_PLANS: readonly Plan[] = ALL_PLANS.filter((plan) => plan.public);

/** The ids checkout accepts. */
export const TIER_IDS = ["starter", "team", "agency"] as const satisfies readonly TierId[];

/** The plan a stored id names. */
export function planFor(id: PlanId): Plan {
  const plan = ALL_PLANS.find((p) => p.id === id);
  if (!plan) throw new Error(`Unknown plan: ${id}`);
  return plan;
}

/** The cheapest public plan: what "from $19" quotes. */
export function entryPlan(): Plan {
  return PUBLIC_PLANS[0] ?? STARTER;
}

/** Reports included per billing cycle: annual cycles are a year long. */
export function reportsPerPeriod(plan: Plan, period: BillingPeriod): number {
  return plan.reportsPerMonth * (period === "annual" ? 12 : 1);
}

/** What the annual plan works out to per month. */
export function monthlyEquivalentCents(plan: Plan): number {
  return Math.round(plan.annualCents / 12);
}

/** The headline per-month figure for the period the visitor is looking at. */
export function displayPriceCents(plan: Plan, period: BillingPeriod): number {
  return period === "monthly" ? plan.monthlyCents : monthlyEquivalentCents(plan);
}

/**
 * The annual saving in whole months, floored: a public claim about money must
 * never overstate, so 4.9 months saved is advertised as 4.
 */
export function annualMonthsFree(plan: Plan): number {
  return Math.floor((plan.monthlyCents * 12 - plan.annualCents) / plan.monthlyCents);
}

/** The annual saving as a short label, e.g. "2 months free". */
export function annualSavingsLabel(plan: Plan): string {
  const months = annualMonthsFree(plan);
  return `${months} ${months === 1 ? "month" : "months"} free`;
}

/** The annual saving as a whole percentage. */
export function annualSavingsPercent(plan: Plan): number {
  return Math.round((1 - plan.annualCents / (plan.monthlyCents * 12)) * 100);
}

/** `4900` -> `"$49"`, `3` -> `"$0.03"`. Whole dollars lose the trailing `.00`. */
export function formatUsd(cents: number): string {
  const dollars = cents / 100;
  return Number.isInteger(dollars) ? `$${dollars.toLocaleString("en-US")}` : `$${dollars.toFixed(2)}`;
}

/** "3 projects", "Unlimited projects". */
export function projectsLabel(plan: Plan): string {
  if (plan.projectLimit === null) return "Unlimited projects";
  return `${plan.projectLimit} ${plan.projectLimit === 1 ? "project" : "projects"}`;
}

/** "12 months of history". */
export function historyLabel(plan: Plan): string {
  return plan.historyMonths === null ? "All stored history" : `${plan.historyMonths} months of history`;
}

/** A plan whose reports past the allowance are billed. */
export type MeteredPlan = Plan & { overageCentsPerReport: number };

/** Whether reports past the plan's allowance are billed (the three tiers on
 *  sale), so are sent to Dodo's meter and earn usage emails and a spend cap. */
export function hasOverage(plan: Plan): plan is MeteredPlan {
  return plan.overageCentsPerReport !== null;
}

/** "1,000 reports a month, then $0.05 each" (or "12,000 reports a year, then
 *  $0.05 each" on annual); omits the overage price on plans without overage. */
export function reportsLabel(plan: Plan, period: BillingPeriod = "monthly"): string {
  const count = reportsPerPeriod(plan, period).toLocaleString("en-US");
  const unit = period === "annual" ? "year" : "month";
  const included = `${count} reports a ${unit}`;
  return hasOverage(plan) ? `${included}, then ${formatUsd(plan.overageCentsPerReport)} each` : included;
}

export function brandingLabel(plan: Plan): string {
  const branding: Record<Branding, string> = {
    "powered-by": "“Powered by Tellfix” on the widget",
    removable: "Remove “Powered by Tellfix”",
    "white-label": "Custom widget branding",
  };
  return branding[plan.branding];
}

/** The plan's own lines, before what every plan includes. */
export function planHighlights(plan: Plan, period: BillingPeriod = "monthly"): string[] {
  return [projectsLabel(plan), reportsLabel(plan, period), historyLabel(plan), brandingLabel(plan), plan.support];
}

/** Whether `projects` is past the plan's cap: a nudge, never a block. */
export function overProjectLimit(plan: Plan, projects: number): boolean {
  return plan.projectLimit !== null && projects > plan.projectLimit;
}

/** The cheapest tier on sale whose cap takes `projects`, or null if none does. */
export function tierForProjects(projects: number): Plan | null {
  return TIERS.find((plan) => plan.projectLimit === null || projects <= plan.projectLimit) ?? null;
}

/** The share of the included reports at which the owner is emailed. */
export const USAGE_ALERT_THRESHOLDS = [80, 100] as const;
export type UsageAlertThreshold = (typeof USAGE_ALERT_THRESHOLDS)[number];

/**
 * How many reports in a cycle may be billed under a monthly overage spend
 * cap: the allowance plus as many extra as the cap pays for. Null cap: no
 * limit. Annual cycles get twelve months of cap. A plan without overage
 * bills nothing past its allowance, whatever the cap.
 */
export function billableReportLimit(plan: Plan, period: BillingPeriod, spendCapCents: number | null): number | null {
  if (!hasOverage(plan)) return reportsPerPeriod(plan, period);
  if (spendCapCents === null) return null;
  const months = period === "annual" ? 12 : 1;
  return reportsPerPeriod(plan, period) + Math.floor((spendCapCents * months) / plan.overageCentsPerReport);
}
