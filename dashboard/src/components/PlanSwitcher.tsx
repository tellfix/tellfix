import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { BillingPeriod, BillingState, Subscription } from "@tellfix/shared";

import { BillingPeriodToggle } from "./BillingPeriodToggle";
import { Eyebrow } from "./Eyebrow";
import { Button } from "./ui/button";
import { api, isAuthRedirect, type PlanCharge } from "../lib/api";
import { planPriceLabel } from "../lib/billing";
import { planChangeCharge, planChangeEffects, planDisplayName } from "../lib/billing-copy";
import {
  PLAN_OPTIONS,
  annualSavingsPercent,
  displayPriceCents,
  formatUsd,
  planHighlights,
  projectsLabel,
  reportsPerPeriod,
  type PlanOption,
} from "../lib/plans";

// Dodo takes the request at once, but the plan only changes when its webhook
// reaches us, after the charge. The page waits for our own record to say so,
// as BillingReturn does after a checkout.
const POLL_INTERVAL_MS = 2_000;
const GIVE_UP_AFTER_MS = 60_000;

interface Target {
  plan: PlanOption;
  period: BillingPeriod;
}

type Step =
  | { kind: "choosing"; note: string | null }
  | { kind: "confirming"; target: Target; charge: PlanCharge | null; error: string | null; sending: boolean }
  | { kind: "waiting"; target: Target };

export interface PlanSwitcherHandle {
  /** Opens the confirmation for `plan`, in the period being paid for now. */
  choose: (plan: PlanOption) => void;
}

function nameOf({ plan, period }: Target): string {
  return `${plan.name} (${periodName(period)})`;
}

function periodName(period: BillingPeriod): string {
  return period === "annual" ? "Annual" : "Monthly";
}

/** Moves a paying Account to another tier or billing period. */
export function PlanSwitcher({
  subscription,
  onStateUpdated,
  ref,
}: {
  subscription: Subscription;
  onStateUpdated: (state: BillingState) => void;
  ref?: Ref<PlanSwitcherHandle>;
}) {
  const [period, setPeriod] = useState<BillingPeriod>(subscription.period);
  const [step, setStep] = useState<Step>({ kind: "choosing", note: null });
  const section = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const chosenFrom = useRef<Element | null>(null);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const target = step.kind === "confirming" ? step.target : null;
  const priced = step.kind === "confirming" && (step.charge !== null || step.error !== null);

  // On a phone the confirmation opens above the card that was tapped, off
  // screen: moving focus to it also brings it into view.
  useEffect(() => {
    if (target) heading.current?.focus();
  }, [target]);

  useEffect(() => {
    if (!target || priced) return;
    let cancelled = false;
    const settle = (result: { charge: PlanCharge } | { error: string }) => {
      if (cancelled) return;
      setStep((s) => (s.kind === "confirming" && s.target === target ? { ...s, ...result } : s));
    };
    api
      .previewPlanChange(target.plan.id, target.period)
      .then(({ charge }) => settle({ charge }))
      .catch((e: unknown) => {
        if (!isAuthRedirect(e)) settle({ error: e instanceof Error ? e.message : "Could not work out the price" });
      });
    return () => {
      cancelled = true;
    };
  }, [target, priced]);

  const awaited = step.kind === "waiting" ? step.target : null;
  // In a ref, so a parent's new callback doesn't restart the wait.
  const report = useRef(onStateUpdated);
  useEffect(() => {
    report.current = onStateUpdated;
  });
  useEffect(() => {
    if (!awaited) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    async function poll(to: Target) {
      try {
        const state = await api.getBillingState();
        if (cancelled) return;
        const now = state.subscription;
        const changed = now?.plan === to.plan.id && now.period === to.period;
        if (changed) setStep({ kind: "choosing", note: `You're now on ${nameOf(to)}.` });
        // No access any more is news too: the page shows what to do about it.
        if (changed || !now?.hasAccess) {
          report.current(state);
          return;
        }
      } catch (e) {
        if (cancelled || isAuthRedirect(e)) return;
        // Keep waiting: one failed read says nothing about the change.
      }
      if (Date.now() - startedAt > GIVE_UP_AFTER_MS) {
        setStep({
          kind: "choosing",
          note: `Your move to ${nameOf(to)} isn't confirmed yet. Your plan stays as it is until the payment goes through. Reload in a few minutes, or check your card in the billing portal.`,
        });
        return;
      }
      timer = setTimeout(() => void poll(to), POLL_INTERVAL_MS);
    }
    void poll(awaited);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [awaited]);

  function choose(plan: PlanOption, period: BillingPeriod) {
    if (step.kind === "waiting" || (step.kind === "confirming" && step.sending)) return;
    chosenFrom.current = document.activeElement;
    setPeriod(period);
    setStep({ kind: "confirming", target: { plan, period }, charge: null, error: null, sending: false });
  }
  useImperativeHandle(ref, () => ({ choose: (plan) => choose(plan, subscription.period) }));

  function cancel() {
    setStep({ kind: "choosing", note: null });
    if (chosenFrom.current instanceof HTMLElement) chosenFrom.current.focus();
  }

  async function confirm() {
    if (step.kind !== "confirming" || !step.charge || step.sending) return;
    setStep({ ...step, sending: true });
    try {
      await api.changePlan(step.target.plan.id, step.target.period);
      if (!mounted.current) return;
      setStep({ kind: "waiting", target: step.target });
      section.current?.focus();
    } catch (e) {
      if (isAuthRedirect(e) || !mounted.current) return;
      // Without the price: choosing again asks for a fresh one.
      const error = e instanceof Error ? e.message : "Could not change plan";
      setStep({ ...step, charge: null, error, sending: false });
    }
  }

  const busy = step.kind === "waiting" || (step.kind === "confirming" && step.sending);

  return (
    <section ref={section} tabIndex={-1} aria-label="Change plan" className="focus-ring-none">
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Eyebrow as="h2" className="block">
          Change plan
        </Eyebrow>
        <BillingPeriodToggle
          period={period}
          disabled={busy}
          onChange={(next) => {
            setPeriod(next);
            setStep({ kind: "choosing", note: null });
          }}
        />
      </div>

      {step.kind === "confirming" && (
        <div className="mt-4 rounded-xl bg-elevated p-6">
          <h3 ref={heading} tabIndex={-1} className="text-sm font-bold text-emphasis focus-ring-none">
            Move to {nameOf(step.target)}?
          </h3>
          <p className="mt-2 text-sm text-default">
            From {planDisplayName(subscription.plan)} ({periodName(subscription.period)}) to{" "}
            {planPriceLabel(step.target.plan.id, step.target.period)}, with{" "}
            {projectsLabel(step.target.plan).toLowerCase()} and{" "}
            {reportsPerPeriod(step.target.plan, step.target.period).toLocaleString("en-US")} tickets a{" "}
            {step.target.period === "annual" ? "year" : "month"}.
          </p>
          <ul className="mt-2 space-y-1">
            {planChangeEffects(subscription, step.target.plan).map((effect) => (
              <li key={effect} className="text-sm text-default">
                {effect}
              </li>
            ))}
          </ul>
          {step.error ? (
            <p role="alert" className="mt-4 text-sm text-error">
              {step.error}
            </p>
          ) : (
            <p role="status" className="mt-4 text-sm text-emphasis tabular-nums">
              {step.charge ? planChangeCharge(step.charge) : "Working out what is due now…"}
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-3">
            {step.error ? (
              <Button onClick={() => setStep({ ...step, error: null })}>Check again</Button>
            ) : (
              <Button disabled={!step.charge || step.sending} onClick={() => void confirm()}>
                {step.sending ? "Requesting…" : "Confirm change"}
              </Button>
            )}
            <Button variant="secondary" disabled={step.sending} onClick={cancel}>
              Cancel
            </Button>
          </div>
        </div>
      )}

      {step.kind === "waiting" && (
        <p role="status" className="mt-4 text-sm text-default">
          Moving you to {nameOf(step.target)}. This usually takes a few seconds.
        </p>
      )}
      {step.kind === "choosing" && step.note && (
        <p role="status" className="mt-4 text-sm text-default">
          {step.note}
        </p>
      )}

      <div className="mt-4 grid gap-5 md:grid-cols-3">
        {PLAN_OPTIONS.map((plan) => {
          const sameTier = subscription.plan === plan.id;
          const current = sameTier && subscription.period === period;
          return (
            <div key={plan.id} className="flex flex-col rounded-2xl bg-elevated p-6">
              <h3 className="text-sm font-bold text-emphasis">{plan.name}</h3>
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
                variant="secondary"
                disabled={current || busy}
                onClick={() => choose(plan, period)}
              >
                {current ? "Current plan" : sameTier ? `Switch to ${periodName(period)}` : `Move to ${plan.name}`}
              </Button>

              <ul className="mt-5 space-y-2">
                {planHighlights(plan).map((f) => (
                  <li key={f} className="text-sm text-emphasis">
                    {f}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}
