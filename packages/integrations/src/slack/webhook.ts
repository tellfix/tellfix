import { verifyHmacSha256Hex } from "../hmac.ts";

/** How far a request's timestamp may be from now. Slack's own figure: past
 *  it, a captured request could be replayed. */
const TOLERANCE_SECONDS = 5 * 60;

/**
 * Checks a request from Slack (an event, a command, an interaction) against
 * the app's signing secret: `X-Slack-Signature` is `v0=` and the HMAC-SHA256
 * of `v0:<X-Slack-Request-Timestamp>:<raw body>`. The raw body, as it
 * arrived: parsing and re-serialising it changes the bytes. Never throws.
 */
export async function verifySlackSignature(
  rawBody: string,
  headers: { signature: string | null | undefined; timestamp: string | null | undefined },
  signingSecret: string,
  now: () => number = Date.now,
): Promise<boolean> {
  const { signature, timestamp } = headers;
  if (!signature?.startsWith("v0=") || !timestamp || !/^\d+$/.test(timestamp)) return false;
  if (Math.abs(now() / 1000 - Number(timestamp)) > TOLERANCE_SECONDS) return false;
  return verifyHmacSha256Hex(signingSecret, `v0:${timestamp}:${rawBody}`, signature.slice("v0=".length));
}
