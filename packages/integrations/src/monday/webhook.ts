import { fromBase64url, utf8 } from "../encoding.ts";
import { isRecord } from "../json.ts";
import { idOf, str } from "./client.ts";

// monday.com's board webhooks (https://developer.monday.com/api-reference/reference/webhooks).
// Making one starts with a challenge: monday POSTs `{ "challenge": "..." }`
// to the URL, and the answer has to carry the same JSON back. A webhook made
// with an app's OAuth token sends every event with a JWT in `Authorization`,
// signed with the app's Signing Secret
// (https://developer.monday.com/apps/docs/integration-authorization); its
// claims name the account and the user. A failed delivery is sent again once
// a minute for 30 minutes.

/** The `challenge` of a webhook being made; null for anything else. */
export function mondayChallenge(payload: unknown): string | null {
  return isRecord(payload) && typeof payload.challenge === "string" && !isRecord(payload.event)
    ? payload.challenge
    : null;
}

/** What a verified JWT from monday says. */
export interface MondayJwtClaims {
  accountId?: string;
  userId?: string;
  [claim: string]: unknown;
}

/** How far a token's `exp`, `nbf` and `iat` may be off our clock. */
const LEEWAY_S = 300;

/**
 * Checks the JWT in `Authorization` (with or without `Bearer `): HS256,
 * signed with the app's Signing Secret (compared in constant time by
 * WebCrypto), with an `exp` that hasn't passed and an `iat` that isn't in
 * the future. With `audience`, its `aud` has to be that address: monday
 * signs each token for the endpoint it calls. Returns its claims, or null
 * when it doesn't check out. Never throws.
 */
export async function verifyMondayJwt(
  authorization: string | null | undefined,
  signingSecret: string,
  options: { audience?: string; now?: number } = {},
): Promise<MondayJwtClaims | null> {
  const now = options.now ?? Date.now();
  if (!authorization || !signingSecret) return null;
  const token = authorization.replace(/^Bearer\s+/i, "").trim();
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) return null;
  const [head, body, sig] = parts as [string, string, string];
  try {
    const header = JSON.parse(new TextDecoder().decode(fromBase64url(head))) as unknown;
    // Only the algorithm we check with: never `none`, or one an attacker picks.
    if (!isRecord(header) || header.alg !== "HS256") return null;
    const key = await crypto.subtle.importKey("raw", utf8(signingSecret), { name: "HMAC", hash: "SHA-256" }, false, [
      "verify",
    ]);
    if (!(await crypto.subtle.verify("HMAC", key, fromBase64url(sig), utf8(`${head}.${body}`)))) return null;
    const claims = JSON.parse(new TextDecoder().decode(fromBase64url(body))) as unknown;
    if (!isRecord(claims)) return null;
    const seconds = now / 1000;
    // A token without an expiry would be good forever.
    if (typeof claims.exp !== "number" || claims.exp + LEEWAY_S < seconds) return null;
    if (typeof claims.nbf === "number" && claims.nbf - LEEWAY_S > seconds) return null;
    if (typeof claims.iat === "number" && claims.iat - LEEWAY_S > seconds) return null;
    if (options.audience !== undefined && !audienceMatches(claims.aud, options.audience)) return null;
    const accountId = idOf(claims.accountId);
    const userId = idOf(claims.userId);
    return { ...claims, ...(accountId && { accountId }), ...(userId && { userId }) };
  } catch {
    return null;
  }
}

/** Whether `aud` (a string, or a list of them) names `expected`, ignoring a
 *  trailing slash and the host's case. */
function audienceMatches(aud: unknown, expected: string): boolean {
  const norm = (u: string) => {
    try {
      const url = new URL(u);
      return `${url.protocol}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}`;
    } catch {
      return u.replace(/\/+$/, "");
    }
  };
  const want = norm(expected);
  const list = Array.isArray(aud) ? aud : [aud];
  return list.some((a) => typeof a === "string" && norm(a) === want);
}

/** An item's status changing, as a `change_status_column_value` webhook tells it. */
export interface MondayStatusEvent {
  boardId: string;
  itemId: string;
  columnId: string;
}

/**
 * The item whose status changed, from an event's body; null for any other
 * event (or none). The new label is in the event, but events may come late
 * or twice, so where the item is now is read from monday.
 */
export function mondayStatusEvent(payload: unknown): MondayStatusEvent | null {
  const event = isRecord(payload) && isRecord(payload.event) ? payload.event : null;
  if (!event || str(event.type) !== "update_column_value") return null;
  const boardId = idOf(event.boardId);
  const itemId = idOf(event.pulseId);
  const columnId = str(event.columnId);
  if (!boardId || !itemId || !columnId) return null;
  // A status column's values are `color` underneath.
  if (event.columnType !== undefined && event.columnType !== "color" && event.columnType !== "status") return null;
  return { boardId, itemId, columnId };
}
