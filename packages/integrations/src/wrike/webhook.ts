import { fromHex, utf8 } from "../encoding.ts";
import { isRecord } from "../github/client.ts";
import { idOf, str } from "./client.ts";

// Wrike's secure webhooks (https://developers.wrike.com/webhooks/). A webhook
// made with a `secret` is checked first: Wrike POSTs
// `{"requestType":"WebHook secret verification"}` to its address with a
// random alphanumeric challenge in `X-Hook-Secret` and the body's
// HMAC-SHA256 (keyed with the secret) in `X-Hook-Signature`; the answer
// carries HMAC-SHA256(secret, challenge) in its own `X-Hook-Secret`. Every
// event after is signed the same way in `X-Hook-Signature`. Wrike's guide
// doesn't say how the HMACs are written; they are taken as lowercase hex,
// as Wrike's own examples print them (base64 is accepted on the way in
// too). Events come as a JSON array, even one at a time. Wrike retries a
// failed delivery up to three times, then suspends the webhook; a 4xx other
// than 408 and 429 suspends it at once.

/** The body of Wrike's handshake. */
export const WRIKE_HANDSHAKE_TYPE = "WebHook secret verification";

async function hmac(secret: string, data: string | Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", utf8(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = typeof data === "string" ? utf8(data) : Uint8Array.from(data);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes));
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Whether `header` is the HMAC-SHA256 of the raw body, keyed with `secret`
 *  (hex, or base64). Compared in constant time. */
export async function verifyWrikeSignature(rawBody: string | Uint8Array, header: string | undefined, secret: string): Promise<boolean> {
  if (!header || !secret) return false;
  const value = header.trim();
  let given: Uint8Array;
  if (/^[0-9a-fA-F]{64}$/.test(value)) given = fromHex(value.toLowerCase());
  else if (/^[A-Za-z0-9+/]{43}=$/.test(value)) given = Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
  else return false;
  const want = await hmac(secret, rawBody);
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= (want[i] ?? 0) ^ (given[i] ?? 0);
  return diff === 0;
}

/** The handshake's answer for a challenge: HMAC-SHA256(secret, challenge),
 *  as hex. Null for a challenge Wrike wouldn't send (not alphanumeric, or
 *  over 100 characters), which its guide says to refuse. */
export async function wrikeHandshakeAnswer(challenge: string, secret: string): Promise<string | null> {
  if (!/^[A-Za-z0-9]{1,100}$/.test(challenge)) return null;
  return hex(await hmac(secret, challenge));
}

/** The secret's HMAC of something, as hex: how the fake and the tests sign. */
export async function wrikeSign(secret: string, data: string | Uint8Array): Promise<string> {
  return hex(await hmac(secret, data));
}

/** A status change Wrike told a webhook about. */
export interface WrikeStatusEvent {
  taskId: string;
  webhookId?: string;
}

/** The tasks a delivery says changed status, once each, in order. Other
 *  events, and anything that isn't an event, are left out. */
export function wrikeStatusEvents(payload: unknown): WrikeStatusEvent[] {
  const events = Array.isArray(payload) ? payload : isRecord(payload) ? [payload] : [];
  const seen = new Set<string>();
  const out: WrikeStatusEvent[] = [];
  for (const e of events) {
    if (!isRecord(e) || str(e.eventType) !== "TaskStatusChanged") continue;
    const taskId = idOf(e.taskId);
    if (!taskId || seen.has(taskId)) continue;
    seen.add(taskId);
    const webhookId = idOf(e.webhookId);
    out.push({ taskId, ...(webhookId && { webhookId }) });
  }
  return out;
}

/** Whether a body is Wrike's handshake. */
export function isWrikeHandshake(payload: unknown): boolean {
  return isRecord(payload) && payload.requestType === WRIKE_HANDSHAKE_TYPE;
}
