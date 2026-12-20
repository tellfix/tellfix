import { describe, expect, it } from "vitest";

import { fakeFetch } from "../test/fake-fetch.ts";
import type { Ticket, TicketFile } from "../ticket.ts";
import {
  getZendeskTicket,
  isZendeskDone,
  parseZendeskTicketUrl,
  setZendeskTicketStatus,
  zendeskTickets,
  zendeskTicketUrl,
  type ZendeskTicketsOptions,
} from "./tickets.ts";

const ticket: Ticket = {
  id: "iss_1",
  createdAt: "2026-12-11T09:30:00.000Z",
  text: "Save does nothing <b>at all</b>",
  metadata: {
    url: "https://app.example.com/",
    title: "Example",
    viewport: { width: 800, height: 600 },
    devicePixelRatio: 1,
    userAgent: "UA",
    language: "en",
    timezone: "UTC",
    consoleErrors: ["TypeError: x is undefined"],
    identity: { name: "Ada Lovelace", email: "ada@example.com" },
  },
  links: {
    dashboard: "https://app.tellfix.app/i/1",
    screenshot: "https://api.tellfix.app/f/shot",
  },
};

const base: ZendeskTicketsOptions = { token: "zd-token", baseUrl: "https://acme.zendesk.com" };

function file(name: string): TicketFile {
  return { name, contentType: "image/png", load: async () => new Uint8Array([1, 2, 3]) };
}

const created = { status: 201, body: { ticket: { id: 4321, status: "new" } } };

type Body = { ticket: Record<string, unknown> & { comment: Record<string, unknown> } };

describe("zendeskTickets", () => {
  it("makes a ticket with the report as an internal note, and links it", async () => {
    const fetch = fakeFetch(created);
    const dest = zendeskTickets({ ...base, groupId: "77", tags: ["feedback", " ", "tellfix"], fetch });
    const result = await dest.deliver(ticket);

    expect(dest.kind).toBe("zendesk");
    expect(result).toEqual({ ok: true, externalId: "4321", url: "https://acme.zendesk.com/agent/tickets/4321" });
    const call = fetch.calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe("https://acme.zendesk.com/api/v2/tickets");
    expect(call.headers.authorization).toBe("Bearer zd-token");
    const body = call.body as Body;
    // Never the reporter: nothing proves who sent it, and Zendesk would email them.
    expect(body.ticket.requester).toBeUndefined();
    expect(body.ticket).toMatchObject({
      group_id: 77,
      tags: ["tellfix", "feedback"],
    });
    expect(body.ticket.subject).toContain("Save does nothing");
    expect(body.ticket.comment.public).toBe(false);
    // HTML, with the report's text escaped and the console error in it.
    expect(body.ticket.comment.html_body).toContain("&lt;b&gt;at all&lt;/b&gt;");
    expect(body.ticket.comment.html_body).toContain("TypeError: x is undefined");
    expect(body.ticket.comment.html_body).toContain("https://api.tellfix.app/f/shot");
    expect(body.ticket.comment.uploads).toBeUndefined();
  });

  it("uploads the files first, attaches them by token and links Zendesk's copies", async () => {
    const fetch = fakeFetch(
      {
        status: 201,
        body: {
          upload: { token: "up-crop", attachment: { content_url: "https://acme.zendesk.com/attachments/crop.png" } },
        },
      },
      {
        status: 201,
        body: {
          upload: { token: "up-shot", attachment: { content_url: "https://acme.zendesk.com/attachments/shot.png" } },
        },
      },
      created,
    );
    const withFiles = {
      ...ticket,
      links: { ...ticket.links, crop: "https://api.tellfix.app/f/crop" },
      files: { crop: file("crop.png"), screenshot: file("shot.png") },
    };
    const result = await zendeskTickets({ ...base, fetch }).deliver(withFiles);

    expect(result.ok).toBe(true);
    expect(fetch.calls[0]!.url).toBe("https://acme.zendesk.com/api/v2/uploads?filename=crop.png");
    expect(fetch.calls[0]!.headers["content-type"]).toBe("image/png");
    expect(fetch.calls[0]!.body).toEqual(new Uint8Array([1, 2, 3]));
    const comment = (fetch.calls[2]!.body as Body).ticket.comment;
    expect(comment.uploads).toEqual(["up-crop", "up-shot"]);
    expect(comment.html_body).toContain("https://acme.zendesk.com/attachments/shot.png");
    expect(comment.html_body).not.toContain("https://api.tellfix.app/f/shot");
  });

  it("keeps a file's public link when its upload fails", async () => {
    const fetch = fakeFetch({ status: 413, body: { error: "too big" } }, created);
    const result = await zendeskTickets({ ...base, fetch }).deliver({
      ...ticket,
      files: { screenshot: file("shot.png") },
    });
    expect(result.ok).toBe(true);
    const comment = (fetch.calls[1]!.body as Body).ticket.comment;
    expect(comment.uploads).toBeUndefined();
    expect(comment.html_body).toContain("https://api.tellfix.app/f/shot");
  });

  it("returns Zendesk's error and status when it won't make the ticket", async () => {
    const fetch = fakeFetch({ status: 401, body: { error: "Couldn't authenticate you" } });
    expect(await zendeskTickets({ ...base, fetch }).deliver(ticket)).toEqual({
      ok: false,
      status: 401,
      error: "Zendesk rejected the token (Couldn't authenticate you)",
    });
    const invalid = fakeFetch({
      status: 422,
      body: {
        error: "RecordInvalid",
        description: "Record validation errors",
        details: { subject: [{ description: "Subject: is too long" }] },
      },
    });
    expect(await zendeskTickets({ ...base, fetch: invalid }).deliver(ticket)).toMatchObject({
      ok: false,
      status: 422,
      error: "Record validation errors: Subject: is too long",
    });
  });
});

describe("ticket links", () => {
  it("round-trip", () => {
    const url = zendeskTicketUrl("https://acme.zendesk.com", "99");
    expect(url).toBe("https://acme.zendesk.com/agent/tickets/99");
    expect(parseZendeskTicketUrl(url)).toBe("99");
    expect(parseZendeskTicketUrl("https://acme.zendesk.com/agent/tickets/99/events")).toBeNull();
  });

  it("solved and closed are done", () => {
    expect(["new", "open", "pending", "hold", "solved", "closed"].filter(isZendeskDone)).toEqual(["solved", "closed"]);
  });
});

describe("status", () => {
  const ref = { ticketId: "99", token: "zd-token", baseUrl: "https://acme.zendesk.com" };

  it("reads a ticket's status and assignee", async () => {
    const fetch = fakeFetch({ status: 200, body: { ticket: { id: 99, status: "solved", assignee_id: 5 } } });
    expect(await getZendeskTicket({ ...ref, fetch })).toEqual({
      ok: true,
      ticket: { id: "99", status: "solved", assigneeId: "5" },
    });
    expect(fetch.calls[0]!.url).toBe("https://acme.zendesk.com/api/v2/tickets/99");
  });

  it("sets a status, assigning when asked", async () => {
    const fetch = fakeFetch({ status: 200, body: { ticket: { id: 99 } } });
    expect(await setZendeskTicketStatus({ ...ref, fetch }, { status: "solved", assigneeId: "5" })).toEqual({
      ok: true,
    });
    expect(fetch.calls[0]!.method).toBe("PUT");
    expect(fetch.calls[0]!.body).toEqual({ ticket: { status: "solved", assignee_id: 5 } });
  });

  it("says why it couldn't", async () => {
    const fetch = fakeFetch({
      status: 422,
      body: { error: "RecordInvalid", description: "closed prevents ticket update" },
    });
    expect(await setZendeskTicketStatus({ ...ref, fetch }, { status: "open" })).toEqual({
      ok: false,
      status: 422,
      error: "closed prevents ticket update",
    });
  });
});
