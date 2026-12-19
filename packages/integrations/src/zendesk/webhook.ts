import { fromBase64, utf8 } from "../encoding.ts";
import { isRecord } from "../github/client.ts";
import { idOf } from "./client.ts";

/** How old a signed request may be, either way: Zendesk sends it at once,
 *  and retries sign again. */
const MAX_SKEW_MS = 10 * 60_000;

/**
 * Checks Zendesk's `X-Zendesk-Webhook-Signature` against the raw body: the
 * base64 HMAC-SHA256 of `X-Zendesk-Webhook-Signature-Timestamp` followed by
 * the body, keyed with the webhook's signing secret. A timestamp more than
 * ten minutes off is refused, so a captured request can't be replayed later.
 * https://developer.zendesk.com/documentation/webhooks/verifying/
 * Never throws.
 */
export async function verifyZendeskSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  timestampHeader: string | null | undefined,
  secret: string,
  now = Date.now(),
): Promise<boolean> {
  if (!secret || !signatureHeader || !timestampHeader) return false;
  const at = Date.parse(timestampHeader);
  if (!Number.isFinite(at) || Math.abs(now - at) > MAX_SKEW_MS) return false;
  let signature: Uint8Array<ArrayBuffer>;
  try {
    signature = fromBase64(signatureHeader.trim());
  } catch {
    return false;
  }
  // SHA-256 digests are 32 bytes.
  if (signature.length !== 32) return false;
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, signature, utf8(timestampHeader + rawBody));
}

/** The base64 signature `verifyZendeskSignature` checks: for tests and the local fake. */
export async function signZendeskWebhook(rawBody: string, timestamp: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(timestamp + rawBody)));
  return btoa(String.fromCharCode(...mac));
}

/**
 * The ticket a delivery of the status trigger names, or null for anything
 * else. The trigger sends only the ticket's id: where the ticket is now is
 * read from Zendesk, since deliveries may come late, twice or out of order.
 */
export function zendeskTicketEvent(payload: unknown): { ticketId: string } | null {
  if (!isRecord(payload)) return null;
  const ticketId = idOf(payload.ticket_id);
  return ticketId ? { ticketId } : null;
}
