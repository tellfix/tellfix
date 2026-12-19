import { Hono, type Context } from "hono";

import { escapeHtml } from "../email/templates/layout.ts";
import { verifyUnsubscribeToken } from "../lib/lifecycle-emails.ts";
import type { AppEnv } from "../types.ts";

// Public unsubscribe links for automated reporter emails: no sign-in, the
// signed token says who and for which project. GET only asks: mail scanners
// (Outlook Safe Links, corporate gateways) open every link in a message, and
// must not unsubscribe anyone by doing so. The page's button POSTs, as does a
// mail client's RFC 8058 one-click unsubscribe.
export const unsubscribeRoute = new Hono<AppEnv>()
  .get("/:token", (c) => {
    const verified = verifiedToken(c);
    if (!verified) return invalid(c);
    return c.html(
      page(
        "Unsubscribe?",
        `Stop automated report updates to ${escapeHtml(verified.email)} for this project.`,
        `<form method="post" style="margin:20px 0 0;">
        <button type="submit" style="padding:10px 20px;font-size:14px;font-weight:600;color:#0a0a0a;background:#fafafa;border:0;border-radius:10px;cursor:pointer;">Unsubscribe</button>
      </form>`,
      ),
    );
  })
  .post("/:token", async (c) => {
    const verified = verifiedToken(c);
    if (!verified) return invalid(c);
    await c.get("deps").store.projects.unsubscribeEmail(verified.projectId, verified.email);
    return c.html(
      page(
        "Unsubscribed",
        `You will no longer receive automated report updates at ${escapeHtml(verified.email)} for this project.`,
      ),
    );
  });

function verifiedToken(c: Context<AppEnv>) {
  const token = c.req.param("token");
  return token ? verifyUnsubscribeToken(token, c.get("deps").options.secret) : null;
}

function invalid(c: Context<AppEnv>) {
  return c.html(page("Invalid link", "This unsubscribe link is invalid or malformed."), 400);
}

/** `message` and `extra` are trusted HTML: escape any user value first. */
function page(title: string, message: string, extra = ""): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>${escapeHtml(title)} - Tellfix</title>
  </head>
  <body style="margin:0;padding:40px 16px;background:#0a0a0a;color:#fafafa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <main style="max-width:440px;margin:0 auto;background:#111111;border:1px solid #262626;border-radius:16px;padding:32px;">
      <h1 style="margin:0 0 12px;font-size:20px;font-weight:600;color:#fafafa;">${escapeHtml(title)}</h1>
      <p style="margin:0;font-size:15px;line-height:1.6;color:#a3a3a3;">${message}</p>
      ${extra}
    </main>
  </body>
</html>`;
}
