import { fromHex, utf8 } from "../encoding.ts";
import { isRecord } from "../github/client.ts";
import type { AsanaWebhookFilter } from "./catalog.ts";
import { arrayOf, str } from "./client.ts";

// Asana's webhooks (https://developers.asana.com/docs/webhooks-guide). Making
// one starts with a handshake: Asana POSTs to the target with an
// `X-Hook-Secret` header, and the target answers 200 with the same header,
// while the call that makes the webhook waits. The secret also comes back
// in that call's answer. Every delivery after it carries `X-Hook-Signature`,
// the HMAC-SHA256 of the raw body keyed with that secret, as hex. Asana
// sends an empty `events` list as a heartbeat (at the handshake, then every
// 8 hours), retries a failed delivery with backoff, and deletes a webhook it
// has failed to deliver to for 24 hours, or one whose target answers 410.

/** What a destination's webhook listens for: a task in the project being
 *  marked complete or incomplete. Asana lets a `changed` filter name the
 *  fields it is for. */
export const ASANA_WEBHOOK_FILTERS: AsanaWebhookFilter[] = [{ resource_type: "task", action: "changed", fields: ["completed"] }];

/**
 * Checks `X-Hook-Signature` against the raw body: the hex HMAC-SHA256 of the
 * body, keyed with the webhook's secret. Never throws.
 */
export async function verifyAsanaSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  secret: string,
): Promise<boolean> {
  if (!secret || !signatureHeader) return false;
  const hex = signatureHeader.trim();
  if (!/^[0-9a-f]{64}$/i.test(hex)) return false;
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, fromHex(hex), utf8(rawBody));
}

/**
 * The tasks a delivery says were marked complete or incomplete, once each,
 * in order; empty for a heartbeat or any other change. Events carry no new
 * value for `completed` (only resources are given as one), and may come
 * late, twice or out of order, so whether the task is complete is read from
 * Asana.
 */
export function asanaCompletedTasks(payload: unknown): string[] {
  if (!isRecord(payload)) return [];
  const ids: string[] = [];
  for (const event of arrayOf(payload.events)) {
    const resource = isRecord(event.resource) ? event.resource : null;
    const change = isRecord(event.change) ? event.change : null;
    if (str(resource?.resource_type) !== "task" || str(event.action) !== "changed" || str(change?.field) !== "completed") continue;
    const id = str(resource?.gid);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}
