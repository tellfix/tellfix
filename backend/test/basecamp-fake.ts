import { vi } from "vitest";

import { app } from "../src/app.ts";
import { testEnv } from "./env.ts";

export interface BasecampCall {
  method: string;
  host: string;
  /** From the host on, with the query. */
  path: string;
  /** Parsed JSON, the token form's fields, or the bytes' length. */
  body: unknown;
  userAgent: string | null;
}

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };

export const BC_TOKEN = "bc-access-1";
export const BC_REFRESH = "bc-refresh-1";
export const BC_IDENTITY = {
  id: 1100,
  first_name: "Ada",
  last_name: "Lovelace",
  email_address: "ada@fabrikam.example",
};
/** Fabrikam, a Basecamp 4 account; and a Basecamp 2 one that isn't offered. */
export const BC_ACCOUNT = {
  product: "bc3",
  id: 999,
  name: "Fabrikam",
  href: "https://3.basecampapi.com/999",
  app_href: "https://3.basecamp.com/999",
};
const BC2_ACCOUNT = {
  product: "bcx",
  id: 998,
  name: "Old Basecamp",
  href: "https://basecamp.com/998/api/v1",
  app_href: "https://basecamp.com/998",
};
const TODOSET = 2010;
const dock = (todoset?: number) => [
  { id: 2011, title: "Message Board", name: "message_board", enabled: true },
  ...(todoset ? [{ id: todoset, title: "To-dos", name: "todoset", enabled: true }] : []),
];
/** Website has the to-do lists; Old is archived; Wiki has no To-dos tool. */
const PROJECTS = [
  { id: 2001, name: "Website", status: "active", dock: dock(TODOSET) },
  { id: 2009, name: "Old", status: "archived", dock: dock(2090) },
  { id: 2008, name: "Wiki", status: "active", dock: dock() },
];
export const BC_TODOLISTS = [
  { id: 2101, title: "Bugs", name: "Bugs" },
  { id: 2102, title: "Ideas", name: "Ideas" },
];

export interface FakeTodo {
  id: number;
  list: number;
  content: string;
  description: string;
  completed: boolean;
  /** "trashed": out of play. */
  status: "active" | "trashed";
}

export interface FakeHook {
  id: number;
  project: number;
  payloadUrl: string;
  types: string[];
  active: boolean;
}

/**
 * Stubs global fetch with the slice of Launchpad and Basecamp's API the
 * backend calls: one person (Ada) with the Fabrikam account (and a Basecamp
 * 2 one), whose Website project has two to-do lists. Every request must
 * name its app in `User-Agent`, or the fake answers 400 as Basecamp does.
 * The token endpoint takes only the code "good-code" (with the test client
 * and the redirect URI) and refresh tokens it handed out; the API takes only
 * the newest access token. Requests to any other host go to the real fetch.
 * `rejectAll`: the API refuses every token, as for a revoked grant.
 * `deadGrant`: the token endpoint refuses refreshes (Launchpad's own error
 * isn't documented: this answers a 400 without `invalid_grant`).
 */
export function fakeBasecamp(
  opts: {
    rejectAll?: boolean;
    deadGrant?: boolean;
    failWebhooks?: boolean;
    failUploads?: boolean;
    refuseAttachments?: boolean;
  } = {},
) {
  const calls: BasecampCall[] = [];
  const todos = new Map<number, FakeTodo>();
  const hooks = new Map<number, FakeHook>();
  const attachments = new Map<string, { name: string; used: boolean }>();
  /** Webhooks Basecamp won't remove (it answers 500). */
  const failDeletes = new Set<number>();
  const state = { access: BC_TOKEN, refreshes: new Set([BC_REFRESH]), issued: 1 };
  let nextTodo = 3001;
  let nextHook = 5001;
  let nextFile = 4001;

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "launchpad.37signals.com" && url.host !== "3.basecampapi.com") return realFetch(input, init);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const raw = init?.body;
    const body =
      raw instanceof Uint8Array
        ? { bytes: raw.byteLength }
        : typeof raw === "string"
          ? url.pathname === "/authorization/token"
            ? Object.fromEntries(new URLSearchParams(raw))
            : (JSON.parse(raw) as unknown)
          : undefined;
    const userAgent = headers.get("user-agent");
    calls.push({ method, host: url.host, path: url.pathname + url.search, body, userAgent });
    const reply: Reply =
      !userAgent || !/\(.+\)/.test(userAgent)
        ? { status: 400, body: "Bad Request: a User-Agent naming your app and how to reach you is required" }
        : url.host === "launchpad.37signals.com"
          ? launchpad(method, url, body as Record<string, string>, headers.get("authorization"))
          : api(method, url, body, headers);
    return new Response(
      reply.body === undefined ? null : typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body),
      {
        status: reply.status,
        headers: { "content-type": "application/json", ...reply.headers },
      },
    );
  });

  function issue(): Reply {
    state.issued++;
    state.access = `bc-access-${state.issued}`;
    const refresh = `bc-refresh-${state.issued}`;
    state.refreshes.add(refresh);
    return {
      status: 200,
      body: { access_token: state.access, token_type: "Bearer", expires_in: 1209600, refresh_token: refresh },
    };
  }

  function launchpad(method: string, url: URL, b: Record<string, string>, authorization: string | null): Reply {
    if (method === "GET" && url.pathname === "/authorization.json") {
      if (opts.rejectAll || authorization !== `Bearer ${state.access}`)
        return { status: 401, body: { error: "OAuth token is invalid" } };
      return {
        status: 200,
        body: { expires_at: "2026-12-30T12:00:00Z", identity: BC_IDENTITY, accounts: [BC2_ACCOUNT, BC_ACCOUNT] },
      };
    }
    if (method !== "POST" || url.pathname !== "/authorization/token")
      return { status: 404, body: { error: "not_found" } };
    if (b.client_id !== testEnv.BASECAMP_CLIENT_ID || b.client_secret !== testEnv.BASECAMP_CLIENT_SECRET) {
      return { status: 401, body: { error: "invalid_client" } };
    }
    if (b.grant_type === "authorization_code") {
      if (b.code !== "good-code" || b.redirect_uri !== `${testEnv.PUBLIC_API_URL}/api/integrations/basecamp/callback`) {
        return { status: 400, body: { error: "invalid_grant" } };
      }
      return issue();
    }
    if (b.grant_type === "refresh_token") {
      if (opts.deadGrant || !state.refreshes.delete(b.refresh_token ?? ""))
        return { status: 400, body: { error: "authorization_expired" } };
      return issue();
    }
    return { status: 400, body: { error: "unsupported_grant_type" } };
  }

  const err = (status: number, error: string): Reply => ({ status, body: { error } });

  function api(method: string, url: URL, body: unknown, headers: Headers): Reply {
    if (opts.rejectAll || headers.get("authorization") !== `Bearer ${state.access}`)
      return err(401, "OAuth token expired (old age)");
    const prefix = `/${BC_ACCOUNT.id}`;
    if (!url.pathname.startsWith(`${prefix}/`)) return err(404, "Account not found");
    const p = url.pathname.slice(prefix.length);
    if (method === "GET" && p === "/projects.json")
      return { status: 200, body: PROJECTS.filter((x) => x.status === "active") };
    const project = /^\/projects\/(\d+)\.json$/.exec(p);
    if (method === "GET" && project) {
      const found = PROJECTS.find((x) => x.id === Number(project[1]));
      return found ? { status: 200, body: found } : err(404, "Not found");
    }
    if (method === "GET" && p === `/todosets/${TODOSET}/todolists.json`) {
      // Two pages, as Basecamp may answer.
      if (url.searchParams.get("page") === "2") return { status: 200, body: BC_TODOLISTS.slice(1) };
      return {
        status: 200,
        body: BC_TODOLISTS.slice(0, 1),
        headers: { link: `<https://3.basecampapi.com${prefix}/todosets/${TODOSET}/todolists.json?page=2>; rel="next"` },
      };
    }
    const list = /^\/todolists\/(\d+)\.json$/.exec(p);
    if (method === "GET" && list) {
      const found = BC_TODOLISTS.find((l) => l.id === Number(list[1]));
      return found
        ? { status: 200, body: { ...found, status: "active", bucket: { id: 2001, name: "Website", type: "Project" } } }
        : err(404, "Not found");
    }
    if (method === "POST" && p === "/attachments.json") {
      if (opts.failUploads) return err(507, "Insufficient Storage");
      const name = url.searchParams.get("name");
      if (!name || !headers.get("content-type") || !headers.get("content-length"))
        return err(400, "name, Content-Type and Content-Length are required");
      const sgid = `BAh7sgid-${nextFile++}`;
      attachments.set(sgid, { name, used: false });
      return {
        status: 201,
        body: { id: nextFile, attachable_sgid: sgid, filename: name, content_type: headers.get("content-type") },
      };
    }
    const create = /^\/todolists\/(\d+)\/todos\.json$/.exec(p);
    if (method === "POST" && create) {
      const list = Number(create[1]);
      if (!BC_TODOLISTS.some((l) => l.id === list)) return err(404, "Not found");
      const b = body as { content?: string; description?: string };
      if (!b.content) return err(422, "content is required");
      for (const [, sgid] of (b.description ?? "").matchAll(/<bc-attachment sgid="([^"]+)"/g)) {
        const att = attachments.get(sgid!);
        if (opts.refuseAttachments || !att || att.used) return err(422, "Attachment is invalid");
        att.used = true;
      }
      const todo: FakeTodo = {
        id: nextTodo++,
        list,
        content: b.content,
        description: b.description ?? "",
        completed: false,
        status: "active",
      };
      todos.set(todo.id, todo);
      return {
        status: 201,
        body: {
          id: todo.id,
          content: todo.content,
          completed: false,
          app_url: `https://3.basecamp.com${prefix}/buckets/2001/todos/${todo.id}`,
        },
      };
    }
    const completion = /^\/todos\/(\d+)\/completion\.json$/.exec(p);
    if (completion && (method === "POST" || method === "DELETE")) {
      const todo = todos.get(Number(completion[1]));
      if (!todo) return err(404, "Not found");
      todo.completed = method === "POST";
      return { status: 204 };
    }
    const one = /^\/todos\/(\d+)\.json$/.exec(p);
    if (method === "GET" && one) {
      const todo = todos.get(Number(one[1]));
      if (!todo) return err(404, "Not found");
      return {
        status: 200,
        body: { id: todo.id, status: todo.status, type: "Todo", content: todo.content, completed: todo.completed },
      };
    }
    const bucketHooks = /^\/buckets\/(\d+)\/webhooks\.json$/.exec(p);
    if (bucketHooks && method === "POST") {
      if (opts.failWebhooks) return err(400, "Payload URL must use HTTPS");
      const b = body as { payload_url: string; types?: string[] };
      const hook: FakeHook = {
        id: nextHook++,
        project: Number(bucketHooks[1]),
        payloadUrl: b.payload_url,
        types: b.types ?? ["all"],
        active: true,
      };
      hooks.set(hook.id, hook);
      return { status: 201, body: { id: hook.id, active: true, payload_url: hook.payloadUrl, types: hook.types } };
    }
    if (bucketHooks && method === "GET") {
      return {
        status: 200,
        body: [...hooks.values()]
          .filter((h) => h.project === Number(bucketHooks[1]))
          .map((h) => ({ id: h.id, active: h.active, payload_url: h.payloadUrl })),
      };
    }
    const hook = /^\/webhooks\/(\d+)\.json$/.exec(p);
    if (hook) {
      const found = hooks.get(Number(hook[1]));
      if (!found) return err(404, "Not found");
      if (method === "DELETE") {
        if (failDeletes.has(found.id)) return err(500, "Something went wrong");
        hooks.delete(found.id);
        return { status: 204 };
      }
      return {
        status: 200,
        body: { id: found.id, active: found.active, payload_url: found.payloadUrl, types: found.types },
      };
    }
    return err(404, `No route for ${method} ${p}`);
  }

  return {
    calls,
    todos,
    hooks,
    failDeletes,
    attachments,
    state,
    /** The body of each to-do made. */
    created: () =>
      calls
        .filter((c) => c.method === "POST" && /\/todolists\/\d+\/todos\.json$/.test(c.path))
        .map((c) => c.body as Record<string, string>),
    /** Each completion or uncompletion. */
    completions: () =>
      calls
        .filter((c) => c.path.endsWith("/completion.json"))
        .map((c) => ({ path: c.path, completed: c.method === "POST" })),
    /** Each refresh the token endpoint was asked for. */
    refreshes: () =>
      calls.filter(
        (c) => c.path === "/authorization/token" && (c.body as { grant_type?: string }).grant_type === "refresh_token",
      ),
  };
}

/** What Basecamp sends a project webhook when a to-do is completed (or uncompleted). */
export function todoEvent(
  todoId: number,
  kind: "todo_completed" | "todo_uncompleted" = "todo_completed",
  projectId = 2001,
) {
  return {
    id: 9007199254741210,
    kind,
    details: {},
    created_at: "2026-12-16T10:00:00.000Z",
    recording: {
      id: todoId,
      status: "active",
      type: "Todo",
      title: "A to-do",
      url: `https://3.basecampapi.com/999/buckets/${projectId}/todos/${todoId}.json`,
      app_url: `https://3.basecamp.com/999/buckets/${projectId}/todos/${todoId}`,
      bucket: { id: projectId, name: "Website", type: "Project" },
      creator: { id: 1100, name: "Ada Lovelace" },
    },
    creator: { id: 1100, name: "Ada Lovelace" },
  };
}

/** A webhook delivery, as Basecamp makes it, to a webhook's payload URL. */
export function sendBasecampEvent(payloadUrl: string, body: object, to: { request: typeof app.request } = app) {
  return to.request(payloadUrl.slice(testEnv.PUBLIC_API_URL!.length), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "Basecamp3 Webhook",
      "x-request-id": crypto.randomUUID(),
    },
    body: JSON.stringify(body),
  });
}
