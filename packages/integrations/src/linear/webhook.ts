import { verifyHmacSha256Hex } from "../hmac.ts";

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
  if (!signature || !(await verifyHmacSha256Hex(secret, rawBody, signature))) return false;
  let sent: unknown;
  try {
    sent = (JSON.parse(rawBody) as { webhookTimestamp?: unknown }).webhookTimestamp;
  } catch {
    return false;
  }
  return typeof sent === "number" && Math.abs(now() - sent) <= TOLERANCE_MS;
}
