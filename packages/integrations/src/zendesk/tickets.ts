import { errorMessage, type DeliveryResult, type Destination, type FetchLike } from "../destination.ts";
import { renderTicket, renderTicketHtml, type Ticket, type TicketFiles, type UploadedFiles } from "../ticket.ts";
import { uploadTicketFiles } from "../uploads.ts";
import { ZENDESK_TAG } from "./catalog.ts";
import { UPLOAD_TIMEOUT_MS, idOf, isRecord, seg, str, zendeskErrorMessage, zendeskRequest } from "./client.ts";

export interface ZendeskTicketsOptions {
  token: string;
  /** The account's address (`zendeskBaseUrl`): its API and its agent pages. */
  baseUrl: string;
  /** The group new tickets are assigned to. */
  groupId?: string;
  /** Put on every ticket, besides `tellfix`. */
  tags?: string[];
  fetch?: FetchLike;
}

/** Zendesk's limit on a comment, with room to spare. */
export const COMMENT_MAX = 60_000;

/** Uploaded in this order, so every ticket lists its files the same way. */
const UPLOADS = ["crop", "screenshot", "video", "audio"] as const satisfies ReadonlyArray<keyof TicketFiles>;

/**
 * A destination that makes one Zendesk ticket per report. The files are
 * uploaded first (each upload hands back a token, which the ticket's first
 * comment attaches), and the comment links Zendesk's copies; a file that
 * won't upload keeps its public link. The person who connected Zendesk is
 * the requester: nothing proves who a report is from (a visitor can call
 * `Tellfix.identify()` with anyone's email), so it is never filed as an end
 * user's, which would also have Zendesk email that address. Who the site
 * said sent it is in the report. It goes in as an internal note.
 */
export function zendeskTickets(options: ZendeskTicketsOptions): Destination {
  return {
    kind: "zendesk",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      try {
        const { tokens, urls } = await upload(options, ticket);
        const { title, body } = renderTicketHtml(ticket, urls);
        const tags = [...new Set([ZENDESK_TAG, ...(options.tags ?? [])].map((t) => t.trim()).filter(Boolean))];
        const res = await zendeskRequest({
          method: "POST",
          path: "/api/v2/tickets",
          token: options.token,
          body: {
            ticket: {
              subject: title,
              comment: {
                ...(body.length <= COMMENT_MAX ? { html_body: body } : { body: fit(renderTicket(ticket, urls).body) }),
                public: false,
                ...(tokens.length > 0 && { uploads: tokens }),
              },
              ...(options.groupId && { group_id: Number(options.groupId) }),
              tags,
            },
          },
          baseUrl: options.baseUrl,
          fetch: options.fetch,
        });
        if (res.status !== 201 && res.status !== 200) {
          return { ok: false, status: res.status, error: zendeskErrorMessage(res.status, res.body) };
        }
        const id = isRecord(res.body) && isRecord(res.body.ticket) ? idOf(res.body.ticket.id) : undefined;
        if (!id) return { ok: false, status: res.status, error: "Zendesk returned an unexpected ticket body" };
        return { ok: true, externalId: id, url: zendeskTicketUrl(options.baseUrl, id) };
      } catch (err) {
        return { ok: false, error: errorMessage(err) };
      }
    },
  };
}

/** A plain comment Zendesk takes: cut at its limit, saying so. */
function fit(body: string): string {
  if (body.length <= COMMENT_MAX) return body;
  const note = "\n\n…(cut to fit Zendesk's limit; the full report is in Tellfix)";
  return body.slice(0, COMMENT_MAX - note.length) + note;
}

/** Uploads the ticket's files, one request each: the tokens the comment
 *  attaches them with, and the links to Zendesk's copies. */
async function upload(
  options: ZendeskTicketsOptions,
  ticket: Ticket,
): Promise<{ tokens: string[]; urls: UploadedFiles }> {
  const settled = await uploadTicketFiles({
    files: ticket.files,
    keys: UPLOADS,
    upload: async ({ file, bytes }) => {
      const res = await zendeskRequest({
        method: "POST",
        path: `/api/v2/uploads?filename=${seg(file.name)}`,
        token: options.token,
        body: bytes,
        contentType: file.contentType,
        baseUrl: options.baseUrl,
        timeoutMs: UPLOAD_TIMEOUT_MS,
        fetch: options.fetch,
      });
      const up =
        (res.status === 201 || res.status === 200) && isRecord(res.body) && isRecord(res.body.upload)
          ? res.body.upload
          : null;
      const token = str(up?.token);
      if (!token) return null;
      const url = isRecord(up?.attachment) ? str(up.attachment.content_url) : undefined;
      return { token, url };
    },
  });
  const tokens: string[] = [];
  const urls: UploadedFiles = {};
  for (const entry of settled) {
    if (!entry.ok || !entry.value) continue;
    tokens.push(entry.value.token);
    if (entry.value.url) urls[entry.key] = entry.value.url;
  }
  return { tokens, urls };
}

/** Where an agent opens a ticket: `https://<subdomain>.zendesk.com/agent/tickets/<id>`. */
export function zendeskTicketUrl(baseUrl: string, id: string): string {
  return `${baseUrl}/agent/tickets/${seg(id)}`;
}

/** The ticket id in a link `zendeskTicketUrl` made; null for anything else. */
export function parseZendeskTicketUrl(url: string): string | null {
  const match = /\/agent\/tickets\/(\d{1,20})$/.exec(url);
  return match?.[1] ?? null;
}

/** Zendesk's ticket statuses. Solved and closed are done; a closed ticket
 *  can't be changed any more. */
export type ZendeskStatus = "new" | "open" | "pending" | "hold" | "solved" | "closed";

export function isZendeskDone(status: string): boolean {
  return status === "solved" || status === "closed";
}

/** Where a ticket is now, as far as sync cares. */
export interface ZendeskTicketNow {
  id: string;
  status: string;
  /** Absent while nobody is assigned: solving then needs an assignee. */
  assigneeId?: string;
}

export interface ZendeskTicketRef {
  ticketId: string;
  token: string;
  baseUrl: string;
  fetch?: FetchLike;
}

export type ZendeskResult<T> = ({ ok: true } & T) | { ok: false; status?: number; error: string };

/** The ticket as it is now. `status` is Zendesk's on failure. */
export async function getZendeskTicket(ref: ZendeskTicketRef): Promise<ZendeskResult<{ ticket: ZendeskTicketNow }>> {
  let res;
  try {
    res = await zendeskRequest({ method: "GET", path: `/api/v2/tickets/${seg(ref.ticketId)}`, ...via(ref) });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: zendeskErrorMessage(res.status, res.body) };
  const t = isRecord(res.body) && isRecord(res.body.ticket) ? res.body.ticket : {};
  const id = idOf(t.id);
  const status = str(t.status);
  if (!id || !status) return { ok: false, status: res.status, error: "Zendesk returned an unexpected ticket body" };
  const assigneeId = idOf(t.assignee_id);
  return { ok: true, ticket: { id, status, ...(assigneeId && { assigneeId }) } };
}

/** Moves a ticket to a status, assigning it first when it has to be (a
 *  ticket can't be solved without an assignee). */
export async function setZendeskTicketStatus(
  ref: ZendeskTicketRef,
  change: { status: ZendeskStatus; assigneeId?: string },
): Promise<ZendeskResult<object>> {
  let res;
  try {
    res = await zendeskRequest({
      method: "PUT",
      path: `/api/v2/tickets/${seg(ref.ticketId)}`,
      body: { ticket: { status: change.status, ...(change.assigneeId && { assignee_id: Number(change.assigneeId) }) } },
      ...via(ref),
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: zendeskErrorMessage(res.status, res.body) };
  return { ok: true };
}

function via(ref: ZendeskTicketRef) {
  return { token: ref.token, baseUrl: ref.baseUrl, fetch: ref.fetch };
}
