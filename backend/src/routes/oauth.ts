import type { DeviceAuthorization, DeviceToken, DeviceTokenError } from "@tellfix/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";

import { formatUserCode, hashToken, newDeviceCode, newToken, newUserCode } from "../auth/tokens.ts";
import { clientIp, createRateLimit, type RateLimit } from "../lib/rate-limit.ts";
import { AUTHORIZATION_CODE_GRANT, authorize, exchangeCode, register } from "./mcp-oauth.ts";
import { requireModule } from "../store/modules.ts";
import {
  CLI_TOKEN_IDLE_MS,
  cliTokenExpiry,
  DEVICE_CODE_LIFETIME_MS,
  POLL_INTERVAL_MS,
  pollOutcome,
  type PollError,
} from "../store/token-rules.ts";
import type { DeviceGrantRecord, TokenStore } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

// `tellfix login`: the OAuth 2.0 device authorization grant (RFC 8628), which
// is how a terminal with no browser of its own logs in. The CLI asks for a
// pair of codes, shows one to its owner, and polls with the other until the
// owner has answered it in the dashboard (routes/tokens.ts), where they are
// signed in as usual. The names and errors are the RFC's, so a standard
// client can speak to it.
//
// Public: nobody is signed in yet, which is the point. Mounted before the
// /api gate, and only on a store with the tokens module.

export const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

/** Where a person answers a CLI login, on the dashboard. */
const CLI_LOGIN_PATH = "/cli";

// Starting a login writes a row for anyone who asks, so it gets a speed bump.
// Polling is slowed per grant instead (pollOutcome).
const STARTS_PER_WINDOW = 10;
const START_WINDOW_MS = 60_000;

// A user code is 8 of 20 letters, so two open logins sharing one is a
// one-in-billions accident; a few more draws make it never.
const USER_CODE_DRAWS = 5;

const startSchema = z.object({
  // What the CLI calls itself, usually the machine's name: shown to the
  // person approving, who is told it is not verified.
  client_name: z.string().trim().min(1).max(100).optional(),
});

const tokenSchema = z.object({ grant_type: z.string(), device_code: z.string().min(1).max(200) });

const revokeSchema = z.object({ token: z.string().min(1).max(200) });

/** The body, whether sent as JSON or as the form encoding OAuth specifies. */
async function body(c: Context<AppEnv>): Promise<unknown> {
  const type = c.req.header("content-type") ?? "";
  if (type.includes("application/json")) return c.req.json().catch(() => null);
  return c.req.parseBody().catch(() => null);
}

function oauthError(c: Context<AppEnv>, error: DeviceTokenError, description: string) {
  c.header("Cache-Control", "no-store");
  return c.json({ error, error_description: description }, 400);
}

const DESCRIPTIONS: Record<PollError | "invalid_grant", string> = {
  authorization_pending: "Waiting for the login to be approved in the dashboard",
  slow_down: `Polling too fast: wait at least ${POLL_INTERVAL_MS / 1000} seconds between polls`,
  access_denied: "The login was denied",
  expired_token: "The login was not approved in time: start again",
  invalid_grant: "No login is waiting on this device code",
};

export async function newGrant(
  tokens: TokenStore,
  input: { deviceCodeHash: string; clientName: string; ip: string | null },
  now: Date,
): Promise<DeviceGrantRecord | null> {
  const expiresAt = new Date(now.getTime() + DEVICE_CODE_LIFETIME_MS);
  for (let draw = 0; draw < USER_CODE_DRAWS; draw++) {
    const grant = await tokens.createGrant({ ...input, userCode: newUserCode(), expiresAt }, now);
    if (grant) return grant;
  }
  return null;
}

async function start(c: Context<AppEnv>, limit: RateLimit) {
  const ip = clientIp(c);
  if (limit.limited(ip, Date.now())) return c.json({ error: "Too many requests" }, 429);
  const parsed = startSchema.safeParse((await body(c)) ?? {});
  if (!parsed.success) return oauthError(c, "invalid_request", "client_name must be 1 to 100 characters");

  const deviceCode = newDeviceCode();
  const grant = await newGrant(
    requireModule(c.get("store"), "tokens"),
    {
      deviceCodeHash: await hashToken(deviceCode),
      clientName: parsed.data.client_name ?? "Tellfix CLI",
      ip: ip === "unknown" ? null : ip,
    },
    new Date(),
  );
  if (!grant) return c.json({ error: "Could not start a login: try again" }, 503);

  const userCode = formatUserCode(grant.userCode);
  const page = new URL(CLI_LOGIN_PATH, c.get("deps").options.dashboardOrigin);
  const withCode = new URL(page);
  withCode.searchParams.set("code", userCode);
  c.header("Cache-Control", "no-store");
  return c.json<DeviceAuthorization>({
    device_code: deviceCode,
    user_code: userCode,
    verification_uri: page.toString(),
    verification_uri_complete: withCode.toString(),
    expires_in: DEVICE_CODE_LIFETIME_MS / 1000,
    interval: POLL_INTERVAL_MS / 1000,
  });
}

/** POST /api/oauth/token: a CLI polling for its login, or an MCP client
 *  trading its authorization code (routes/mcp-oauth.ts). */
async function token(c: Context<AppEnv>) {
  const input = await body(c);
  const grantType =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>).grant_type : undefined;
  if (grantType === AUTHORIZATION_CODE_GRANT) return exchangeCode(c, input as Record<string, unknown>);
  return poll(c, input);
}

async function poll(c: Context<AppEnv>, input: unknown) {
  const parsed = tokenSchema.safeParse(input);
  if (!parsed.success) return oauthError(c, "invalid_request", "grant_type and device_code are required");
  if (parsed.data.grant_type !== DEVICE_GRANT_TYPE) {
    return oauthError(c, "unsupported_grant_type", `grant_type must be ${DEVICE_GRANT_TYPE}`);
  }

  const tokens = requireModule(c.get("store"), "tokens");
  const deviceCodeHash = await hashToken(parsed.data.device_code);
  const now = new Date();
  const before = await tokens.pollGrant(deviceCodeHash, now);
  if (!before) return oauthError(c, "invalid_grant", DESCRIPTIONS.invalid_grant);
  const outcome = pollOutcome(before, now);
  if (outcome !== "approved") return oauthError(c, outcome, DESCRIPTIONS[outcome]);

  const token = newToken();
  const made = await tokens.redeemGrant(deviceCodeHash, {
    tokenHash: await hashToken(token),
    name: before.clientName,
    expiresAt: cliTokenExpiry(now),
  });
  // Another poll got there first: this device code has had its token.
  if (!made) return oauthError(c, "invalid_grant", DESCRIPTIONS.invalid_grant);
  c.header("Cache-Control", "no-store");
  return c.json<DeviceToken>({ access_token: token, token_type: "Bearer", expires_in: CLI_TOKEN_IDLE_MS / 1000 });
}

/** `tellfix logout` (RFC 7009): whoever holds a token may end it. Answers the
 *  same whether there was such a token or not, so it confirms nothing. */
async function revoke(c: Context<AppEnv>) {
  const parsed = revokeSchema.safeParse(await body(c));
  if (!parsed.success) return oauthError(c, "invalid_request", "token is required");
  await requireModule(c.get("store"), "tokens").revokeByHash(await hashToken(parsed.data.token));
  return c.json({ ok: true });
}

/** The CLI's side of a login, and an MCP client's (routes/mcp-oauth.ts).
 *  One per app, each with its own rate limits. */
export function createOauthRoute() {
  const limit = createRateLimit(STARTS_PER_WINDOW, START_WINDOW_MS);
  const registrations = createRateLimit(STARTS_PER_WINDOW, START_WINDOW_MS);
  return new Hono<AppEnv>()
    .post("/device", (c) => start(c, limit))
    .post("/token", (c) => token(c))
    .post("/revoke", (c) => revoke(c))
    .post("/register", (c) => register(c, registrations))
    .get("/authorize", (c) => authorize(c));
}
