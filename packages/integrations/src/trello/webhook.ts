import { fromBase64, utf8 } from "../encoding.ts";
import { isRecord } from "../github/client.ts";
import { str } from "./client.ts";

/**
 * Checks Trello's `X-Trello-Webhook` against the raw body: the base64
 * HMAC-SHA1 of the body followed by the webhook's callback URL, exactly as
 * it was given when the webhook was made. For a webhook made with an OAuth
 * 2.0 token the key is the OAuth 2.0 client's secret.
 * https://developer.atlassian.com/cloud/trello/guides/rest-api/webhooks/
 * Never throws.
 */
export async function verifyTrelloSignature(
  rawBody: string,
  callbackUrl: string,
  signatureHeader: string | null | undefined,
  clientSecret: string,
): Promise<boolean> {
  if (!clientSecret || !signatureHeader) return false;
  let signature: Uint8Array<ArrayBuffer>;
  try {
    signature = fromBase64(signatureHeader.trim());
  } catch {
    return false;
  }
  // SHA-1 digests are 20 bytes.
  if (signature.length !== 20) return false;
  const key = await crypto.subtle.importKey("raw", utf8(clientSecret), { name: "HMAC", hash: "SHA-1" }, false, [
    "verify",
  ]);
  return crypto.subtle.verify("HMAC", key, signature, utf8(rawBody + callbackUrl));
}

/** The action types that can move a card into or out of done: a change to
 *  the card (its list, or archiving it), or it moving to another board. */
const CARD_MOVES = new Set(["updateCard", "moveCardToBoard", "moveCardFromBoard"]);

/** A card event Tellfix acts on. */
export interface TrelloCardEvent {
  /** The webhook that sent it. */
  webhookId?: string;
  /** The card's id. */
  cardId: string;
  /** Its short link, when the event carries one. */
  shortLink?: string;
  /** Trello's action type, such as `updateCard`. */
  type: string;
}

/**
 * The card event a webhook delivery is, or null for any other (a comment,
 * a label, a checklist). The event says where the card went (an `updateCard`
 * carries `listBefore` and `listAfter` for a list move, and `old.closed` for
 * archiving), but where it is now is read from Trello, since deliveries may
 * come late, twice or out of order; so the event's details aren't relied on.
 */
export function trelloCardEvent(payload: unknown): TrelloCardEvent | null {
  if (!isRecord(payload) || !isRecord(payload.action)) return null;
  const type = str(payload.action.type);
  if (!type || !CARD_MOVES.has(type)) return null;
  const data = isRecord(payload.action.data) ? payload.action.data : {};
  const card = isRecord(data.card) ? data.card : null;
  const cardId = str(card?.id);
  if (!cardId) return null;
  // The webhook's model is the card itself, which always has its short link.
  const model = isRecord(payload.model) && str(payload.model.id) === cardId ? payload.model : null;
  const shortLink = str(card?.shortLink) ?? str(model?.shortLink);
  const webhookId = isRecord(payload.webhook) ? str(payload.webhook.id) : undefined;
  return { cardId, type, ...(shortLink && { shortLink }), ...(webhookId && { webhookId }) };
}
