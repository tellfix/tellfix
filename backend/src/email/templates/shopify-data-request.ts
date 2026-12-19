import type { RenderedEmail } from "./early-access.ts";

// Sent to the Tellfix Account a Shopify store is connected to when Shopify
// forwards a customer's request for their data (customers/data_request). The
// merchant answers the customer; this tells them what Tellfix holds and where
// to find it. Inline styles only (email clients strip <style>/external CSS).

export interface ShopifyDataRequest {
  shop: string;
  projectName: string;
  /** Where the project's reports are, on the dashboard. */
  reportsUrl: string;
  customerId: string;
  customerEmail: string | null;
  /** How many of the project's reports carry this customer's id or email. */
  reports: number;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function shopifyDataRequestEmail(req: ShopifyDataRequest): RenderedEmail {
  const who = req.customerEmail ? `${req.customerEmail} (customer ${req.customerId})` : `customer ${req.customerId}`;
  const found =
    req.reports === 0
      ? `None of the reports in ${req.projectName} carry this customer's id or email.`
      : req.reports === 1
        ? `1 report in ${req.projectName} carries this customer's id or email.`
        : `${req.reports} reports in ${req.projectName} carry this customer's id or email.`;
  const search = req.customerEmail ?? req.customerId;
  const subject = `Data request from a customer of ${req.shop}`;

  const text = [
    `Shopify forwarded a request from ${who} of ${req.shop} for the data apps hold about them.`,
    "",
    found,
    `Search for "${search}" in the project's reports to see them: ${req.reportsUrl}`,
    "",
    "Reports only carry a customer's name and email when the app embed's",
    "\"Send the customer's name and email\" setting is on. A customer may also",
    "have typed details into a report, or shown them in its screenshot.",
    "",
    "Answering the customer is up to you, as the store's owner. Tellfix keeps",
    "nothing else about your customers.",
  ].join("\n");

  const p = (body: string) => `<p style="margin:16px 0 0 0;font-size:15px;line-height:1.6;color:#c4c4c4;">${body}</p>`;
  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:0;background:#0a0a0a;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#0a0a0a;padding:40px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#111111;border:1px solid #262626;border-radius:16px;overflow:hidden;">
            <tr>
              <td style="padding:36px;">
                <p style="margin:0;font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:#a1a1a1;">Tellfix</p>
                <h1 style="margin:16px 0 0 0;font-size:22px;line-height:1.3;color:#fafafa;font-weight:600;">A customer asked for their data</h1>
                ${p(`Shopify forwarded a request from ${escapeHtml(who)} of ${escapeHtml(req.shop)} for the data apps hold about them.`)}
                ${p(escapeHtml(found))}
                ${p(`Search for &ldquo;${escapeHtml(search)}&rdquo; in <a href="${escapeHtml(req.reportsUrl)}" style="color:#fafafa;">the project&rsquo;s reports</a> to see them.`)}
                ${p("Reports only carry a customer&rsquo;s name and email when the app embed&rsquo;s &ldquo;Send the customer&rsquo;s name and email&rdquo; setting is on. A customer may also have typed details into a report, or shown them in its screenshot.")}
                ${p("Answering the customer is up to you, as the store&rsquo;s owner. Tellfix keeps nothing else about your customers.")}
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
