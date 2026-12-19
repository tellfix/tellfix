import { fromHex, utf8 } from "../encoding.ts";
import { isRecord } from "../github/client.ts";

/**
 * Checks Shortcut's `Payload-Signature` against the raw body: the hex
 * HMAC-SHA256 of the body, keyed with the secret the outgoing webhook was
 * made with. Never throws.
 */
export async function verifyShortcutSignature(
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
 * The stories an outgoing webhook event moved to another workflow state:
 * `story` `update` actions whose `changes` name `workflow_state_id`. Every
 * other change (a rename, a label, a comment) is left out. The event says
 * which state, not what kind, so where a story is now is read from Shortcut.
 */
export function shortcutStoriesMoved(payload: unknown): number[] {
  if (!isRecord(payload) || !Array.isArray(payload.actions)) return [];
  const ids = new Set<number>();
  for (const action of payload.actions) {
    if (!isRecord(action) || action.entity_type !== "story" || action.action !== "update") continue;
    if (!isRecord(action.changes) || !isRecord(action.changes.workflow_state_id)) continue;
    if (typeof action.id === "number" && Number.isSafeInteger(action.id)) ids.add(action.id);
  }
  return [...ids];
}
