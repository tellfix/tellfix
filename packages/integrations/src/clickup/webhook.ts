import { fromHex, utf8 } from "../encoding.ts";
import { isRecord } from "../github/client.ts";
import { idOf, str } from "./client.ts";

/** What a destination's webhook listens for: a task changing status, and a
 *  task being deleted. */
export const CLICKUP_WEBHOOK_EVENTS = ["taskStatusUpdated", "taskDeleted"] as const;

/**
 * Checks ClickUp's `X-Signature` against the raw body: the hex HMAC-SHA256
 * of the body, keyed with the secret ClickUp made with the webhook. Never
 * throws.
 */
export async function verifyClickupSignature(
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

/** A task event Tellfix acts on. */
export interface ClickupTaskEvent {
  webhookId: string;
  taskId: string;
  /** `status`: it moved to another status. `deleted`: it is gone. */
  kind: "status" | "deleted";
}

/**
 * The task event a webhook delivery is, or null for any other event. The
 * event says which status, but where the task is now is read from ClickUp,
 * since deliveries may come late, twice or out of order.
 */
export function clickupTaskEvent(payload: unknown): ClickupTaskEvent | null {
  if (!isRecord(payload)) return null;
  const webhookId = idOf(payload.webhook_id);
  const taskId = idOf(payload.task_id);
  if (!webhookId || !taskId) return null;
  const event = str(payload.event);
  if (event === "taskStatusUpdated") return { webhookId, taskId, kind: "status" };
  if (event === "taskDeleted") return { webhookId, taskId, kind: "deleted" };
  return null;
}
