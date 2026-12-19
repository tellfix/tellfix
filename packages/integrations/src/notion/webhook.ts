import { fromHex, utf8 } from "../encoding.ts";
import { isRecord } from "../github/client.ts";
import { notionId, str } from "./client.ts";

// Notion's webhooks (https://developers.notion.com/reference/webhooks). A
// public integration has one subscription for every workspace it is in,
// made by us in the integration's settings, not through the API. Making it
// sends one POST of `{ "verification_token": "secret_..." }`, which is
// pasted back into Notion's settings to verify the address. Every event
// after it carries `X-Notion-Signature: sha256=<hex>`, the HMAC-SHA256 of
// the raw body keyed with that token. Events name what changed by id only
// (`entity`), so the page is read back for its values. Property changes
// within about a minute are folded into one `page.properties_updated`,
// sent within a minute or so (at most five); a failed delivery is retried
// up to 8 times over about a day.

/** The verification token, when this is the request that verifies a new
 *  subscription; null for anything else. */
export function notionVerificationToken(payload: unknown): string | null {
  if (!isRecord(payload) || "type" in payload) return null;
  const token = str(payload.verification_token);
  return token && /^[\w-]{1,200}$/.test(token) ? token : null;
}

/**
 * Checks `X-Notion-Signature` against the raw body: `sha256=` and the hex
 * HMAC-SHA256 of the body, keyed with the subscription's verification
 * token. Never throws.
 */
export async function verifyNotionSignature(
  rawBody: string,
  signatureHeader: string | null | undefined,
  verificationToken: string,
): Promise<boolean> {
  if (!verificationToken || !signatureHeader) return false;
  const match = /^sha256=([0-9a-f]{64})$/i.exec(signatureHeader.trim());
  if (!match?.[1]) return false;
  const key = await crypto.subtle.importKey("raw", utf8(verificationToken), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  return crypto.subtle.verify("HMAC", key, fromHex(match[1]), utf8(rawBody));
}

/** A page's properties changed: which page, in which workspace. */
export interface NotionPropertiesEvent {
  pageId: string;
  workspaceId: string;
}

/** The page whose properties an event says changed; null for any other
 *  event. It carries no values: whether the page is done is read from Notion. */
export function notionPropertiesEvent(payload: unknown): NotionPropertiesEvent | null {
  if (!isRecord(payload) || payload.type !== "page.properties_updated") return null;
  const entity = isRecord(payload.entity) ? payload.entity : null;
  const rawId = entity?.type === "page" ? str(entity.id) : undefined;
  const pageId = rawId ? notionId(rawId) : null;
  const workspaceId = str(payload.workspace_id);
  if (!pageId || !workspaceId) return null;
  // Any property: one renamed or changed elsewhere can't be told apart by
  // its id in `data.updated_properties` reliably, and reading back is cheap.
  return { pageId, workspaceId };
}
