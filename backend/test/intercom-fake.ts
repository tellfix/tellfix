import { signIntercomWebhook } from "@tellfix/integrations";
import { vi } from "vitest";

import { app } from "../src/app.ts";
import { testEnv } from "./env.ts";

export interface IntercomCall {
  method: string;
  path: string;
  /** Parsed JSON, or a form as an object. */
  body: unknown;
}

type Reply = { status: number; body?: unknown };

export const IC_TOKEN = "ic-fake-token";
export const IC_ME = {
  type: "admin",
  id: "991",
  name: "Grace Hopper",
  email: "grace@acme.test",
  app: { id_code: "ws1", name: "Acme" },
};

export interface IntercomContact {
  id: string;
  role: string;
  email?: string;
  external_id?: string;
  name?: string;
}

export interface IntercomConversation {
  id: string;
  state: string;
  from: { type: string; id: string };
  body: string;
  /** Notes, assignments, closes and opens, in order. */
  parts: Array<Record<string, unknown>>;
}

/**
 * Stubs global fetch with the slice of Intercom's API the backend calls:
 * one workspace (Acme, `ws1`), its admin Grace (991), and two teams. Only the
 * token "ic-fake-token" is accepted, and only the code "good-code" with the
 * test app's credentials. Requests to any other host go to the real fetch.
 * Returns the recorded calls, and the contacts and conversations, which a
 * test can change.
 */
export function fakeIntercom(opts: { rejectAll?: boolean; me?: typeof IC_ME } = {}) {
  const calls: IntercomCall[] = [];
  const contacts = new Map<string, IntercomContact>();
  const conversations = new Map<string, IntercomConversation>();
  let nextContact = 1;
  let nextConversation = 7001;

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "api.intercom.io") return realFetch(input, init);
    const method = init?.method ?? "GET";
    // The token exchange sends its form as bytes.
    const raw =
      typeof init?.body === "string"
        ? init.body
        : init?.body instanceof Uint8Array
          ? new TextDecoder().decode(init.body)
          : undefined;
    let body: unknown;
    if (raw !== undefined) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = Object.fromEntries(new URLSearchParams(raw));
      }
    }
    calls.push({ method, path: url.pathname + url.search, body });
    const reply = route(method, url, body, new Headers(init?.headers).get("authorization"));
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  });

  const unauthorized = {
    status: 401,
    body: { type: "error.list", errors: [{ code: "unauthorized", message: "Access Token Invalid" }] },
  };
  const notFound = {
    status: 404,
    body: { type: "error.list", errors: [{ code: "not_found", message: "Resource Not Found" }] },
  };

  function route(method: string, url: URL, body: unknown, authorization: string | null): Reply {
    const p = url.pathname;
    if (method === "POST" && p === "/auth/eagle/token") {
      const b = body as Record<string, string>;
      const ok =
        b.client_id === testEnv.INTERCOM_CLIENT_ID &&
        b.client_secret === testEnv.INTERCOM_CLIENT_SECRET &&
        b.code === "good-code";
      return ok
        ? { status: 200, body: { token_type: "Bearer", token: IC_TOKEN, access_token: IC_TOKEN } }
        : { status: 400, body: { type: "error.list", errors: [{ code: "invalid_grant", message: "Code invalid" }] } };
    }
    if (opts.rejectAll || authorization !== `Bearer ${IC_TOKEN}`) return unauthorized;
    if (method === "GET" && p === "/me") return { status: 200, body: opts.me ?? IC_ME };
    if (method === "GET" && p === "/teams") {
      return {
        status: 200,
        body: {
          type: "team.list",
          teams: [
            { type: "team", id: "55", name: "Support" },
            { type: "team", id: "56", name: "Billing" },
          ],
        },
      };
    }
    if (method === "POST" && p === "/contacts/search") {
      const q = (body as { query: { field: "email" | "external_id"; value: string } }).query;
      const data = [...contacts.values()].filter((c) => c[q.field] === q.value);
      return { status: 200, body: { type: "list", data, total_count: data.length } };
    }
    if (method === "POST" && p === "/contacts") {
      const b = body as Omit<IntercomContact, "id">;
      const contact = { id: `c${nextContact++}`, ...b };
      contacts.set(contact.id, contact);
      return { status: 200, body: { type: "contact", ...contact } };
    }
    if (method === "POST" && p === "/conversations") {
      const b = body as { from: { type: string; id: string }; body: string };
      if (!contacts.has(b.from.id)) return notFound;
      const conversation = { id: String(nextConversation++), state: "open", from: b.from, body: b.body, parts: [] };
      conversations.set(conversation.id, conversation);
      return {
        status: 200,
        body: { type: "user_message", id: `m${conversation.id}`, conversation_id: conversation.id, body: b.body },
      };
    }
    const part = /^\/conversations\/(\w+)\/(reply|parts)$/.exec(p);
    if (method === "POST" && part) {
      const conversation = conversations.get(part[1]!);
      if (!conversation) return notFound;
      const b = body as Record<string, unknown>;
      // As Intercom: an assignment's `type` is what the assignee is, and the fake's assignees are teams.
      if (b.message_type === "assignment" && b.type !== "team") {
        return {
          status: 400,
          body: { type: "error.list", errors: [{ code: "parameter_invalid", message: "Admin not found" }] },
        };
      }
      conversation.parts.push(b);
      if (b.message_type === "close") conversation.state = "closed";
      if (b.message_type === "open") conversation.state = "open";
      return { status: 200, body: { type: "conversation", id: conversation.id, state: conversation.state } };
    }
    const one = /^\/conversations\/(\w+)$/.exec(p);
    if (method === "GET" && one) {
      const conversation = conversations.get(one[1]!);
      if (!conversation) return notFound;
      return {
        status: 200,
        body: {
          type: "conversation",
          id: conversation.id,
          state: conversation.state,
          open: conversation.state !== "closed",
        },
      };
    }
    return {
      status: 404,
      body: { type: "error.list", errors: [{ code: "not_found", message: `No route for ${method} ${p}` }] },
    };
  }

  return {
    calls,
    contacts,
    conversations,
    /** Each close or open Tellfix sent. */
    moves: () =>
      calls
        .filter(
          (c) =>
            c.method === "POST" &&
            c.path.endsWith("/parts") &&
            ["close", "open"].includes(String((c.body as { message_type?: string }).message_type)),
        )
        .map((c) => ({ path: c.path, type: (c.body as { message_type: string }).message_type })),
  };
}

/** A notification, signed as Intercom signs it, to the app's webhook. */
export async function sendIntercomEvent(
  body: object,
  secret = testEnv.INTERCOM_CLIENT_SECRET!,
  via: { request: typeof app.request } = app,
) {
  const raw = JSON.stringify(body);
  return via.request("/webhooks/intercom", {
    method: "POST",
    headers: { "content-type": "application/json", "x-hub-signature": await signIntercomWebhook(raw, secret) },
    body: raw,
  });
}

/** What Intercom sends when a conversation changes. */
export function conversationEvent(topic: string, conversationId: string, workspaceId = "ws1") {
  return {
    type: "notification_event",
    app_id: workspaceId,
    topic,
    id: "notif_1",
    created_at: Math.floor(Date.now() / 1000),
    data: { type: "notification_event_data", item: { type: "conversation", id: conversationId, state: "closed" } },
  };
}
