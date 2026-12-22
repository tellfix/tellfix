import { TIER_IDS } from "@tellfix/pricing";
import type { BillingPeriod, PlanId } from "@tellfix/shared";

/** A Dodo Payments account. One key + one environment flag rather than
 *  separate test/live keys: the flag picks the API host, and a key only works
 *  against its own host, so a mismatch fails loudly on the first call. */
export interface DodoSettings {
  apiKey: string;
  environment: "test_mode" | "live_mode";
  /** The product id of each (plan, period). Ids are per environment. Every
   *  tier on sale needs both of its products; `pro` (Founding) and `business`
   *  are only read back from webhooks, so they may be missing. */
  products: Partial<Record<PlanPeriod, string>>;
}

export type PlanPeriod = `${PlanId}:${BillingPeriod}`;

/** The event name each billable report is sent to Dodo as. The meter on every
 *  product counts events with this name (see the PR for #422). */
export const USAGE_EVENT_NAME = "tellfix.report";

// Host is derived from the environment, never passed in by a caller: the two
// catalogues are separate and a key is scoped to one of them, so choosing the
// host per call would be a way to accidentally hit live from a dev box.
const HOSTS = {
  test_mode: "https://test.dodopayments.com",
  live_mode: "https://live.dodopayments.com",
} as const;

/** The env var that sets each product, named in errors. */
export const PRODUCT_ENV_KEYS = {
  "starter:monthly": "DODO_PRODUCT_STARTER_MONTHLY",
  "starter:annual": "DODO_PRODUCT_STARTER_ANNUAL",
  "team:monthly": "DODO_PRODUCT_TEAM_MONTHLY",
  "team:annual": "DODO_PRODUCT_TEAM_ANNUAL",
  "agency:monthly": "DODO_PRODUCT_AGENCY_MONTHLY",
  "agency:annual": "DODO_PRODUCT_AGENCY_ANNUAL",
  "pro:monthly": "DODO_PRODUCT_PRO_MONTHLY",
  "pro:annual": "DODO_PRODUCT_PRO_ANNUAL",
  "business:monthly": "DODO_PRODUCT_BUSINESS_MONTHLY",
  "business:annual": "DODO_PRODUCT_BUSINESS_ANNUAL",
} as const satisfies Record<PlanPeriod, string>;

/** The products checkout sells: both periods of every tier on sale. */
const SOLD: readonly PlanPeriod[] = TIER_IDS.flatMap((tier) => [`${tier}:monthly`, `${tier}:annual`] as const);

/** The env vars of the products checkout needs that are not set. */
export function missingProducts(dodo: DodoSettings): string[] {
  return SOLD.filter((pair) => !dodo.products[pair]).map((pair) => PRODUCT_ENV_KEYS[pair]);
}

function dodoHost(dodo: DodoSettings): string {
  return HOSTS[dodo.environment];
}

/**
 * True once billing can actually complete a sale: a key AND every product id.
 *
 * Checking only the key would let a half-configured deployment throw from
 * productIdFor() deep inside the route, which surfaces as a 502 (provider
 * failure) when the truth is a 503 (our own configuration is incomplete).
 */
export function billingConfigured(dodo: DodoSettings): boolean {
  if (dodo.apiKey === "") return false;
  return missingProducts(dodo).length === 0;
}

/**
 * The Dodo product id for a plan/period.
 * @throws if that product is not configured - a missing id means checkout would
 *         silently sell the wrong thing, so it must fail loudly.
 */
export function productIdFor(dodo: DodoSettings, plan: PlanId, period: BillingPeriod): string {
  const id = dodo.products[`${plan}:${period}`] ?? "";
  if (id === "") {
    throw new Error(`No Dodo product configured for ${plan}/${period} (set ${PRODUCT_ENV_KEYS[`${plan}:${period}`]})`);
  }
  return id;
}

/** Reverse lookup, for turning a webhook's product id back into a plan. */
export function planForProductId(
  dodo: DodoSettings,
  productId: string,
): { plan: PlanId; period: BillingPeriod } | null {
  for (const [pair, id] of Object.entries(dodo.products)) {
    if (id && id === productId) {
      const [plan, period] = pair.split(":");
      return { plan: plan as PlanId, period: period as BillingPeriod };
    }
  }
  return null;
}

// Someone is staring at a spinner on the other end of every one of these, so
// fail fast rather than holding the request open until the platform's own
// timeout. Dodo's docs put their per-request ceiling at 30s; we give up sooner.
const REQUEST_TIMEOUT_MS = 15_000;

/** Dodo answered, and refused. Any other failure (a timeout, a dropped
 *  connection, a 5xx) leaves it unknown whether the request took effect. */
export class DodoRefusedError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "DodoRefusedError";
    this.status = status;
  }
}

async function dodoFetch(dodo: DodoSettings, path: string, init: RequestInit): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(`${dodoHost(dodo)}${path}`, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${dodo.apiKey}`,
        "content-type": "application/json",
        ...init.headers,
      },
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new Error(`Dodo ${init.method ?? "GET"} ${path} timed out after ${REQUEST_TIMEOUT_MS}ms`, { cause: err });
    }
    throw err;
  }
  const body = await res.text();
  if (!res.ok) {
    // Include the status and body: Dodo returns actionable 422s naming the
    // offending field, and losing that turns every failure into a guess.
    const message = `Dodo ${init.method ?? "GET"} ${path} -> ${res.status}: ${body}`;
    throw res.status < 500 ? new DodoRefusedError(message, res.status) : new Error(message);
  }
  return body ? (JSON.parse(body) as unknown) : null;
}

interface CheckoutSession {
  checkoutUrl: string;
  sessionId: string;
}

/**
 * Start a hosted checkout for one subscription product.
 *
 * `metadata.userId` is the thread back to our Account: the webhook that
 * eventually confirms the subscription arrives out-of-band with no session, so
 * without it we could not tell whose subscription just went active.
 */
export async function createCheckoutSession(
  dodo: DodoSettings,
  opts: {
    productId: string;
    userId: string;
    email: string;
    name?: string | null;
    returnUrl: string;
    cancelUrl: string;
  },
): Promise<CheckoutSession> {
  const json = (await dodoFetch(dodo, "/checkouts", {
    method: "POST",
    body: JSON.stringify({
      product_cart: [{ product_id: opts.productId, quantity: 1 }],
      customer: { email: opts.email, ...(opts.name ? { name: opts.name } : {}) },
      return_url: opts.returnUrl,
      cancel_url: opts.cancelUrl,
      metadata: { userId: opts.userId },
    }),
  })) as { checkout_url?: string; session_id?: string } | null;

  if (!json?.checkout_url || !json.session_id) {
    throw new Error(`Dodo checkout returned no url: ${JSON.stringify(json)}`);
  }
  return { checkoutUrl: json.checkout_url, sessionId: json.session_id };
}

interface CustomerPortalSession {
  portalUrl: string;
}

/**
 * Create a hosted Dodo Customer Portal session for an existing Dodo customer so
 * they can manage payment methods, view invoices, switch plans, or cancel.
 */
export async function createCustomerPortalSession(
  dodo: DodoSettings,
  opts: { customerId: string; sendEmail?: boolean },
): Promise<CustomerPortalSession> {
  const query = opts.sendEmail ? "?send_email=true" : "";
  const json = (await dodoFetch(
    dodo,
    `/customers/${encodeURIComponent(opts.customerId)}/customer-portal/session${query}`,
    {
      method: "POST",
    },
  )) as { link?: string } | null;

  if (!json?.link) {
    throw new Error(`Dodo customer portal returned no link: ${JSON.stringify(json)}`);
  }
  return { portalUrl: json.link };
}

/** What a plan change needs to know that our own row doesn't hold. */
interface LiveSubscription {
  productId: string;
  status: string;
  /** Cancelled in the portal, and running until the period ends. */
  cancelling: boolean;
  /** Another change is already booked for the next billing date. */
  changeScheduled: boolean;
}

/** The subscription as Dodo has it now, ahead of any webhook. */
export async function getSubscription(dodo: DodoSettings, subscriptionId: string): Promise<LiveSubscription> {
  const json = (await dodoFetch(dodo, `/subscriptions/${encodeURIComponent(subscriptionId)}`, { method: "GET" })) as {
    product_id?: string;
    status?: string;
    cancel_at_next_billing_date?: boolean;
    scheduled_change?: unknown;
  } | null;
  if (!json?.product_id || !json.status) throw new Error("Dodo returned no subscription");
  return {
    productId: json.product_id,
    status: json.status,
    cancelling: json.cancel_at_next_billing_date === true,
    changeScheduled: Boolean(json.scheduled_change),
  };
}

interface PlanChange {
  subscriptionId: string;
  productId: string;
}

/** One body for the preview and the change, so the amount shown is worked out
 *  by the rules that charge it: a full new period now, less the unused part
 *  of the old one. Until that is paid the customer keeps the plan they have
 *  (`prevent_change`); Dodo's default can move them first and then put the
 *  subscription on hold, which would lock a paying customer out. */
function planChangeRequest(change: PlanChange): RequestInit {
  return {
    method: "POST",
    body: JSON.stringify({
      product_id: change.productId,
      quantity: 1,
      proration_billing_mode: "prorated_immediately",
      on_payment_failure: "prevent_change",
    }),
  };
}

export interface ChargePreview {
  /** In the currency's smallest unit. */
  amount: number;
  /** ISO 4217, such as `USD`. */
  currency: string;
}

/** What changing plan would charge now. Changes nothing. */
export async function previewPlanChange(dodo: DodoSettings, change: PlanChange): Promise<ChargePreview> {
  const json = (await dodoFetch(
    dodo,
    `/subscriptions/${encodeURIComponent(change.subscriptionId)}/change-plan/preview`,
    planChangeRequest(change),
  )) as { immediate_charge?: { summary?: { total_amount?: number; currency?: string } } } | null;
  const summary = json?.immediate_charge?.summary;
  if (typeof summary?.total_amount !== "number" || !summary.currency) {
    throw new Error("Dodo's plan change preview named no amount");
  }
  return { amount: summary.total_amount, currency: summary.currency };
}

/**
 * Asks Dodo to move an active subscription to another product (tier or
 * billing period). Returning means the request was taken, not that it was
 * paid: the `subscription.plan_changed` webhook updates our row once it is.
 */
export async function changeSubscriptionPlan(dodo: DodoSettings, change: PlanChange): Promise<void> {
  await dodoFetch(
    dodo,
    `/subscriptions/${encodeURIComponent(change.subscriptionId)}/change-plan`,
    planChangeRequest(change),
  );
}

/**
 * Report one billable report to Dodo's meter. `eventId` is the report's id:
 * Dodo ignores an event id it has seen, so a retry never bills twice. Dodo
 * applies each product's free threshold, so every billable report is sent,
 * not only the overage.
 */
export async function ingestUsageEvent(
  dodo: DodoSettings,
  event: {
    eventId: string;
    customerId: string;
    timestamp: Date;
    projectId: string;
  },
): Promise<void> {
  await dodoFetch(dodo, "/events/ingest", {
    method: "POST",
    body: JSON.stringify({
      events: [
        {
          event_id: event.eventId,
          customer_id: event.customerId,
          event_name: USAGE_EVENT_NAME,
          timestamp: event.timestamp.toISOString(),
          metadata: { project_id: event.projectId },
        },
      ],
    }),
  });
}
