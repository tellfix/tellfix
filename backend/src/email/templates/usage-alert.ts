// Sent to a subscriber when their reports this billing period reach 80% and
// then 100% of what their plan includes. Inline styles only, in the shared
// layout. Nothing here is typed by a person (the plan name comes from the
// catalogue), and every value is escaped anyway.

import { escapeHtml, renderCtaButton, renderEmailLayout, type RenderedEmail } from "./layout.ts";

interface UsageAlertEmailInput {
  /** 80 or 100. */
  threshold: number;
  planName: string;
  used: number;
  included: number;
  /** "$0.05". */
  overagePrice: string;
  /** The monthly spend cap, "$20", or null when none is set. */
  spendCap: string | null;
  /** On an annual plan the cap is a year's worth (12 months of it, "$240"),
   *  spent over the whole billing year. Null on a monthly plan. */
  annualSpendCap?: string | null;
  /** The dashboard's billing page. */
  url: string;
}

export function usageAlertEmail(input: UsageAlertEmailInput): RenderedEmail {
  const { threshold, planName, used, included, overagePrice, spendCap, annualSpendCap, url } = input;
  const usedLine = `${used.toLocaleString("en-US")} of the ${included.toLocaleString("en-US")} reports your ${planName} plan includes this billing period`;
  const full = threshold >= 100;
  const subject = full
    ? "You've used all the reports your Tellfix plan includes"
    : `You've used ${threshold}% of the reports your Tellfix plan includes`;
  const lead = full ? `Your users have sent ${usedLine}.` : `Your users have sent ${usedLine} (${threshold}%).`;
  const next = full
    ? `Tellfix keeps accepting every report. Each one past the allowance costs ${overagePrice}.`
    : `Nothing changes yet. Past the allowance, each report costs ${overagePrice}, and Tellfix never drops one.`;
  const cap = spendCap
    ? annualSpendCap
      ? `Your spend cap is ${annualSpendCap} over this billing year (${spendCap} a month): once overage reaches it, reports are still saved but no longer billed.`
      : `Your monthly spend cap is ${spendCap}: once overage reaches it, reports are still saved but no longer billed.`
    : "You can set a spend cap, or move to a plan with more reports, on the billing page.";

  const text = [lead, "", next, cap, "", url].join("\n");

  const html = renderEmailLayout({
    body: `<h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:#fafafa;letter-spacing:-0.02em;">
                  ${escapeHtml(subject)}
                </h1>
                <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#a3a3a3;">${escapeHtml(lead)}</p>
                <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#a3a3a3;">${escapeHtml(next)}</p>
                <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#a3a3a3;">${escapeHtml(cap)}</p>
                ${renderCtaButton(url, "Open billing")}`,
  });

  return { subject, html, text };
}
