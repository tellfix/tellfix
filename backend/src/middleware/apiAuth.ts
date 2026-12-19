import { verifyAuth } from "@hono/auth-js";
import type { MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";

import { bearerToken, hashToken } from "../auth/tokens.ts";
import { tokenExpired, tokenUse } from "../store/token-rules.ts";
import type { Store } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

/**
 * The gate in front of /api/*: who is asking. Two ways in, never mixed.
 *
 * A request with `Authorization: Bearer` is an API token's (the CLI, CI, an
 * agent) and is judged by that token alone: a wrong or expired one is a 401
 * even when a session cookie rides along, so a page can't lend its session to
 * a token it was handed. Any other request is the dashboard's and goes
 * through Auth.js's verifyAuth() as before.
 *
 * Either way the handlers past here find the same `authUser`, so they read
 * `token.sub` and ask lib/access.ts without knowing which way it came. What a
 * token may reach is therefore what its owner may, less the routes behind
 * `sessionOnly`.
 */
export function apiAuth(): MiddlewareHandler<AppEnv> {
  const session = verifyAuth();
  return async (c, next) => {
    const sent = bearerToken(c.req.header("authorization"));
    if (sent === null) {
      c.set("authVia", "session");
      return session(c, next);
    }

    const found = await tokenOwner(c.get("store"), sent);
    if (!found) {
      c.header("WWW-Authenticate", 'Bearer error="invalid_token"');
      return c.json({ error: "This token is not valid: run `tellfix login`", code: "invalid_token" }, 401);
    }

    const user = { id: found.userId, email: found.email, name: found.userName };
    c.set("authUser", {
      session: { user, expires: (found.expiresAt ?? new Date()).toISOString() },
      token: { sub: found.userId, email: found.email, name: found.userName },
    });
    c.set("authVia", "token");
    return next();
  };
}

/** Whose token `sent` is, recording its use; null for a token that is not
 *  (or no longer) valid, or a store that keeps none. */
export async function tokenOwner(
  store: Store,
  sent: string,
): Promise<{ userId: string; email: string; userName: string | null; expiresAt: Date | null } | null> {
  const tokens = store.tokens;
  const found = tokens && sent ? await tokens.find(await hashToken(sent)) : null;
  const now = new Date();
  if (!tokens || !found || tokenExpired(found, now)) return null;
  const use = tokenUse(found, now);
  if (use) await tokens.touch(found.id, use);
  // Null for a token that never expires.
  return { ...found, expiresAt: use ? use.expiresAt : found.expiresAt };
}

/**
 * For the routes that make more access: answering a CLI login and managing
 * tokens. They take the dashboard's session only, so a token that leaks
 * cannot mint itself a successor or approve a stranger's login.
 */
export const sessionOnly = createMiddleware<AppEnv>(async (c, next) => {
  if (c.get("authVia") === "session") return next();
  return c.json({ error: "Sign in to the dashboard to do that", code: "session_required" }, 403);
});
