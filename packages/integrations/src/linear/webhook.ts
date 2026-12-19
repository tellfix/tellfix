import { fromHex, utf8 } from "../encoding.ts";

/** How far `webhookTimestamp` may be from now: Linear's own figure. Past it,
 *  a captured request could be replayed. */
const TOLERANCE_MS = 60 * 1000;

/**
 * Checks a webhook from Linear against its signing secret: `Linear-Signature`
 * is the hex HMAC-SHA256 of the raw body, as it arrived (parsing and
 * re-serialising it changes the bytes), and the body's `webhookTimestamp`
 * (ms) must be within a minute of now. Never throws.
 */
export async function verifyLinearSignature(
  rawBody: string,
  signature: string | null | undefined,
  secret: string,
  now: () => number = Date.now,
): Promise<boolean> {
  if (!secret || !signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  if (!(await crypto.subtle.verify("HMAC", key, fromHex(signature), utf8(rawBody)))) return false;
  let sent: unknown;
  try {
    sent = (JSON.parse(rawBody) as { webhookTimestamp?: unknown }).webhookTimestamp;
  } catch {
    return false;
  }
  return typeof sent === "number" && Math.abs(now() - sent) <= TOLERANCE_MS;
}
