import { errorMessage, type DeliveryResult, type Destination, type FetchLike } from "../destination.ts";
import { isRecord } from "../json.ts";
import { renderTicket, type Ticket, type TicketFiles, type UploadedFiles } from "../ticket.ts";
import { uploadTicketFiles } from "../uploads.ts";
import { trello } from "./catalog.ts";
import { TRELLO_APP_URL, UPLOAD_TIMEOUT_MS, seg, str, trelloErrorMessage, trelloRequest } from "./client.ts";

export interface TrelloCardsOptions {
  token: string;
  listId: string;
  /** Label ids put on every card: the board's. */
  labelIds?: string[];
  /**
   * With status sync on: where Trello tells Tellfix about each new card,
   * through a webhook made on the card once it is filed. A webhook Trello
   * won't make leaves the card filed, without sync.
   */
  webhookUrl?: string;
  apiUrl?: string;
  /** Where links to cards point. https://trello.com by default. */
  appUrl?: string;
  fetch?: FetchLike;
}

/** Trello's limit on a card's description. */
export const DESC_MAX = 16_384;

/** What goes up. Files upload side by side and attach as each one lands, so
 *  the order a card lists them in can vary. */
const UPLOADS = ["crop", "screenshot", "video", "audio"] as const satisfies ReadonlyArray<keyof TicketFiles>;

/**
 * A destination that makes one Trello card per report in a list, its
 * description in Markdown. Trello attaches files to a card that exists, so
 * the card is made first with the public links; then the files are
 * uploaded (the screenshot, or else the crop, as the card's cover), and the
 * description is rewritten to link Trello's copies. A file that won't
 * upload keeps its public link.
 */
export function trelloCards(options: TrelloCardsOptions): Destination {
  return {
    kind: "trello",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      try {
        const { title, body } = renderTicket(ticket);
        const idLabels = [...new Set(options.labelIds ?? [])];
        const res = await trelloRequest({
          method: "POST",
          path: "/1/cards",
          token: options.token,
          body: {
            idList: options.listId,
            name: title,
            desc: fit(body),
            pos: "top",
            ...(idLabels.length > 0 && { idLabels: idLabels.join(",") }),
          },
          apiUrl: options.apiUrl,
          fetch: options.fetch,
        });
        if (res.status !== 200)
          return { ok: false, status: res.status, error: trelloErrorMessage(res.status, res.body) };
        const id = isRecord(res.body) ? str(res.body.id) : undefined;
        const shortLink = isRecord(res.body) ? str(res.body.shortLink) : undefined;
        if (!id || !shortLink)
          return { ok: false, status: res.status, error: "Trello returned an unexpected card body" };
        const uploaded = await attach(options, id, ticket);
        if (Object.keys(uploaded).length > 0) {
          // The card is filed either way: a failure here leaves the public links.
          await trelloRequest({
            method: "PUT",
            path: `/1/cards/${seg(id)}`,
            token: options.token,
            body: { desc: fit(renderTicket(ticket, uploaded).body) },
            apiUrl: options.apiUrl,
            fetch: options.fetch,
          }).catch(() => undefined);
        }
        // A test report has no report to sync, so its card gets no webhook.
        if (options.webhookUrl && !ticket.test) {
          try {
            await trello(options).addWebhook({
              callbackURL: options.webhookUrl,
              idModel: id,
              description: `Tellfix status sync for card ${shortLink}`,
            });
          } catch (err) {
            console.error(`[integrations] Trello would not add a webhook for card ${shortLink}:`, errorMessage(err));
          }
        }
        return { ok: true, externalId: id, url: trelloCardUrl(shortLink, options.appUrl) };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },
  };
}

/** A description Trello takes: cut at its limit, saying so. */
function fit(body: string): string {
  if (body.length <= DESC_MAX) return body;
  const note = "\n\n…(cut to fit Trello's limit; the full report is in Tellfix)";
  return body.slice(0, DESC_MAX - note.length) + note;
}

/** Uploads the ticket's files to the card, one request each; the links to
 *  Trello's copies of those that went up. */
async function attach(options: TrelloCardsOptions, cardId: string, ticket: Ticket): Promise<UploadedFiles> {
  const cover: keyof TicketFiles | undefined = ticket.files?.screenshot
    ? "screenshot"
    : ticket.files?.crop
      ? "crop"
      : undefined;
  const settled = await uploadTicketFiles({
    files: ticket.files,
    keys: UPLOADS,
    upload: async ({ key, file, bytes }) => {
      const form = new FormData();
      form.append("file", new Blob([bytes as Uint8Array<ArrayBuffer>], { type: file.contentType }), file.name);
      form.append("name", file.name);
      form.append("mimeType", file.contentType);
      if (key === cover) form.append("setCover", "true");
      const res = await trelloRequest({
        method: "POST",
        path: `/1/cards/${seg(cardId)}/attachments`,
        token: options.token,
        body: form,
        apiUrl: options.apiUrl,
        timeoutMs: UPLOAD_TIMEOUT_MS,
        fetch: options.fetch,
      });
      // Trello's reference shows an array of one attachment; take either.
      const attachment = Array.isArray(res.body) ? res.body[0] : res.body;
      return res.status === 200 && isRecord(attachment) ? str(attachment.url) : undefined;
    },
  });
  const urls: UploadedFiles = {};
  for (const entry of settled) {
    if (entry.ok && entry.value) urls[entry.key] = entry.value;
  }
  return urls;
}

/** Where a card is opened: `https://trello.com/c/<shortLink>`. */
export function trelloCardUrl(shortLink: string, appUrl = TRELLO_APP_URL): string {
  return `${appUrl}/c/${encodeURIComponent(shortLink)}`;
}

/** The short link in a link `trelloCardUrl` made; null for anything else. */
export function parseTrelloCardUrl(url: string): string | null {
  const match = /\/c\/([A-Za-z0-9]+)$/.exec(url);
  return match?.[1] ?? null;
}

/** Where a card is now, as far as sync cares. */
export interface TrelloCardNow {
  id: string;
  /** The list it is in. */
  listId: string;
  /** The board it is on: a card can be moved to another. */
  boardId: string;
  /** Archived. */
  closed: boolean;
}

export interface TrelloCardRef {
  /** The card's id, or its short link: Trello takes either. */
  card: string;
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

export type TrelloResult<T> = ({ ok: true } & T) | { ok: false; status?: number; error: string };

/** The card as it is now. `status` is Trello's on failure. */
export async function getTrelloCard(ref: TrelloCardRef): Promise<TrelloResult<{ card: TrelloCardNow }>> {
  let res;
  try {
    res = await trelloRequest({
      method: "GET",
      path: `/1/cards/${seg(ref.card)}?fields=id,idList,idBoard,closed`,
      ...via(ref),
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: trelloErrorMessage(res.status, res.body) };
  const b = isRecord(res.body) ? res.body : {};
  const id = str(b.id);
  const listId = str(b.idList);
  const boardId = str(b.idBoard);
  if (!id || !listId || !boardId)
    return { ok: false, status: res.status, error: "Trello returned an unexpected card body" };
  return { ok: true, card: { id, listId, boardId, closed: b.closed === true } };
}

/** Moves the card to a list, and out of the archive with `closed: false`. */
export async function moveTrelloCard(
  ref: TrelloCardRef,
  change: { listId?: string; closed?: boolean },
): Promise<TrelloResult<object>> {
  let res;
  try {
    res = await trelloRequest({
      method: "PUT",
      path: `/1/cards/${seg(ref.card)}`,
      body: {
        ...(change.listId !== undefined && { idList: change.listId }),
        ...(change.closed !== undefined && { closed: change.closed }),
      },
      ...via(ref),
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: trelloErrorMessage(res.status, res.body) };
  return { ok: true };
}

function via(ref: TrelloCardRef) {
  return { token: ref.token, apiUrl: ref.apiUrl, fetch: ref.fetch };
}
