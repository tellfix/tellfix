import type { CreatedApiToken } from "@tellfix/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";

import { hashToken, newToken, parseUserCode } from "../auth/tokens.ts";
import { toApiToken, toDeviceGrant } from "../lib/serialize.ts";
import { sessionOnly } from "../middleware/apiAuth.ts";
import { requireModule } from "../store/modules.ts";
import { grantOpen } from "../store/token-rules.ts";
import type { AppEnv } from "../types.ts";

// The dashboard's side of API tokens: answering a CLI login, and listing,
// making and revoking tokens. All of it behind `sessionOnly`: these routes
// hand out access, so a token cannot use them (middleware/apiAuth.ts).

const decisionSchema = z.object({ decision: z.enum(["approve", "deny"]) });

const DAY_MS = 24 * 60 * 60_000;

const createSchema = z.object({
  name: z.string().trim().min(1).max(100),
  // Days until it expires; null for never. Left out, 90.
  expiresInDays: z.number().int().min(1).max(366).nullable().default(90),
});

function uid(c: Context<AppEnv>): string | undefined {
  return c.get("authUser").token?.sub;
}

/** /api/cli: a CLI login as the person answering it sees it. The user code
 *  is what proves they have the terminal in front of them, so a wrong or
 *  spent one is a plain 404. */
export const cliRoute = new Hono<AppEnv>()
  .use(sessionOnly)
  .get("/grants/:code", async (c) => {
    const code = parseUserCode(c.req.param("code"));
    const grant = code && (await requireModule(c.get("store"), "tokens").grantByUserCode(code));
    if (!grant || grant.expiresAt <= new Date()) return c.json({ error: "Not found" }, 404);
    return c.json(toDeviceGrant(grant));
  })
  .post("/grants/:code", async (c) => {
    const userId = uid(c);
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    const parsed = decisionSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "decision must be approve or deny" }, 400);
    const code = parseUserCode(c.req.param("code"));
    if (!code) return c.json({ error: "Not found" }, 404);

    const tokens = requireModule(c.get("store"), "tokens");
    const now = new Date();
    const decided = await tokens.decideGrant(
      code,
      parsed.data.decision === "approve" ? { status: "approved", userId } : { status: "denied" },
      now,
    );
    if (decided) return c.json(toDeviceGrant(decided));
    // Nothing to answer: no such login, one that ran out, or one already
    // answered, which the page shows rather than a bare failure.
    const grant = await tokens.grantByUserCode(code);
    if (!grant || grant.expiresAt <= now) return c.json({ error: "Not found" }, 404);
    if (grantOpen(grant, now)) return c.json({ error: "Could not answer the login: try again" }, 503);
    return c.json({ error: "This login was already answered", code: "already_answered" }, 409);
  });

/** /api/tokens: the caller's own tokens. */
export const tokensRoute = new Hono<AppEnv>()
  .use(sessionOnly)
  .get("/", async (c) => {
    const userId = uid(c);
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    const rows = await requireModule(c.get("store"), "tokens").listForUser(userId);
    return c.json(rows.map(toApiToken));
  })
  .post("/", async (c) => {
    const userId = uid(c);
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    const parsed = createSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid input", issues: parsed.error.issues }, 400);
    const { name, expiresInDays } = parsed.data;

    const token = newToken();
    const row = await requireModule(c.get("store"), "tokens").create({
      userId,
      kind: "personal",
      name,
      tokenHash: await hashToken(token),
      expiresAt: expiresInDays === null ? null : new Date(Date.now() + expiresInDays * DAY_MS),
    });
    c.header("Cache-Control", "no-store");
    return c.json<CreatedApiToken>({ ...toApiToken(row), token }, 201);
  })
  .delete("/:id", async (c) => {
    const userId = uid(c);
    if (!userId) return c.json({ error: "Unauthorized" }, 401);
    const gone = await requireModule(c.get("store"), "tokens").revoke(userId, c.req.param("id"));
    return gone ? c.json({ ok: true }) : c.json({ error: "Not found" }, 404);
  });
