// Sent to a Team's owners and admins when one of its webhooks keeps failing:
// at most once a day per endpoint, and once more when Tellfix pauses it
// (integrations/webhook-health.ts). Same shape as the other templates.
//
// The project's name and the receiver's error come from people and from the
// receiver, so they are escaped before they go into the html. Only the URL's
// host is named: the full URL can be as good as a key to the automation.

import type { RenderedEmail } from "./early-access.ts";

interface WebhookFailingEmailInput {
  projectName: string;
  /** The endpoint's host, e.g. hooks.zapier.com. */
  host: string;
  /** Events in a row (new reports and status changes) that failed for good. */
  failures: number;
  /** The last one's error, as the delivery recorded it. */
  lastError: string;
  /** Whether Tellfix has just paused the endpoint. */
  paused: boolean;
  /** The project's settings, where the webhook is. */
  settingsUrl: string;
}

export function webhookFailingEmail(input: WebhookFailingEmailInput): RenderedEmail {
  const { projectName, host, failures, lastError, paused, settingsUrl } = input;
  const events = failures === 1 ? "1 event" : `${failures} events in a row`;
  const subject = paused
    ? `Webhook to ${host} paused: deliveries from ${projectName} kept failing`
    : `Webhook to ${host} is failing: ${projectName}`;
  const lead = paused
    ? `Tellfix paused the webhook to ${host} for ${projectName} after ${events} couldn't be delivered. ` +
      "Nothing is sent there until someone presses Resume."
    : `${capitalize(events)} from ${projectName} couldn't be delivered to the webhook at ${host}, ` +
      "after every retry.";
  const next = paused
    ? "Fix the receiver, then press Resume on the webhook in the project's settings. New reports that failed can be sent again from each report with Retry."
    : "Check the receiver (is the Zap, scenario or workflow still on?). A new report that failed can be sent again from the report with Retry. We'll email about this webhook at most once a day.";
  const error = clip(lastError, 300);

  const text = [
    lead,
    "",
    "Last error:",
    error,
    "",
    next,
    settingsUrl,
    "",
    "You're getting this because you're an owner or admin of the project's Team on Tellfix.",
  ].join("\n");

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
                  ${paused ? "Webhook paused" : "Webhook failing"}: ${escapeHtml(host)}
                </h1>
                <p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#a3a3a3;">
                  ${escapeHtml(lead)}
                </p>
                <p style="margin:0 0 4px;font-size:13px;line-height:1.6;color:#737373;">Last error</p>
                <p style="margin:0 0 24px;font-size:13px;line-height:1.6;color:#d4d4d4;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;word-break:break-word;">
                  ${escapeHtml(error)}
                </p>
                <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#a3a3a3;">
                  ${escapeHtml(next)}
                </p>
                <table role="presentation" cellpadding="0" cellspacing="0">
                  <tr>
                    <td style="border-radius:10px;background:#fafafa;">
                      <a href="${escapeHtml(settingsUrl)}" style="display:inline-block;padding:12px 24px;font-size:15px;font-weight:600;color:#0a0a0a;text-decoration:none;border-radius:10px;">
                        Open webhook settings
                      </a>
                    </td>
                  </tr>
                </table>
                <p style="margin:24px 0 0;font-size:13px;line-height:1.6;color:#737373;">
                  You're getting this because you're an owner or admin of the project's Team on Tellfix.
                </p>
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

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
