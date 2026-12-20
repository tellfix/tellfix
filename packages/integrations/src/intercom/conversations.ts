import { errorMessage, type DeliveryResult, type Destination, type FetchLike } from "../destination.ts";
import { renderTicketHtml, type Ticket, type TicketLinks } from "../ticket.ts";
import {
  INTERCOM_APP_URL,
  IntercomApiError,
  idOf,
  intercomErrorMessage,
  intercomPost,
  intercomRequest,
  isRecord,
  seg,
  str,
} from "./client.ts";

export interface IntercomConversationsOptions {
  token: string;
  /** The workspace's app id, for links to its conversations. */
  workspaceId: string;
  /** The teammate the note (and an assignment) is from: who connected Intercom. */
  adminId: string;
  /** The team inbox new conversations are assigned to. */
  teamId?: string;
  /** Give the lead the email the site passed to `identify()`, so Intercom
   *  (its auto-replies, and teammates answering) emails that address. Nothing
   *  proves the address is the sender's, so this is off unless the project
   *  has chosen to email its reporters. Off: the lead has a name only, and
   *  the email is still in the report's note for teammates. */
  emailLead?: boolean;
  apiUrl?: string;
  /** Where links to conversations point. https://app.intercom.com by default. */
  appUrl?: string;
  fetch?: FetchLike;
}

/** Intercom attaches up to this many image links to one reply. */
const ATTACHMENTS_MAX = 10;

/** Images Intercom attaches to the note, from the report's public links. */
const IMAGES = ["screenshot", "crop"] as const satisfies ReadonlyArray<keyof TicketLinks>;

/**
 * A destination that makes one Intercom conversation per report, as though
 * the person who sent it had written in: its first message is what they
 * typed (or said), from a new lead with the name the site gave
 * `Tellfix.identify()`, and its email when `emailLead` says so, so a teammate
 * can answer them. It is never matched to
 * a contact the workspace already has: nothing proves who a report is from
 * (a visitor can call `identify()` with anyone's email), and a report must
 * not read as a known customer's message. The whole report (the page, the
 * browser, console errors, failed requests, links) follows as an internal
 * note from the teammate who connected Intercom, with the screenshot
 * attached, so only teammates see it. The conversation is then assigned to
 * the team inbox the destination picked.
 */
export function intercomConversations(options: IntercomConversationsOptions): Destination {
  const opts = { token: options.token, apiUrl: options.apiUrl, fetch: options.fetch };
  return {
    kind: "intercom",
    async deliver(ticket: Ticket): Promise<DeliveryResult> {
      let conversationId: string;
      try {
        const contact = await contactFor(opts, ticket, options.emailLead ?? false);
        const { title, body } = renderTicketHtml(ticket);
        // Empty text (a voice report) falls back to what was said.
        const message = ticket.text?.trim() || ticket.transcript?.trim() || title;
        const res = await intercomRequest({
          method: "POST",
          path: "/conversations",
          body: { from: { type: contact.role === "lead" ? "lead" : "user", id: contact.id }, body: message },
          ...opts,
        });
        if (res.status !== 200)
          return { ok: false, status: res.status, error: intercomErrorMessage(res.status, res.body) };
        // A message, naming the conversation it started (newer versions answer the conversation itself).
        const b = isRecord(res.body) ? res.body : {};
        const id = idOf(b.conversation_id) ?? (str(b.type) === "conversation" ? idOf(b.id) : undefined);
        if (!id) return { ok: false, status: res.status, error: "Intercom returned an unexpected conversation body" };
        conversationId = id;
        // The conversation is there either way: a note or an assignment Intercom refuses is logged.
        const attachments = IMAGES.flatMap((k) => (ticket.links[k] ? [ticket.links[k]] : [])).slice(0, ATTACHMENTS_MAX);
        await intercomPost(
          `/conversations/${seg(id)}/reply`,
          {
            message_type: "note",
            type: "admin",
            admin_id: options.adminId,
            body: `<p><b>${escapeHtml(title)}</b></p>${body}`,
            ...(attachments.length > 0 && { attachment_urls: attachments }),
          },
          opts,
        ).catch((err: unknown) =>
          console.error(
            `[integrations] Intercom would not add the report's note to conversation ${id}:`,
            errorMessage(err),
          ),
        );
        if (options.teamId) {
          await intercomPost(
            `/conversations/${seg(id)}/parts`,
            // `type` is what the assignee is: a team inbox here, not a teammate.
            { message_type: "assignment", type: "team", admin_id: options.adminId, assignee_id: options.teamId },
            opts,
          ).catch((err: unknown) =>
            console.error(`[integrations] Intercom would not assign conversation ${id}:`, errorMessage(err)),
          );
        }
      } catch (err) {
        if (err instanceof IntercomApiError) return { ok: false, status: err.status, error: err.message };
        return { ok: false, error: errorMessage(err) };
      }
      return {
        ok: true,
        externalId: conversationId,
        url: intercomConversationUrl(options.workspaceId, conversationId, options.appUrl),
      };
    },
  };
}

interface Contact {
  id: string;
  role: string;
}

/** An email Intercom will take. The site's identity is any string. */
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** A new lead for the report's sender: their name, and (with `withEmail`)
 *  their email when it is one. Intercom refuses an email an archived or blocked contact has with
 *  a 409; the lead is then made without it. Throws `IntercomApiError`. */
async function contactFor(
  opts: { token: string; apiUrl?: string; fetch?: FetchLike },
  ticket: Ticket,
  withEmail: boolean,
): Promise<Contact> {
  const identity = ticket.metadata.identity;
  const email = withEmail ? identity?.email?.trim() : undefined;
  const name = identity?.name?.trim();
  const lead = { role: "lead", ...(name && { name }) };
  let made: unknown;
  try {
    made = await intercomPost("/contacts", { ...lead, ...(email && EMAIL.test(email) && { email }) }, opts);
  } catch (err) {
    if (!(err instanceof IntercomApiError) || err.status !== 409) throw err;
    made = await intercomPost("/contacts", lead, opts);
  }
  const id = isRecord(made) ? idOf(made.id) : undefined;
  if (!id) throw new IntercomApiError(502, { errors: [{ message: "Intercom returned an unexpected contact body" }] });
  return { id, role: "lead" };
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** Where a teammate opens a conversation. */
export function intercomConversationUrl(
  workspaceId: string,
  conversationId: string,
  appUrl = INTERCOM_APP_URL,
): string {
  return `${appUrl}/a/inbox/${seg(workspaceId)}/inbox/conversation/${seg(conversationId)}`;
}

/** The workspace and conversation in a link `intercomConversationUrl` made; null for anything else. */
export function parseIntercomConversationUrl(url: string): { workspaceId: string; conversationId: string } | null {
  const match = /\/a\/inbox\/([A-Za-z0-9_-]+)\/inbox\/conversation\/([A-Za-z0-9_-]+)$/.exec(url);
  return match?.[1] && match[2] ? { workspaceId: match[1], conversationId: match[2] } : null;
}

/** Where a conversation is now, as far as sync cares: Intercom's `state` is
 *  `open`, `closed` or `snoozed`, and only closed is done. */
export interface IntercomConversationNow {
  id: string;
  state: string;
}

export interface IntercomConversationRef {
  conversationId: string;
  token: string;
  apiUrl?: string;
  fetch?: FetchLike;
}

export type IntercomResult<T> = ({ ok: true } & T) | { ok: false; status?: number; error: string };

/** The conversation as it is now. `status` is Intercom's on failure. */
export async function getIntercomConversation(
  ref: IntercomConversationRef,
): Promise<IntercomResult<{ conversation: IntercomConversationNow }>> {
  let res;
  try {
    res = await intercomRequest({
      method: "GET",
      path: `/conversations/${seg(ref.conversationId)}?display_as=plaintext`,
      ...via(ref),
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: intercomErrorMessage(res.status, res.body) };
  const b = isRecord(res.body) ? res.body : {};
  const id = idOf(b.id);
  const state = str(b.state) ?? (b.open === true ? "open" : b.open === false ? "closed" : undefined);
  if (!id || !state)
    return { ok: false, status: res.status, error: "Intercom returned an unexpected conversation body" };
  return { ok: true, conversation: { id, state } };
}

/** Closes a conversation, or opens it again, as `adminId`. */
export async function setIntercomConversationOpen(
  ref: IntercomConversationRef,
  change: { open: boolean; adminId: string },
): Promise<IntercomResult<object>> {
  let res;
  try {
    res = await intercomRequest({
      method: "POST",
      path: `/conversations/${seg(ref.conversationId)}/parts`,
      body: { message_type: change.open ? "open" : "close", type: "admin", admin_id: change.adminId },
      ...via(ref),
    });
  } catch (err) {
    return { ok: false, error: errorMessage(err) };
  }
  if (res.status !== 200) return { ok: false, status: res.status, error: intercomErrorMessage(res.status, res.body) };
  return { ok: true };
}

function via(ref: IntercomConversationRef) {
  return { token: ref.token, apiUrl: ref.apiUrl, fetch: ref.fetch };
}
