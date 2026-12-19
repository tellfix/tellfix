import { isRecord } from "../github/client.ts";
import { verifyHmacSha256Hex } from "../hmac.ts";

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
  if (!signatureHeader) return false;
  return verifyHmacSha256Hex(secret, rawBody, signatureHeader.trim());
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
