// Sent to a subscriber when their reports this billing period reach 80% and
// then 100% of what their plan includes. Same shape as the other templates.
// Nothing here is typed by a person except the plan name, which comes from the
// catalogue, so only the url is escaped.

import type { RenderedEmail } from "./early-access.ts";

interface UsageAlertEmailInput {
  /** 80 or 100. */
  threshold: number;
  planName: string;
  used: number;
  included: number;
  /** "$0.05". */
  overagePrice: string;
  /** "$20", or null when no spend cap is set. */
  spendCap: string | null;
  /** The dashboard's billing page. */
  url: string;
}

export function usageAlertEmail(input: UsageAlertEmailInput): RenderedEmail {
  const { threshold, planName, used, included, overagePrice, spendCap, url } = input;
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
    ? `Your monthly spend cap is ${spendCap}: once overage reaches it, reports are still saved but no longer billed.`
    : "You can set a monthly spend cap, or move to a plan with more reports, on the billing page.";

  const text = [lead, "", next, cap, "", url].join("\n");

  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#0a0a0a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0a0a0a;padding:40px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#111111;border:1px solid #262626;border-radius:16px;padding:32px;">
            <tr>
              <td>
                <h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;color:#fafafa;letter-spacing:-0.02em;">
                  ${subject}
                </h1>
                <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#a3a3a3;">${lead}</p>
                <p style="margin:0 0 12px;font-size:15px;line-height:1.6;color:#a3a3a3;">${next}</p>
                <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#a3a3a3;">${cap}</p>
                <table role="presentation" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="border-radius:10px;background:#fafafa;">
                      <a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 24px;font-size:15px;font-weight:600;color:#0a0a0a;text-decoration:none;border-radius:10px;">
                        Open billing
                      </a>
                    </td>
                  </tr>
                </table>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, html, text };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
