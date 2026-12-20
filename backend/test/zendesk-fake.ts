import { signZendeskWebhook } from "@tellfix/integrations";
import { vi } from "vitest";

import { app } from "../src/app.ts";
import { testEnv } from "./env.ts";

export interface ZendeskCall {
  method: string;
  host: string;
  path: string;
  /** Parsed JSON, or the size of an upload's bytes. */
  body: unknown;
}

type Reply = { status: number; body?: unknown };

export const ZD_TOKEN = "zd-fake-token";
export const ZD_USER = { id: 501, name: "Grace Hopper", email: "grace@acme.test" };

export interface ZendeskTicket {
  id: number;
  status: string;
  assigneeId: number | null;
  subject: string;
  comment: Record<string, unknown>;
  requester?: { email: string; name: string };
  groupId?: number;
  tags: string[];
}

interface Hook {
  id: string;
  endpoint: string;
  status: string;
  secret: string;
}

/**
 * Stubs global fetch with the slice of Zendesk's API the backend calls, for
 * every account (`<subdomain>.zendesk.com`): one person (Grace, an admin
 * unless `role` says otherwise) and two groups. Only the token
 * "zd-fake-token" is accepted, and only the code "good-code" with the test
 * client's credentials and a PKCE verifier. Requests to any other host go to
 * the real fetch. Returns the recorded calls, and the tickets, webhooks and
 * triggers, which a test can change.
 */
export function fakeZendesk(
  opts: {
    rejectAll?: boolean;
    failUploads?: boolean;
    role?: string;
    failTriggers?: boolean;
    failTriggerDelete?: string;
  } = {},
) {
  const calls: ZendeskCall[] = [];
  const tickets = new Map<number, ZendeskTicket>();
  const hooks = new Map<string, Hook>();
  const triggers = new Map<string, { title: string; webhookId: string; conditions: unknown }>();
  let nextTicket = 101;
  let nextHook = 1;
  let nextUpload = 1;
  let nextTrigger = 901;

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.host.endsWith(".zendesk.com")) return realFetch(input, init);
    const method = init?.method ?? "GET";
    const raw = init?.body;
    const body =
      raw instanceof Uint8Array
        ? { bytes: raw.length }
        : typeof raw === "string"
          ? (JSON.parse(raw) as unknown)
          : undefined;
    calls.push({ method, host: url.host, path: url.pathname + url.search, body });
    // Unreachable, as a timeout is: fetch throws rather than answering.
    if (opts.failTriggers && url.pathname === "/api/v2/triggers") throw new TypeError("fetch failed");
    if (
      method === "DELETE" &&
      opts.failTriggerDelete &&
      url.pathname === `/api/v2/triggers/${opts.failTriggerDelete}`
    ) {
      return new Response(JSON.stringify({ error: "InternalError" }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    const reply = route(method, url, body, new Headers(init?.headers).get("authorization"));
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  });

  const ticketBody = (t: ZendeskTicket) => ({
    id: t.id,
    status: t.status,
    assignee_id: t.assigneeId,
    subject: t.subject,
    tags: t.tags,
  });

  function route(method: string, url: URL, body: unknown, authorization: string | null): Reply {
    const p = url.pathname;
    if (method === "POST" && p === "/oauth/tokens") {
      const b = body as Record<string, string>;
      const ok =
        b.client_id === testEnv.ZENDESK_CLIENT_ID &&
        b.client_secret === testEnv.ZENDESK_CLIENT_SECRET &&
        b.code === "good-code" &&
        b.grant_type === "authorization_code" &&
        Boolean(b.code_verifier);
      return ok
        ? { status: 200, body: { access_token: ZD_TOKEN, token_type: "bearer", scope: "read write" } }
        : {
            status: 400,
            body: { error: "invalid_grant", error_description: "The provided authorization grant is invalid" },
          };
    }
    if (opts.rejectAll || authorization !== `Bearer ${ZD_TOKEN}`)
      return { status: 401, body: { error: "Couldn't authenticate you" } };
    const admin = (opts.role ?? "admin") === "admin";
    if (method === "GET" && p === "/api/v2/users/me")
      return { status: 200, body: { user: { ...ZD_USER, role: opts.role ?? "admin" } } };
    if (method === "GET" && p === "/api/v2/groups/assignable") {
      return {
        status: 200,
        body: {
          groups: [
            { id: 2, name: "Support" },
            { id: 3, name: "Billing" },
          ],
          meta: { has_more: false },
        },
      };
    }
    if (method === "POST" && p === "/api/v2/uploads") {
      if (opts.failUploads) return { status: 500, body: { error: "Upload failed" } };
      const n = nextUpload++;
      const name = url.searchParams.get("filename");
      return {
        status: 201,
        body: {
          upload: {
            token: `up${n}`,
            attachment: { content_url: `https://${url.host}/attachments/token/a${n}/?name=${name}` },
          },
        },
      };
    }
    if (method === "POST" && p === "/api/v2/tickets") {
      const b = (body as { ticket: Record<string, unknown> }).ticket;
      const t: ZendeskTicket = {
        id: nextTicket++,
        status: "new",
        assigneeId: null,
        subject: String(b.subject),
        comment: b.comment as Record<string, unknown>,
        ...(b.requester !== undefined && { requester: b.requester as ZendeskTicket["requester"] & object }),
        ...(typeof b.group_id === "number" && { groupId: b.group_id }),
        tags: (b.tags as string[] | undefined) ?? [],
      };
      tickets.set(t.id, t);
      return { status: 201, body: { ticket: ticketBody(t) } };
    }
    const one = /^\/api\/v2\/tickets\/(\d+)$/.exec(p);
    if (one) {
      const t = tickets.get(Number(one[1]));
      if (!t) return { status: 404, body: { error: "RecordNotFound", description: "Not found" } };
      if (method === "PUT") {
        const b = (body as { ticket: { status?: string; assignee_id?: number } }).ticket;
        if (t.status === "closed")
          return {
            status: 422,
            body: {
              error: "RecordInvalid",
              description: "Record validation errors",
              details: { status: [{ description: "Status: closed prevents ticket update" }] },
            },
          };
        if (b.assignee_id !== undefined) t.assigneeId = b.assignee_id;
        if (b.status === "solved" && t.assigneeId === null) {
          return {
            status: 422,
            body: {
              error: "RecordInvalid",
              description: "Record validation errors",
              details: { assignee: [{ description: "Assignee: is required when solving a ticket" }] },
            },
          };
        }
        if (b.status) t.status = b.status;
      }
      return { status: 200, body: { ticket: ticketBody(t) } };
    }
    if (method === "POST" && p === "/api/v2/webhooks") {
      if (!admin)
        return { status: 403, body: { errors: [{ code: "Forbidden", title: "You do not have access to this page" }] } };
      const b = (body as { webhook: { endpoint: string } }).webhook;
      const hook = { id: `01WH${nextHook}`, endpoint: b.endpoint, status: "active", secret: `zdsec-${nextHook}` };
      nextHook++;
      hooks.set(hook.id, hook);
      return { status: 201, body: { webhook: { id: hook.id, endpoint: hook.endpoint, status: hook.status } } };
    }
    const secret = /^\/api\/v2\/webhooks\/(\w+)\/signing_secret$/.exec(p);
    if (secret && method === "GET") {
      const hook = hooks.get(secret[1]!);
      return hook
        ? { status: 200, body: { signing_secret: { algorithm: "SHA256", secret: hook.secret } } }
        : { status: 404, body: { errors: [{ title: "Not found" }] } };
    }
    const hook = /^\/api\/v2\/webhooks\/(\w+)$/.exec(p);
    if (hook) {
      const found = hooks.get(hook[1]!);
      if (!found) return { status: 404, body: { errors: [{ title: "Not found" }] } };
      if (method === "DELETE") {
        if ([...triggers.values()].some((t) => t.webhookId === found.id)) {
          return { status: 400, body: { errors: [{ title: "Webhook is used by a trigger" }] } };
        }
        hooks.delete(found.id);
        return { status: 204 };
      }
      return { status: 200, body: { webhook: { id: found.id, endpoint: found.endpoint, status: found.status } } };
    }
    if (method === "POST" && p === "/api/v2/triggers") {
      if (!admin) return { status: 403, body: { error: "Forbidden" } };
      const b = (body as { trigger: { title: string; conditions: unknown; actions: Array<{ value: string[] }> } })
        .trigger;
      const id = String(nextTrigger++);
      triggers.set(id, { title: b.title, webhookId: b.actions[0]!.value[0]!, conditions: b.conditions });
      return { status: 201, body: { trigger: { id: Number(id), title: b.title } } };
    }
    const trigger = /^\/api\/v2\/triggers\/(\d+)$/.exec(p);
    if (trigger && method === "GET") {
      return triggers.has(trigger[1]!)
        ? { status: 200, body: { trigger: { id: Number(trigger[1]), active: true } } }
        : { status: 404, body: { error: "RecordNotFound" } };
    }
    if (trigger && method === "DELETE")
      return triggers.delete(trigger[1]!) ? { status: 204 } : { status: 404, body: { error: "RecordNotFound" } };
    return { status: 404, body: { error: `No route for ${method} ${p}` } };
  }

  return {
    calls,
    tickets,
    hooks,
    triggers,
    /** Each status a ticket was set to. */
    moves: () =>
      calls
        .filter((c) => c.method === "PUT" && /^\/api\/v2\/tickets\/\d+$/.test(c.path))
        .map((c) => ({ path: c.path, ...(c.body as { ticket: object }).ticket })),
  };
}

/** A trigger's delivery, signed as Zendesk signs it, to a destination's
 *  address. `webhookId` is the webhook Zendesk names in its header: the
 *  destination's own unless given. */
export async function sendZendeskEvent(
  connectionId: string,
  projectId: string,
  body: object,
  secret: string,
  at = new Date().toISOString(),
  opts: { webhookId?: string; via?: { request: typeof app.request } } = {},
) {
  const raw = JSON.stringify(body);
  return (opts.via ?? app).request(`/webhooks/zendesk/${connectionId}/${projectId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(opts.webhookId && { "x-zendesk-webhook-id": opts.webhookId }),
      "x-zendesk-webhook-signature": await signZendeskWebhook(raw, at, secret),
      "x-zendesk-webhook-signature-timestamp": at,
    },
    body: raw,
  });
}
