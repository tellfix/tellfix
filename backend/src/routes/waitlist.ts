import { Hono, type Context } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";

import { earlyAccessReservedEmail } from "../email/templates/early-access.ts";
import { clientIp, createRateLimit, type RateLimit } from "../lib/rate-limit.ts";
import { requireModule } from "../store/modules.ts";
import type { AppEnv } from "../types.ts";

// Trim + lowercase BEFORE validating so " Foo@Bar.com " normalizes rather than
// failing z.email() on the surrounding whitespace. parsed.data.email is the
// canonical form used as the unique key.
const bodySchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
});

// A basic bot/spam speed bump for this public, email-triggering endpoint -
// Cloudflare Turnstile is the real defense and the intended follow-up.
const RATE_LIMIT = 5;
const RATE_WINDOW_MS = 60_000;

/** The marketing site's early-access signup. One per app, each with its own
 *  rate limit. Mounted with the waitlist module. */
export function createWaitlistRoute(marketingOrigins: readonly string[]) {
  const limit = createRateLimit(RATE_LIMIT, RATE_WINDOW_MS);
  return (
    new Hono<AppEnv>()
      // Public: called cross-origin from the marketing site, no cookies. Only
      // the configured marketing origins may POST here.
      .use("*", cors({ origin: [...marketingOrigins], credentials: false }))
      .post("/", (c) => signUp(c, limit))
  );
}

async function signUp(c: Context<AppEnv>, limit: RateLimit) {
  if (limit.limited(clientIp(c), Date.now())) {
    return c.json({ error: "Too many requests" }, 429);
  }

  const parsed = bodySchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return c.json({ error: "Invalid email" }, 400);
  const email = parsed.data.email;

  const { store, emailer, options } = c.get("deps");
  const waitlist = requireModule(store, "waitlist");

  // Idempotent capture: a re-submitted email is a no-op (null).
  const row = await waitlist.add(email, "marketing");

  if (!row) return c.json({ ok: true, alreadyRegistered: true });

  // New signup: send the confirmation (best-effort, tracked). A send failure
  // must never lose the signup or 500 the request.
  const tmpl = earlyAccessReservedEmail();
  try {
    await emailer.send({
      to: email,
      subject: tmpl.subject,
      html: tmpl.html,
      text: tmpl.text,
      ...(options.replyTo ? { replyTo: options.replyTo } : {}),
    });
    await waitlist.setEmailStatus(row.id, { status: "sent" });
  } catch (err) {
    console.error("[waitlist] confirmation email failed:", err);
    await waitlist
      .setEmailStatus(row.id, {
        status: "failed",
        error: err instanceof Error ? err.message : String(err),
      })
      .catch((dbErr: unknown) => {
        console.error("[waitlist] failed to record email failure:", dbErr);
      });
  }

  return c.json({ ok: true }, 201);
}
