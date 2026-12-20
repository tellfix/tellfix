import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import type { Ticket } from "../ticket.ts";
import {
  getIntercomConversation,
  intercomConversations,
  intercomConversationUrl,
  parseIntercomConversationUrl,
  setIntercomConversationOpen,
  type IntercomConversationsOptions,
} from "./conversations.ts";

const ticket: Ticket = {
  id: "iss_1",
  createdAt: "2026-12-11T09:30:00.000Z",
  text: "Checkout button is grey",
  metadata: {
    url: "https://app.example.com/checkout",
    title: "Checkout",
    viewport: { width: 800, height: 600 },
    devicePixelRatio: 1,
    userAgent: "UA",
    language: "en",
    timezone: "UTC",
    consoleErrors: ["TypeError: cart is null"],
    identity: { id: "u_42", email: "ada@example.com", name: "Ada" },
  },
  links: {
    dashboard: "https://app.tellfix.app/i/1",
    screenshot: "https://api.tellfix.app/f/shot",
    crop: "https://api.tellfix.app/f/crop",
  },
};

const base: IntercomConversationsOptions = { token: "ic-token", workspaceId: "abc123", adminId: "991" };

const lead = { status: 200, body: { type: "contact", id: "c_1", role: "lead" } };
const message = { status: 200, body: { type: "user_message", id: "msg_1", conversation_id: "777" } };
const ok = { status: 200, body: { type: "conversation", id: "777" } };

type Body = Record<string, unknown>;

describe("intercomConversations", () => {
  it("starts a voice report's conversation with what was said, when nothing was typed", async () => {
    const fetch = fakeFetch(lead, message, ok);
    await intercomConversations({ ...base, fetch }).deliver({
      ...ticket,
      text: "  ",
      transcript: "The pay button does nothing",
    });
    expect(fetch.calls[1]!.body).toMatchObject({ body: "The pay button does nothing" });
  });

  it("starts a conversation from a new lead for the reporter, notes the report with the screenshot, and links it", async () => {
    const fetch = fakeFetch(lead, message, ok, ok);
    const dest = intercomConversations({ ...base, teamId: "55", emailLead: true, fetch });
    const result = await dest.deliver(ticket);

    expect(dest.kind).toBe("intercom");
    expect(result).toEqual({
      ok: true,
      externalId: "777",
      url: "https://app.intercom.com/a/inbox/abc123/inbox/conversation/777",
    });
    const [contact, create, note, assign] = fetch.calls;
    expect(contact!.url).toBe("https://api.intercom.io/contacts");
    expect(contact!.headers.authorization).toBe("Bearer ic-token");
    expect(contact!.headers["intercom-version"]).toBe("2.11");
    // Never the site's id, and never matched to a contact the workspace has: nothing proves who sent it.
    expect(contact!.body).toEqual({ role: "lead", name: "Ada", email: "ada@example.com" });
    expect(fetch.calls.some((c) => c.url.endsWith("/contacts/search"))).toBe(false);
    expect(create!.url).toBe("https://api.intercom.io/conversations");
    expect(create!.body).toEqual({ from: { type: "lead", id: "c_1" }, body: "Checkout button is grey" });
    expect(note!.url).toBe("https://api.intercom.io/conversations/777/reply");
    const n = note!.body as Body;
    expect(n).toMatchObject({ message_type: "note", type: "admin", admin_id: "991" });
    expect(n.attachment_urls).toEqual(["https://api.tellfix.app/f/shot", "https://api.tellfix.app/f/crop"]);
    expect(n.body).toContain("TypeError: cart is null");
    expect(assign!.url).toBe("https://api.intercom.io/conversations/777/parts");
    // `type` names what the assignee is: a team, by the teammate who connected.
    expect(assign!.body).toEqual({ message_type: "assignment", type: "team", admin_id: "991", assignee_id: "55" });
  });

  it("gives the lead no email unless the project emails its reporters, and keeps the email in the note", async () => {
    const fetch = fakeFetch(lead, message, ok);
    expect((await intercomConversations({ ...base, fetch }).deliver(ticket)).ok).toBe(true);
    // Nothing proves the address is the sender's: Intercom must not email it.
    expect(fetch.calls[0]!.body).toEqual({ role: "lead", name: "Ada" });
    expect((fetch.calls[2]!.body as Body).body).toContain("ada@example.com");
  });

  it("leaves out an email that isn't one, and one an archived contact holds", async () => {
    const notEmail = fakeFetch(lead, message, ok);
    const jdoe = { ...ticket, metadata: { ...ticket.metadata, identity: { name: "J Doe", email: "jdoe" } } };
    expect((await intercomConversations({ ...base, emailLead: true, fetch: notEmail }).deliver(jdoe)).ok).toBe(true);
    expect(notEmail.calls[0]!.body).toEqual({ role: "lead", name: "J Doe" });

    const conflict = {
      status: 409,
      body: {
        type: "error.list",
        errors: [{ code: "conflict", message: "A contact matching those details already exists" }],
      },
    };
    const archived = fakeFetch(conflict, lead, message, ok);
    expect((await intercomConversations({ ...base, emailLead: true, fetch: archived }).deliver(ticket)).ok).toBe(true);
    expect(archived.calls[1]!.body).toEqual({ role: "lead", name: "Ada" });
  });

  it("starts an anonymous report from a new lead", async () => {
    const fetch = fakeFetch({ status: 200, body: { type: "contact", id: "lead_1", role: "lead" } }, message, ok);
    const anonymous = { ...ticket, metadata: { ...ticket.metadata, identity: undefined } };
    const result = await intercomConversations({ ...base, fetch }).deliver(anonymous);
    expect(result.ok).toBe(true);
    expect(fetch.calls[0]!.body).toEqual({ role: "lead" });
    expect((fetch.calls[1]!.body as Body).from).toEqual({ type: "lead", id: "lead_1" });
  });

  it("takes the conversation's id, never the message's", async () => {
    const bare = fakeFetch(lead, { status: 200, body: { type: "user_message", id: "403918330" } });
    expect((await intercomConversations({ ...base, fetch: bare }).deliver(ticket)).ok).toBe(false);
    const conversation = fakeFetch(lead, { status: 200, body: { type: "conversation", id: "888" } }, ok);
    expect(await intercomConversations({ ...base, fetch: conversation }).deliver(ticket)).toMatchObject({
      ok: true,
      externalId: "888",
    });
  });

  it("is filed even when Intercom won't take the note", async () => {
    const fetch = fakeFetch(lead, message, {
      status: 400,
      body: { type: "error.list", errors: [{ code: "parameter_invalid", message: "Bad URL" }] },
    });
    expect((await intercomConversations({ ...base, fetch }).deliver(ticket)).ok).toBe(true);
  });

  it("returns Intercom's error and status when it won't start the conversation", async () => {
    const fetch = fakeFetch({
      status: 401,
      body: { type: "error.list", errors: [{ code: "unauthorized", message: "Access Token Invalid" }] },
    });
    expect(await intercomConversations({ ...base, fetch }).deliver(ticket)).toEqual({
      ok: false,
      status: 401,
      error: "Intercom rejected the token (Access Token Invalid)",
    });
  });
});

describe("conversation links", () => {
  it("round-trip", () => {
    const url = intercomConversationUrl("abc123", "777");
    expect(parseIntercomConversationUrl(url)).toEqual({ workspaceId: "abc123", conversationId: "777" });
    expect(parseIntercomConversationUrl("https://app.intercom.com/a/inbox/abc/inbox/conversation/")).toBeNull();
  });
});

describe("status", () => {
  const ref = { conversationId: "777", token: "ic-token" };

  it("reads the conversation's state", async () => {
    const fetch = fakeFetch({ status: 200, body: { type: "conversation", id: "777", state: "closed", open: false } });
    expect(await getIntercomConversation({ ...ref, fetch })).toEqual({
      ok: true,
      conversation: { id: "777", state: "closed" },
    });
  });

  it("closes and reopens as the admin", async () => {
    const fetch = fakeFetch(ok, ok);
    expect(await setIntercomConversationOpen({ ...ref, fetch }, { open: false, adminId: "991" })).toEqual({ ok: true });
    expect(await setIntercomConversationOpen({ ...ref, fetch }, { open: true, adminId: "991" })).toEqual({ ok: true });
    expect(fetch.calls.map((c) => (c.body as Body).message_type)).toEqual(["close", "open"]);
    expect(fetch.calls[0]!.url).toBe("https://api.intercom.io/conversations/777/parts");
  });
});
