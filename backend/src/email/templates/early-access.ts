// The confirmation sent when someone signs up for launch updates on the
// marketing site (the early-access list). Returns a subject + html + text triple; the route hands it to the
// active emailer. Inline styles only (email clients strip <style>/external CSS).

import { renderEmailLayout } from "./layout.ts";
import type { RenderedEmail } from "./layout.ts";

export function earlyAccessReservedEmail(): RenderedEmail {
  const subject = "You're on the Tellfix launch list";

  const text = [
    "You're on the list.",
    "",
    "Thanks for signing up for Tellfix launch updates. Tellfix is a feedback",
    "widget for your web app: your users point at what's wrong and say what",
    "happened, and it becomes a ticket in GitHub Issues or Azure DevOps.",
    "",
    "We'll email you when we launch, and now and then when something new",
    "ships. Nothing else.",
    "",
    "To stop these emails, reply to this one.",
    "",
    "Ganesh",
  ].join("\n");

  const html = renderEmailLayout({
    cardVariant: "rows",
    body: `<tr>
              <td style="padding:36px 36px 8px 36px;">
                <p style="margin:0;font-size:13px;letter-spacing:0.08em;text-transform:uppercase;color:#a1a1a1;">Tellfix</p>
                <h1 style="margin:16px 0 0 0;font-size:24px;line-height:1.25;color:#fafafa;font-weight:600;">You&rsquo;re on the list.</h1>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 36px 8px 36px;">
                <p style="margin:0;font-size:15px;line-height:1.6;color:#c4c4c4;">
                  Thanks for signing up for Tellfix launch updates. Tellfix is a feedback widget for your web app: your users point at what&rsquo;s wrong and say what happened, and it becomes a ticket in GitHub Issues or Azure DevOps.
                </p>
                <p style="margin:16px 0 0 0;font-size:15px;line-height:1.6;color:#c4c4c4;">
                  We&rsquo;ll email you when we launch, and now and then when something new ships. Nothing else.
                </p>
                <p style="margin:16px 0 0 0;font-size:15px;line-height:1.6;color:#c4c4c4;">
                  To stop these emails, reply to this one.
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:28px 36px 36px 36px;">
                <p style="margin:0;font-size:14px;line-height:1.6;color:#8f8f8f;">Ganesh</p>
              </td>
            </tr>`,
    footer:
      "You received this because you signed up for launch updates at tellfix.app. If that wasn&rsquo;t you, you can ignore this email.",
  });

  return { subject, html, text };
}
