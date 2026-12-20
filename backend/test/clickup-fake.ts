import { createHmac } from "node:crypto";
import { vi } from "vitest";

import { app } from "../src/app.ts";
import { testEnv } from "./env.ts";

export interface ClickupCall {
  method: string;
  path: string;
  /** Parsed JSON, or the names of the files in an upload. */
  body: unknown;
}

type Reply = { status: number; body?: unknown };

export const CU_TOKEN = "cu-fake-token";
export const CU_USER = { id: 183, username: "Ada Lovelace", email: "ada@acme.test" };
export const CU_TEAMS = [{ id: "108", name: "Acme" }];

/** The Bugs list (in the Engineering folder) and the folderless Inbox. */
export const CU_LISTS: Record<
  string,
  {
    id: string;
    name: string;
    folder?: { id: string; name: string };
    statuses: Array<{ status: string; type: string; orderindex: number }>;
  }
> = {
  "900100": {
    id: "900100",
    name: "Bugs",
    folder: { id: "f1", name: "Engineering" },
    statuses: [
      { status: "to do", type: "open", orderindex: 0 },
      { status: "in progress", type: "custom", orderindex: 1 },
      { status: "complete", type: "closed", orderindex: 2 },
      { status: "shipped", type: "done", orderindex: 3 },
    ],
  },
  "900200": {
    id: "900200",
    name: "Inbox",
    statuses: [
      { status: "new", type: "open", orderindex: 0 },
      { status: "triaged", type: "custom", orderindex: 1 },
      { status: "closed", type: "closed", orderindex: 2 },
    ],
  },
};

interface Task {
  id: string;
  listId: string;
  status: string;
  markdown: string;
}

interface Hook {
  id: string;
  teamId: string;
  endpoint: string;
  listId: string;
  events: string[];
  secret: string;
  /** ClickUp's health for it: "failing" or "suspended" once deliveries fail. */
  health?: string;
}

/**
 * Stubs global fetch with the slice of ClickUp's API the backend calls: one
 * user (Ada) allowed in one Workspace (Acme, 108), with one space (Product)
 * holding the two lists above. Only the token "cu-fake-token" is accepted,
 * and only the code "good-code" with the test app's credentials.
 * `teams: []` is a sign-in that allowed no Workspace. Requests to any other
 * host go to the real fetch. Returns the recorded calls, and the tasks and
 * webhooks, which a test can change.
 */
export function fakeClickup(
  opts: { rejectAll?: boolean; failUploads?: boolean; failWebhooks?: boolean; teams?: typeof CU_TEAMS } = {},
) {
  const calls: ClickupCall[] = [];
  const tasks = new Map<string, Task>();
  const hooks = new Map<string, Hook>();
  let nextTask = 1;
  let nextHook = 1;
  let nextFile = 1;

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "api.clickup.com") return realFetch(input, init);
    const method = init?.method ?? "GET";
    const raw = init?.body;
    const body =
      raw instanceof FormData
        ? [...raw.values()].map((v) => (v instanceof File ? v.name : v))
        : typeof raw === "string"
          ? (JSON.parse(raw) as unknown)
          : undefined;
    calls.push({ method, path: url.pathname + url.search, body });
    const reply = route(method, url, body, new Headers(init?.headers).get("authorization"));
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  });

  const typeOf = (listId: string, status: string) => CU_LISTS[listId]?.statuses.find((s) => s.status === status)?.type;
  const taskBody = (t: Task) => ({
    id: t.id,
    url: `https://app.clickup.com/t/${t.id}`,
    status: { status: t.status, type: typeOf(t.listId, t.status) },
    list: { id: t.listId },
  });

  function route(method: string, url: URL, body: unknown, authorization: string | null): Reply {
    const p = url.pathname;
    if (method === "POST" && p === "/api/v2/oauth/token") {
      const b = body as Record<string, string>;
      const ok =
        b.client_id === testEnv.CLICKUP_CLIENT_ID &&
        b.client_secret === testEnv.CLICKUP_CLIENT_SECRET &&
        b.code === "good-code";
      return ok
        ? { status: 200, body: { access_token: CU_TOKEN } }
        : { status: 401, body: { err: "Code invalid", ECODE: "OAUTH_014" } };
    }
    if (opts.rejectAll || authorization !== `Bearer ${CU_TOKEN}`) {
      return { status: 401, body: { err: "Token invalid", ECODE: "OAUTH_025" } };
    }
    if (method === "GET" && p === "/api/v2/user") return { status: 200, body: { user: CU_USER } };
    if (method === "GET" && p === "/api/v2/team") return { status: 200, body: { teams: opts.teams ?? CU_TEAMS } };
    if (method === "GET" && p === "/api/v2/team/108/space") {
      return {
        status: 200,
        body: {
          spaces: [
            { id: "s1", name: "Product" },
            { id: "s0", name: "Archive", archived: true },
          ],
        },
      };
    }
    if (method === "GET" && p === "/api/v2/space/s1/folder") {
      return {
        status: 200,
        body: { folders: [{ id: "f1", name: "Engineering", hidden: false, lists: [{ id: "900100", name: "Bugs" }] }] },
      };
    }
    if (method === "GET" && p === "/api/v2/space/s1/list")
      return { status: 200, body: { lists: [{ id: "900200", name: "Inbox" }] } };
    if (method === "GET" && p === "/api/v2/space/s1/tag")
      return { status: 200, body: { tags: [{ name: "tellfix" }, { name: "ux" }] } };
    const list = /^\/api\/v2\/list\/(\w+)$/.exec(p);
    if (method === "GET" && list) {
      const found = CU_LISTS[list[1]!];
      if (!found) return { status: 404, body: { err: "List not found", ECODE: "SUBCAT_016" } };
      return {
        status: 200,
        body: {
          id: found.id,
          name: found.name,
          folder: found.folder ? { ...found.folder, hidden: false } : { id: "f0", name: "hidden", hidden: true },
          space: { id: "s1", name: "Product" },
          statuses: found.statuses,
        },
      };
    }
    const create = /^\/api\/v2\/list\/(\w+)\/task$/.exec(p);
    if (method === "POST" && create) {
      const found = CU_LISTS[create[1]!];
      if (!found) return { status: 404, body: { err: "List not found" } };
      const b = body as { status?: string; markdown_content?: string };
      const status = b.status ?? found.statuses[0]!.status;
      if (!typeOf(found.id, status)) return { status: 400, body: { err: "Status does not exist", ECODE: "CRTSK_001" } };
      const task = { id: `86t${nextTask++}`, listId: found.id, status, markdown: b.markdown_content ?? "" };
      tasks.set(task.id, task);
      return { status: 200, body: taskBody(task) };
    }
    const attach = /^\/api\/v2\/task\/(\w+)\/attachment$/.exec(p);
    if (method === "POST" && attach) {
      if (opts.failUploads) return { status: 500, body: { err: "Upload failed" } };
      const name = (body as string[])[0];
      const id = `att${nextFile++}`;
      return { status: 200, body: { id, title: name, url: `https://t.clickup-attachments.com/${id}/${name}` } };
    }
    const one = /^\/api\/v2\/task\/(\w+)$/.exec(p);
    if (one) {
      const task = tasks.get(one[1]!);
      if (!task) return { status: 404, body: { err: "Task not found", ECODE: "ITEM_013" } };
      if (method === "PUT") {
        const b = body as { status?: string; markdown_content?: string };
        if (b.status !== undefined) {
          if (!typeOf(task.listId, b.status)) return { status: 400, body: { err: "Status does not exist" } };
          task.status = b.status;
        }
        if (b.markdown_content !== undefined) task.markdown = b.markdown_content;
      }
      return { status: 200, body: taskBody(task) };
    }
    const teamHooks = /^\/api\/v2\/team\/(\w+)\/webhook$/.exec(p);
    if (teamHooks && method === "POST") {
      if (opts.failWebhooks) return { status: 400, body: { err: "Webhook could not be created", ECODE: "WH_001" } };
      const b = body as { endpoint: string; events: string[]; list_id: number };
      const hook = {
        id: `wh-${nextHook}`,
        teamId: teamHooks[1]!,
        endpoint: b.endpoint,
        listId: String(b.list_id),
        events: b.events,
        secret: `whsec-${nextHook}`,
      };
      nextHook++;
      hooks.set(hook.id, hook);
      return {
        status: 200,
        body: { id: hook.id, webhook: { id: hook.id, endpoint: hook.endpoint, secret: hook.secret } },
      };
    }
    if (teamHooks && method === "GET") {
      return {
        status: 200,
        body: {
          webhooks: [...hooks.values()]
            .filter((h) => h.teamId === teamHooks[1])
            .map((h) => ({ id: h.id, endpoint: h.endpoint, health: { status: h.health ?? "active", fail_count: 0 } })),
        },
      };
    }
    const hook = /^\/api\/v2\/webhook\/([\w-]+)$/.exec(p);
    if (hook && method === "DELETE") {
      return hooks.delete(hook[1]!) ? { status: 200, body: {} } : { status: 404, body: { err: "Webhook not found" } };
    }
    return { status: 404, body: { err: `No route for ${method} ${p}` } };
  }

  return {
    calls,
    tasks,
    hooks,
    /** The JSON body of each task made. */
    created: () =>
      calls
        .filter((c) => c.method === "POST" && /^\/api\/v2\/list\/\w+\/task$/.test(c.path))
        .map((c) => c.body as Record<string, unknown>),
    /** Each status a task was moved to. */
    moves: () =>
      calls
        .filter((c) => c.method === "PUT" && (c.body as { status?: string }).status !== undefined)
        .map((c) => ({ path: c.path, status: (c.body as { status: string }).status })),
  };
}

/** A webhook delivery, signed as ClickUp signs it, to a destination's address. */
export function sendClickupEvent(connectionId: string, projectId: string, body: object, secret: string) {
  const raw = JSON.stringify(body);
  return app.request(`/webhooks/clickup/${connectionId}/${projectId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-signature": createHmac("sha256", secret).update(raw).digest("hex"),
    },
    body: raw,
  });
}

/** What ClickUp sends when a task changes status. */
export function statusUpdated(webhookId: string, taskId: string, before: string, after: string) {
  return {
    event: "taskStatusUpdated",
    history_items: [
      {
        id: "2800787326392370170",
        type: 1,
        date: "1642736073330",
        field: "status",
        parent_id: "900100",
        data: { status_type: "custom" },
        source: null,
        user: { id: 183, username: "Ada Lovelace" },
        before: { status: before },
        after: { status: after },
      },
    ],
    task_id: taskId,
    webhook_id: webhookId,
  };
}
