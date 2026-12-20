import { utf8 } from "../encoding.ts";
import { verifyHmacSha1Hex } from "../hmac.ts";
import { idOf, isRecord, str } from "./client.ts";

/** How old a notification may be: Intercom signs no timestamp, but each
 *  notification says when it was made (`created_at`, in seconds), and the
 *  signature covers it. Intercom sends at once and retries soon after, so an
 *  older one is a replay. A little ahead is allowed, for clocks. */
const MAX_AGE_MS = 60 * 60_000;
const MAX_AHEAD_MS = 5 * 60_000;

/**
 * The topics the app subscribes to, in the Developer Hub: a teammate
 * closing or reopening a conversation, and the customer replying, which
 * reopens a closed one.
 */
export const INTERCOM_WEBHOOK_TOPICS = [
  "conversation.admin.closed",
  "conversation.admin.opened",
  "conversation.user.replied",
] as const;

/**
 * Checks Intercom's `X-Hub-Signature` against the raw body: `sha1=` and the
 * hex HMAC-SHA1 of the body, keyed with the app's client secret, in constant
 * time. https://developers.intercom.com/docs/references/webhooks/webhook-models
 * Never throws.
 */
export async function verifyIntercomSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  clientSecret: string,
): Promise<boolean> {
  if (!signatureHeader) return false;
  return verifyHmacSha1Hex(clientSecret, rawBody, signatureHeader.trim().replace(/^sha1=/, ""));
}

/** The `X-Hub-Signature` `verifyIntercomSignature` checks: for tests and the local fake. */
export async function signIntercomWebhook(rawBody: string, clientSecret: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", utf8(clientSecret), { name: "HMAC", hash: "SHA-1" }, false, [
    "sign",
  ]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(rawBody)));
  return `sha1=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** A conversation event Tellfix acts on. */
export interface IntercomConversationEvent {
  /** The workspace's app id. */
  workspaceId: string;
  conversationId: string;
  topic: string;
}

/**
 * The conversation event a notification is, or null for any other topic
 * (and for the `ping` Intercom sends when the URL is saved), and for one
 * over an hour old (a replay). Where the
 * conversation is now is read from Intercom, since notifications may come
 * late, twice or out of order.
 */
export function intercomConversationEvent(payload: unknown, now = Date.now()): IntercomConversationEvent | null {
  if (!isRecord(payload)) return null;
  const createdAt = typeof payload.created_at === "number" ? payload.created_at * 1000 : undefined;
  if (createdAt !== undefined && (createdAt < now - MAX_AGE_MS || createdAt > now + MAX_AHEAD_MS)) return null;
  const topic = str(payload.topic);
  if (!topic || !(INTERCOM_WEBHOOK_TOPICS as readonly string[]).includes(topic)) return null;
  const workspaceId = str(payload.app_id);
  const data = isRecord(payload.data) ? payload.data : {};
  const item = isRecord(data.item) ? data.item : {};
  const conversationId = str(item.type) === "conversation" ? idOf(item.id) : undefined;
  if (!workspaceId || !conversationId) return null;
  return { workspaceId, conversationId, topic };
}
