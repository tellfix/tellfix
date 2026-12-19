import { Hono, type Context } from "hono";

import { verifyUnsubscribeToken } from "../lib/lifecycle-emails.ts";
import type { AppEnv } from "../types.ts";

// Public one-click unsubscribe endpoint for automated reporter emails.
// Supports both GET (browser link click) and POST (RFC 8058 List-Unsubscribe-Post).
export const unsubscribeRoute = new Hono<AppEnv>()
  .get("/:token", (c) => handleUnsubscribe(c, false))
  .post("/:token", (c) => handleUnsubscribe(c, true));

async function handleUnsubscribe(c: Context<AppEnv>, isPost: boolean): Promise<Response> {
  const { store, options } = c.get("deps");
  const token = c.req.param("token");
  const verified = token ? verifyUnsubscribeToken(token, options.secret) : null;
  if (!verified) {
    return isPost
      ? c.json({ error: "Invalid unsubscribe link" }, 400)
      : c.html(page("Invalid link", "This unsubscribe link is invalid or malformed."), 400);
  }
  await store.projects.unsubscribeEmail(verified.projectId, verified.email);
  if (isPost) return c.json({ ok: true });
  return c.html(
    page(
      "Unsubscribed",
      `You will no longer receive automated report updates at ${escapeHtml(verified.email)} for this project.`,
    ),
  );
}

function page(title: string, message: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title} - Tellfix</title>
  </head>
  <body style="margin:0;padding:40px 16px;background:#0a0a0a;color:#fafafa;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <main style="max-width:440px;margin:0 auto;background:#111111;border:1px solid #262626;border-radius:16px;padding:32px;">
      <h1 style="margin:0 0 12px;font-size:20px;font-weight:600;color:#fafafa;">${title}</h1>
      <p style="margin:0;font-size:15px;line-height:1.6;color:#a3a3a3;">${message}</p>
    </main>
  </body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
