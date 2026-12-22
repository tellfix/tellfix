import { useSession } from "@hono/auth-js/react";
import { ExternalLink } from "lucide-react";
import { useEffect, useReducer, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import type { BillingPeriod, BillingState, PlanId, Subscription } from "@tellfix/shared";

import { BillingShell } from "../components/BillingShell";
import { Eyebrow } from "../components/Eyebrow";

import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Loading } from "../components/ui/loading";
import { track } from "../lib/analytics";
import { api, isAuthRedirect } from "../lib/api";
import {
  autoStartDue,
  billingReducer,
  formatBillingDate,
  formatPeriodRange,
  hasPaidAccess,
  initialBilling,
  parseSpendCap,
  planPriceLabel,
  usageBarSegments,
  type BillingAction,
} from "../lib/billing";
import {
  accessSummary,
  isFounding,
  lapsedHeading,
  planDisplayName,
  planPitchCopy,
  projectNudge,
  subscriptionStatusMessage,
} from "../lib/billing-copy";
import { usePageRestore } from "../lib/use-page-restore";
import {
  PLAN_OPTIONS,
  annualSavingsPercent,
  brandingLabel,
  displayPriceCents,
  formatUsd,
  historyLabel,
  planHighlights,
  planOption,
  projectsLabel,
  reportsPerPeriod,
  tierForProjects,
  type PlanOption,
} from "../lib/plans";
import { cn } from "../lib/utils";

function BillingPeriodToggle({
  period,
  onChange,
  disabled = false,
}: {
  period: BillingPeriod;
  onChange: (period: BillingPeriod) => void;
  disabled?: boolean;
}) {
  const firstPlan = PLAN_OPTIONS[0];
  const savingsPct = firstPlan ? annualSavingsPercent(firstPlan) : 0;
  const periods: { value: BillingPeriod; label: string }[] = [
    { value: "monthly", label: "Monthly" },
    { value: "annual", label: savingsPct > 0 ? `Annual (Save ${savingsPct}%)` : "Annual" },
  ];

  return (
    <div role="radiogroup" aria-label="Billing period" className="inline-flex rounded-lg border border-default p-1">
      {periods.map((p, i) => (
        <button
          key={p.value}
          type="button"
          role="radio"
          aria-checked={period === p.value}
          disabled={disabled}
          // Roving tabindex + arrow keys: a radio group is one tab stop.
          tabIndex={period === p.value ? 0 : -1}
          onKeyDown={(e) => {
            if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp"].includes(e.key)) return;
            e.preventDefault();
            const delta = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
            const idx = (i + delta + periods.length) % periods.length;
            const next = periods[idx];
            if (!next) return;
            onChange(next.value);
            const radios = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="radio"]');
            radios?.[idx]?.focus();
          }}
          onClick={() => onChange(p.value)}
          className={cn(
            "rounded-md px-5 py-1.5 text-sm",
            period === p.value ? "bg-brand text-on-brand" : "text-muted hover:text-emphasis",
          )}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
}

function isPeriod(v: string | null): v is BillingPeriod {
  return v === "monthly" || v === "annual";
}

/**
 * Marks a marketing deep-link as already acted on.
 *
 * Auto-starting checkout has one failure mode that matters: Dodo's cancel_url
 * brings the browser back, and if that landed on a URL still carrying ?plan=
 * we would bounce them straight back out to Dodo, trapping them in a loop they
 * cannot escape with the back button. sessionStorage (not state) because the
 * return is a full page load, and per plan+period so a different deep link
 * afterwards still works.
 */
function autoStartKey(plan: string, period: BillingPeriod): string {
  return `tellfix:autoCheckout:${plan}:${period}`;
}

/** Asks for a checkout and leaves for it. Not cancelled by an effect cleanup:
 *  StrictMode's remount would swallow the answer and strand the spinner. Only
 *  a real unmount (`isMounted` false) stops the navigation. */
async function runCheckout(
  dispatch: (action: BillingAction) => void,
  isMounted: () => boolean,
  plan: PlanId,
  period: BillingPeriod,
  auto: boolean,
) {
  dispatch({ type: "start", plan, auto });
  try {
    const { checkoutUrl } = await api.startCheckout(plan, period);
    // Full navigation, not a router push: checkout is Dodo's own page.
    if (!isMounted()) return;
    track("checkout_started", { plan, period, auto }, { leaving: true });
    window.location.assign(checkoutUrl);
  } catch (e) {
    if (isAuthRedirect(e)) return;
    // Fall back to the plan picker with the reason shown, rather than
    // stranding them on a spinner.
    dispatch({ type: "startFailed", error: e instanceof Error ? e.message : "Could not start checkout" });
  }
}

function useBillingPortal() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  usePageRestore(() => setBusy(false));

  async function open() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { portalUrl } = await api.openBillingPortal();
      if (!mounted.current) return;
      window.location.assign(portalUrl);
    } catch (e) {
      if (isAuthRedirect(e)) return;
      if (mounted.current) {
        setError(e instanceof Error ? e.message : "Could not open billing portal");
        setBusy(false);
      }
    }
  }

  return { busy, error, open };
}

function ActiveBilling({
  subscription,
  onStateUpdated,
}: {
  subscription: Subscription;
  onStateUpdated: (state: BillingState) => void;
}) {
  const portal = useBillingPortal();
  const [selectedPeriod, setSelectedPeriod] = useState<BillingPeriod>(subscription.period);
  const [pendingChange, setPendingChange] = useState<{ plan: PlanOption; period: BillingPeriod } | null>(null);
  const [changing, setChanging] = useState(false);
  const [changeError, setChangeError] = useState<string | null>(null);
  const [changeStatus, setChangeStatus] = useState<string | null>(null);
  const switcherRef = useRef<HTMLElement | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const periodLabel = subscription.period === "annual" ? "Annual" : "Monthly";
  const priceLabel = planPriceLabel(subscription.plan, subscription.period);
  const plan = planOption(subscription.plan);
  const summaryParts = [
    priceLabel,
    subscription.currentPeriodEnd ? `Current period ends ${formatBillingDate(subscription.currentPeriodEnd)}` : null,
    "Active",
  ].filter((part): part is string => part !== null);

  const { includedPct, overagePct, overageTickets, remainingTickets } = usageBarSegments(
    subscription.ticketsUsed,
    subscription.ticketsPerPeriod,
  );
  const periodRange = formatPeriodRange(subscription.currentPeriodStart, subscription.currentPeriodEnd);
  const isLegacyPlan = isFounding(subscription.plan) || subscription.plan === "business";

  function selectPlanTarget(plan: PlanOption, period: BillingPeriod) {
    setSelectedPeriod(period);
    setPendingChange({ plan, period });
    setChangeError(null);
    setChangeStatus(null);
  }

  function handleProjectsUpgrade(plan: PlanOption) {
    selectPlanTarget(plan, subscription.period);
    switcherRef.current?.scrollIntoView?.();
  }

  function handlePeriodChange(nextPeriod: BillingPeriod) {
    setSelectedPeriod(nextPeriod);
    setPendingChange(null);
    setChangeError(null);
  }

  async function confirmPlanChange() {
    if (!pendingChange || changing) return;
    const target = pendingChange;
    setChanging(true);
    setChangeError(null);
    setChangeStatus(null);
    try {
      await api.changePlan(target.plan.id, target.period);
      if (!mounted.current) return;
      const targetPeriodLabel = target.period === "annual" ? "Annual" : "Monthly";
      try {
        const nextState = await api.getBillingState();
        if (!mounted.current) return;
        onStateUpdated(nextState);
        if (nextState.subscription) {
          setSelectedPeriod(nextState.subscription.period);
        }
        setPendingChange(null);
        if (nextState.subscription?.plan === target.plan.id && nextState.subscription?.period === target.period) {
          setChangeStatus(`Plan updated to ${target.plan.name} (${targetPeriodLabel}).`);
        } else {
          setChangeStatus(
            `Plan change to ${target.plan.name} (${targetPeriodLabel}) requested. Your updated plan will appear here shortly.`,
          );
        }
      } catch (refreshErr) {
        if (isAuthRedirect(refreshErr)) return;
        if (mounted.current) {
          setPendingChange(null);
          setChangeStatus("Plan change requested. Refresh the page shortly to see your updated plan.");
        }
      }
    } catch (e) {
      if (isAuthRedirect(e)) return;
      if (mounted.current) {
        setChangeError(e instanceof Error ? e.message : "Could not change plan");
      }
    } finally {
      if (mounted.current) setChanging(false);
    }
  }

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="mx-auto w-full max-w-3xl flex-1 px-4 py-8 sm:px-6 sm:py-12 focus-ring-none"
    >
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-emphasis">Billing</h1>
        <p className="mt-1 text-sm text-muted">Your plan, current-period ticket usage, and billing portal.</p>
      </div>

      <div className="mt-8 space-y-8">
        <section>
          <Eyebrow className="block">Current plan</Eyebrow>
          <div className="mt-3 rounded-xl bg-elevated p-6">
            <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-lg font-bold tracking-tight text-emphasis">
                  {planDisplayName(subscription.plan)} · {periodLabel}
                </h2>
                {plan && (
                  <p className="mt-1 text-sm text-default">
                    {historyLabel(plan)} · {brandingLabel(plan)}
                  </p>
                )}
                {isFounding(subscription.plan) && (
                  <p className="mt-1 text-sm text-default">
                    Your launch price and unlimited projects stay locked while this subscription stays active.
                  </p>
                )}
                <p className="mt-1 text-sm text-muted tabular-nums">{summaryParts.join(" · ")}</p>
              </div>
              <Button className="shrink-0" disabled={portal.busy} onClick={() => void portal.open()}>
                <span>{portal.busy ? "Opening portal…" : "Manage payment & invoices"}</span>
                <ExternalLink aria-hidden="true" />
              </Button>
            </div>
            {portal.error && (
              <p role="alert" className="mt-3 text-sm text-error">
                {portal.error}
              </p>
            )}
            <p className="mt-5 text-xs text-muted">
              Opens the Dodo Payments portal to update your card, download invoices or cancel any time.
            </p>
          </div>
        </section>

        <section>
          <Eyebrow className="block">Ticket usage</Eyebrow>
          <div className="mt-3 rounded-xl bg-elevated p-6">
            <div className="mb-4 flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
              <div className="text-2xl font-bold tracking-tight text-emphasis tabular-nums">
                {subscription.ticketsUsed.toLocaleString("en-US")} /{" "}
                {subscription.ticketsPerPeriod.toLocaleString("en-US")} tickets
              </div>
              <div className="text-xs text-muted tabular-nums">{periodRange}</div>
            </div>

            <div
              role="progressbar"
              aria-label="Ticket usage"
              aria-valuemin={0}
              aria-valuemax={subscription.ticketsPerPeriod}
              aria-valuenow={subscription.ticketsUsed}
              className="flex h-2 w-full overflow-hidden rounded-full bg-interactive-hover"
            >
              {includedPct > 0 && <div className="h-full bg-brand" style={{ width: `${includedPct}%` }} />}
              {overagePct > 0 && (
                <div className="h-full" style={{ width: `${overagePct}%`, backgroundColor: "var(--text-error)" }} />
              )}
            </div>

            <div className="mt-4 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
              {overageTickets > 0 ? (
                <span className="text-sm text-error tabular-nums">
                  {overageTickets.toLocaleString("en-US")} {overageTickets === 1 ? "ticket" : "tickets"} over allowance
                </span>
              ) : (
                <span className="text-sm text-default tabular-nums">
                  {remainingTickets.toLocaleString("en-US")} {remainingTickets === 1 ? "ticket" : "tickets"} remaining
                </span>
              )}
            </div>

            <p className="mt-5 text-xs text-muted">
              We never drop your users&rsquo; feedback when you pass your{" "}
              {subscription.period === "annual" ? "annual" : "monthly"} allowance
              {subscription.overageCentsPerTicket === null
                ? ", and your plan never charges for reports past it."
                : `: each report past it costs ${formatUsd(subscription.overageCentsPerTicket)}. We email you at 80% and 100%.`}
            </p>
          </div>
        </section>

        <ProjectsSection subscription={subscription} onUpgrade={handleProjectsUpgrade} />

        {/* Founding and legacy Business bill nothing past the allowance, so
            there is nothing to cap. */}
        {subscription.overageCentsPerTicket !== null && <SpendCapSection subscription={subscription} />}

        <section ref={switcherRef} id="change-plan">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <Eyebrow className="block">Change plan</Eyebrow>
              <p className="mt-1 text-sm text-muted">Compare tiers or move between monthly and annual billing.</p>
            </div>
            <BillingPeriodToggle period={selectedPeriod} onChange={handlePeriodChange} disabled={changing} />
          </div>

          {isLegacyPlan && (
            <p className="mt-4 rounded-xl bg-elevated p-4 text-sm text-default">
              {isFounding(subscription.plan)
                ? "Founding locks your launch price and unlimited projects while it stays active. Moving to a current tier is one-way and you cannot return to Founding."
                : "Business is a legacy plan. Moving to a current tier is one-way and you cannot return to Business."}
            </p>
          )}

          {pendingChange && (
            <div role="region" aria-label="Confirm plan change" className="mt-4 rounded-xl bg-elevated p-6">
              <h3 className="text-sm font-bold text-emphasis">Confirm plan change</h3>
              <p className="mt-2 text-sm text-default">
                Move from {planDisplayName(subscription.plan)} ({periodLabel}) to {pendingChange.plan.name} (
                {pendingChange.period === "annual" ? "Annual" : "Monthly"}) at{" "}
                {planPriceLabel(pendingChange.plan.id, pendingChange.period)}. Includes{" "}
                {projectsLabel(pendingChange.plan).toLowerCase()} and{" "}
                {reportsPerPeriod(pendingChange.plan, pendingChange.period).toLocaleString("en-US")} tickets per{" "}
                {pendingChange.period === "annual" ? "year" : "month"}.
              </p>
              {isLegacyPlan && (
                <p className="mt-2 text-sm font-bold text-emphasis">
                  {isFounding(subscription.plan)
                    ? "This change is one-way: leaving Founding gives up your locked launch price and unlimited projects, and you cannot return."
                    : "This change is one-way: Business is a legacy plan and you cannot return after changing tiers."}
                </p>
              )}
              <div className="mt-4 flex flex-wrap gap-3">
                <Button disabled={changing} onClick={() => void confirmPlanChange()}>
                  {changing ? "Updating plan…" : "Confirm change"}
                </Button>
                <Button variant="secondary" disabled={changing} onClick={() => setPendingChange(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {changeStatus && (
            <p role="status" className="mt-4 text-sm text-default">
              {changeStatus}
            </p>
          )}
          {changeError && (
            <p role="alert" className="mt-4 text-sm text-error">
              {changeError}
            </p>
          )}

          <div className="mt-4 grid gap-5 md:grid-cols-3">
            {PLAN_OPTIONS.map((plan) => {
              const isCurrent = subscription.plan === plan.id && subscription.period === selectedPeriod;
              const isSameTier = subscription.plan === plan.id && subscription.period !== selectedPeriod;
              const isSelected = pendingChange?.plan.id === plan.id && pendingChange.period === selectedPeriod;
              const actionLabel = isCurrent
                ? "Current plan"
                : isSameTier
                  ? selectedPeriod === "annual"
                    ? "Switch to Annual"
                    : "Switch to Monthly"
                  : `Select ${plan.name}`;

              return (
                <div key={plan.id} className="flex flex-col rounded-2xl bg-elevated p-6">
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="text-sm font-bold text-emphasis">{plan.name}</h3>
                    {isCurrent ? (
                      <span className="text-xs font-bold text-emphasis">Current plan</span>
                    ) : isSameTier ? (
                      <span className="text-xs text-muted">Current tier</span>
                    ) : (
                      plan.featured && <span className="text-xs text-muted">Most popular</span>
                    )}
                  </div>
                  <p className="mt-1 text-sm text-muted">{plan.tagline}</p>

                  <div className="mt-5 flex items-end gap-1.5">
                    <span className="text-2xl font-bold tracking-tight text-emphasis">
                      {formatUsd(displayPriceCents(plan, selectedPeriod))}
                    </span>
                    <span className="mb-1 text-sm text-muted">
                      / month,{" "}
                      {selectedPeriod === "annual"
                        ? `${formatUsd(plan.annualCents)} billed yearly, save ${annualSavingsPercent(plan)}%`
                        : "billed monthly"}
                    </span>
                  </div>

                  <Button
                    className="mt-5 w-full"
                    variant={isSelected ? "default" : "secondary"}
                    disabled={isCurrent || changing}
                    onClick={() => selectPlanTarget(plan, selectedPeriod)}
                  >
                    {actionLabel}
                  </Button>

                  <ul className="mt-5 space-y-2">
                    {planHighlights(plan).map((f) => (
                      <li key={f} className="text-sm text-emphasis">
                        {f}
                      </li>
                    ))}
                    {plan.comingSoon.map((f) => (
                      <li key={f} className="text-sm text-muted">
                        {f} (coming soon)
                      </li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        </section>
      </div>
    </main>
  );
}

function ProjectsSection({
  subscription,
  onUpgrade,
}: {
  subscription: Subscription;
  onUpgrade?: (plan: PlanOption) => void;
}) {
  const { projectsUsed, projectLimit } = subscription;
  const recommendedTier = tierForProjects(projectsUsed);
  const nudge = projectNudge(subscription, recommendedTier);
  const canUpgrade =
    projectLimit !== null &&
    projectsUsed > projectLimit &&
    recommendedTier !== null &&
    recommendedTier.id !== subscription.plan;
  return (
    <section>
      <Eyebrow className="block">Projects</Eyebrow>
      <div className="mt-3 rounded-xl bg-elevated p-6">
        <div className="text-2xl font-bold tracking-tight text-emphasis tabular-nums">
          {projectLimit === null
            ? `${projectsUsed.toLocaleString("en-US")} ${projectsUsed === 1 ? "project" : "projects"}`
            : `${projectsUsed.toLocaleString("en-US")} / ${projectLimit.toLocaleString("en-US")} projects`}
        </div>
        {projectLimit === null && <p className="mt-1 text-sm text-muted">Unlimited on your plan.</p>}
        {nudge && (
          <div className="mt-3 space-y-3">
            <p role="status" className="text-sm text-default">
              {nudge}
            </p>
            {canUpgrade && onUpgrade && (
              <Button variant="secondary" size="sm" onClick={() => onUpgrade(recommendedTier)}>
                Upgrade to {recommendedTier.name}
              </Button>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

function SpendCapSection({ subscription }: { subscription: Subscription }) {
  const [saved, setSaved] = useState(subscription.spendCapCents);
  const [value, setValue] = useState(saved === null ? "" : String(saved / 100));
  const [status, setStatus] = useState<{ kind: "idle" | "saving" | "saved" } | { kind: "error"; error: string }>({
    kind: "idle",
  });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const cents = parseSpendCap(value);
    if (cents === "invalid") {
      setStatus({ kind: "error", error: "Enter an amount in dollars, up to $10,000, or leave it blank for no cap." });
      return;
    }
    setStatus({ kind: "saving" });
    try {
      const res = await api.setSpendCap(cents);
      setSaved(res.spendCapCents);
      setStatus({ kind: "saved" });
    } catch (err) {
      if (isAuthRedirect(err)) return;
      setStatus({ kind: "error", error: err instanceof Error ? err.message : "Could not save the spend cap" });
    }
  }

  return (
    <section>
      <Eyebrow className="block">Monthly spend cap</Eyebrow>
      <form className="mt-3 rounded-xl bg-elevated p-6" onSubmit={(e) => void save(e)}>
        <p className="text-sm text-default">
          {saved === null
            ? "No cap: every report past your allowance is billed."
            : subscription.period === "annual"
              ? `Overage stops being billed at ${formatUsd(saved * 12)} over your billing year (${formatUsd(saved)} a month). Reports past it are still saved.`
              : `Overage stops being billed at ${formatUsd(saved)} a month. Reports past it are still saved.`}
        </p>
        <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
          <label className="flex flex-col gap-1 text-sm text-muted">
            Cap on extra reports, in USD a month.
            <Input
              inputMode="decimal"
              value={value}
              placeholder="No cap"
              onChange={(e) => setValue(e.target.value)}
              className="w-40"
            />
          </label>
          <Button type="submit" variant="secondary" disabled={status.kind === "saving"}>
            {status.kind === "saving" ? "Saving…" : "Save cap"}
          </Button>
        </div>
        {status.kind === "saved" && (
          <p role="status" className="mt-3 text-sm text-muted">
            Saved.
          </p>
        )}
        {status.kind === "error" && (
          <p role="alert" className="mt-3 text-sm text-error">
            {status.error}
          </p>
        )}
      </form>
    </section>
  );
}

export function Billing() {
  const { data: session } = useSession();
  const email = session?.user?.email ?? null;
  const navigate = useNavigate();
  const portal = useBillingPortal();
  const [params] = useSearchParams();
  const requestedPlan = params.get("plan");
  const [page, dispatch] = useReducer(billingReducer, null, () => {
    // Marketing deep-links here as /billing?plan=pro&period=annual. Honouring
    // the period means someone who clicked an annual price sees that same
    // price here rather than the monthly one, which would read as a bait and
    // switch.
    const requested = params.get("period");
    const period: BillingPeriod = isPeriod(requested) ? requested : "monthly";
    // The plan they picked on the marketing page, if this is that arrival and
    // we have not already acted on it.
    const plan = PLAN_OPTIONS.find((p) => p.id === requestedPlan);
    let pending: PlanId | null = null;
    try {
      if (plan && !sessionStorage.getItem(autoStartKey(plan.id, period))) pending = plan.id;
    } catch {
      // Storage disabled: skip the auto-start rather than risk the loop.
    }
    return initialBilling(period, pending);
  });
  const { period, checkout } = page;

  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Once per visit, whatever re-renders or remounts come after.
  const autoFired = useRef(false);
  // Back from Dodo into the cached page: it was left mid-checkout.
  usePageRestore(() => dispatch({ type: "restored" }));

  const attempt = page.load.kind === "ready" ? null : page.load.attempt;
  useEffect(() => {
    if (attempt === null) return;
    let cancelled = false;
    api
      .getBillingState()
      .then((state) => {
        if (!cancelled) dispatch({ type: "loaded", state });
      })
      .catch((e: Error) => {
        if (!cancelled && !isAuthRedirect(e)) dispatch({ type: "loadFailed", error: e.message });
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  // They already chose a plan on the marketing page, and (if they were signed
  // out) just came back through sign-in to get here. Asking them to pick the
  // same plan a second time is the dead end this flow used to have, so take
  // them straight to checkout.
  const due = autoStartDue(page);
  const duePlan = due?.plan;
  const duePeriod = due?.period;
  useEffect(() => {
    if (!duePlan || !duePeriod || autoFired.current) return;
    autoFired.current = true;
    try {
      // Dodo's cancel_url brings the browser back to this same URL; this is
      // what stops it bouncing them straight back out.
      sessionStorage.setItem(autoStartKey(duePlan, duePeriod), "1");
    } catch {
      dispatch({ type: "skipAuto" });
      return;
    }
    void runCheckout(dispatch, () => mounted.current, duePlan, duePeriod, true);
  }, [duePlan, duePeriod]);

  function choose(plan: PlanOption) {
    if (checkout.kind !== "idle") return;
    void runCheckout(dispatch, () => mounted.current, plan.id, period, false);
  }

  const starting = checkout.kind === "starting" ? checkout.plan : null;
  const error = checkout.kind === "idle" ? checkout.error : null;
  const autoPlan = PLAN_OPTIONS.find(
    (p) => p.id === (due?.plan ?? (checkout.kind === "starting" && checkout.auto ? checkout.plan : null)),
  );

  if (page.load.kind === "failed") {
    return (
      <BillingShell email={email} showProjects={false}>
        <main id="main-content" tabIndex={-1} className="grid flex-1 place-items-center px-6 focus-ring-none">
          <div className="w-full max-w-md text-center">
            <p role="alert" className="text-sm text-error">
              Couldn&rsquo;t check your subscription: {page.load.error}
            </p>
            <Button className="mt-6" variant="secondary" onClick={() => dispatch({ type: "retry" })}>
              Try again
            </Button>
          </div>
        </main>
      </BillingShell>
    );
  }

  if (page.load.kind === "loading") {
    return (
      <BillingShell email={email} showProjects={false}>
        <main id="main-content" tabIndex={-1} className="grid flex-1 place-items-center px-6 focus-ring-none">
          <Loading />
        </main>
      </BillingShell>
    );
  }

  const state = page.load.state;

  const paid = hasPaidAccess(state);

  // Checkout is on its way; showing the plan grid underneath would invite a
  // second click on a plan they already chose.
  if (autoPlan && !paid && !state.coveredByTeam) {
    return (
      <BillingShell email={email} showProjects={false}>
        <main id="main-content" tabIndex={-1} className="grid flex-1 place-items-center px-6 focus-ring-none">
          <p role="status" className="text-center text-sm text-muted">
            Taking you to checkout for {autoPlan.name}&hellip;
          </p>
        </main>
      </BillingShell>
    );
  }

  // Paying subscriber: their plan, the billing portal and this period's usage.
  if (state.subscription?.hasAccess) {
    return (
      <BillingShell email={email} showProjects={state.hasAccess}>
        <ActiveBilling
          subscription={state.subscription}
          onStateUpdated={(nextState) => dispatch({ type: "loaded", state: nextState })}
        />
      </BillingShell>
    );
  }

  // Covered by a team owner's plan: nothing for them to buy here.
  if (state.coveredByTeam) {
    return (
      <BillingShell email={email} showProjects={state.hasAccess}>
        <main id="main-content" tabIndex={-1} className="grid flex-1 place-items-center px-6 focus-ring-none">
          <div className="w-full max-w-md text-center">
            <h1 className="text-lg font-bold tracking-tight text-emphasis">Covered by your team</h1>
            <p className="mt-2 text-sm text-muted">
              Your access comes with your team&rsquo;s subscription. Only team owners manage billing.
            </p>
            <Button className="mt-6" onClick={() => navigate("/")}>
              Back to your projects
            </Button>
          </div>
        </main>
      </BillingShell>
    );
  }

  // Exempt account: offer the way back rather than inviting a subscription.
  if (paid) {
    const summary = accessSummary(state);
    return (
      <BillingShell email={email} showProjects={state.hasAccess}>
        <main id="main-content" tabIndex={-1} className="grid flex-1 place-items-center px-6 focus-ring-none">
          <div className="w-full max-w-md text-center">
            <h1 className="text-lg font-bold tracking-tight text-emphasis">{summary.heading}</h1>
            <p className="mt-2 text-sm text-muted">{summary.description}</p>
            <Button className="mt-6" onClick={() => navigate("/")}>
              Back to your projects
            </Button>
          </div>
        </main>
      </BillingShell>
    );
  }

  const lapsedSub = state.subscription && !state.subscription.hasAccess ? state.subscription : null;
  const activeTrial = state.trial?.status === "active" ? state.trial : null;
  const expiredTrial = state.trial?.status === "expired" ? state.trial : null;

  const headline = activeTrial
    ? "Choose your plan"
    : expiredTrial
      ? `Your ${expiredTrial.totalDays}-day free trial has ended`
      : lapsedSub
        ? lapsedHeading(lapsedSub.status)
        : "Choose a plan";

  const subtitle = activeTrial
    ? `You have ${activeTrial.daysRemaining} ${activeTrial.daysRemaining === 1 ? "day" : "days"} left in your free trial. Upgrade anytime to keep your dashboard running without interruption.`
    : expiredTrial
      ? "Choose a plan to pick up where you left off. Your projects and feedback reports are untouched, and incoming widget reports are still being saved."
      : lapsedSub
        ? subscriptionStatusMessage(lapsedSub.status)
        : planPitchCopy();

  return (
    <BillingShell email={email} showProjects={state.hasAccess}>
      <main id="main-content" tabIndex={-1} className="flex-1 px-6 py-16 focus-ring-none">
        <div className="mx-auto max-w-3xl">
          <div className="text-center">
            <h1 className="text-2xl font-bold tracking-tight text-emphasis">{headline}</h1>
            <p className="mx-auto mt-3 max-w-lg text-sm text-muted">
              {subtitle} Cancel anytime. We never drop your users&rsquo; feedback to enforce a limit.
            </p>
            {activeTrial && (
              <div className="mt-4">
                <Button variant="link" size="sm" onClick={() => navigate("/")}>
                  Back to your projects
                </Button>
              </div>
            )}
            {lapsedSub?.status === "on_hold" && (
              <div className="mt-6 flex flex-col items-center gap-2">
                <Button disabled={portal.busy} onClick={() => void portal.open()}>
                  <span>{portal.busy ? "Opening portal…" : "Update payment method"}</span>
                  <ExternalLink aria-hidden="true" />
                </Button>
                {portal.error && (
                  <p role="alert" className="text-sm text-error">
                    {portal.error}
                  </p>
                )}
                <p className="text-xs text-muted">
                  Opens the Dodo Payments portal to fix your card and resume your plan, or start a new subscription
                  below.
                </p>
              </div>
            )}
          </div>

          <div className="mt-8 flex flex-col items-center gap-3">
            <BillingPeriodToggle period={period} onChange={(next) => dispatch({ type: "period", period: next })} />
          </div>

          <div className="mt-8 grid gap-5 md:grid-cols-3">
            {PLAN_OPTIONS.map((plan) => (
              <div key={plan.id} className="flex flex-col rounded-2xl bg-elevated p-6">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="text-sm font-bold text-emphasis">{plan.name}</h2>
                  {/* Only a choice between plans has a most popular one. */}
                  {plan.featured && PLAN_OPTIONS.length > 1 && <span className="text-xs text-muted">Most popular</span>}
                </div>
                <p className="mt-1 text-sm text-muted">{plan.tagline}</p>

                <div className="mt-5 flex items-end gap-1.5">
                  <span className="text-2xl font-bold tracking-tight text-emphasis">
                    {formatUsd(displayPriceCents(plan, period))}
                  </span>
                  <span className="mb-1 text-sm text-muted">
                    / month,{" "}
                    {period === "annual"
                      ? `${formatUsd(plan.annualCents)} billed yearly, save ${annualSavingsPercent(plan)}%`
                      : "billed monthly"}
                  </span>
                </div>

                <Button
                  className="mt-5 w-full"
                  // The primary one is what they clicked on the marketing page if
                  // there was one, otherwise the featured plan (unless on_hold
                  // already has "Update payment method" as the primary action).
                  variant={
                    lapsedSub?.status === "on_hold"
                      ? "secondary"
                      : (requestedPlan ? plan.id === requestedPlan : plan.featured)
                        ? "default"
                        : "secondary"
                  }
                  disabled={starting !== null}
                  onClick={() => choose(plan)}
                >
                  {starting === plan.id ? "Opening checkout…" : `Choose ${plan.name}`}
                </Button>

                <ul className="mt-5 space-y-2">
                  {planHighlights(plan).map((f) => (
                    <li key={f} className="text-sm text-emphasis">
                      {f}
                    </li>
                  ))}
                  {plan.comingSoon.map((f) => (
                    <li key={f} className="text-sm text-muted">
                      {f} (coming soon)
                    </li>
                  ))}
                </ul>
                <ul className="mt-5 space-y-2">
                  {plan.features.map((f) => (
                    <li key={f} className="text-sm text-default">
                      {f}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>

          {error && (
            <p role="alert" className="mt-6 text-center text-sm text-error">
              {error}
            </p>
          )}
        </div>
      </main>
    </BillingShell>
  );
}
