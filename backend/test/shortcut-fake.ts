import { createHmac } from "node:crypto";
import { vi } from "vitest";

import { app } from "../src/app.ts";

export interface ShortcutCall {
  method: string;
  path: string;
  /** Parsed JSON, or the names of the files in an upload. */
  body: unknown;
}

type Reply = { status: number; body?: unknown };

export const SC_TOKEN = "sc-fake-token";
export const SC_WORKSPACE = { id: "ws-acme", name: "Acme", url_slug: "acme" };

/** Engineering: Ready for Dev, In Progress, Done, Deployed. Design: To Design, Designed. */
export const SC_WORKFLOWS = [
  {
    id: 500000010,
    name: "Engineering",
    default_state_id: 500000011,
    states: [
      { id: 500000011, name: "Ready for Dev", type: "unstarted", position: 1 },
      { id: 500000012, name: "In Progress", type: "started", position: 2 },
      { id: 500000013, name: "Done", type: "done", position: 3 },
      { id: 500000014, name: "Deployed", type: "done", position: 4 },
    ],
  },
  {
    id: 500000020,
    name: "Design",
    default_state_id: 500000021,
    states: [
      { id: 500000021, name: "To Design", type: "unstarted", position: 1 },
      { id: 500000023, name: "Designed", type: "done", position: 2 },
    ],
  },
];

interface Story {
  id: number;
  workflow_id: number;
  workflow_state_id: number;
}

/**
 * Stubs global fetch with the slice of Shortcut's API the backend calls, for
 * workspace Acme (slug `acme`). Only the token "sc-fake-token" is accepted.
 * `webhooks: "member"` refuses to add a webhook, as Shortcut does for a
 * token that isn't an admin's. Requests to any other host go to the real
 * fetch. Returns the recorded calls and the stories, which a test can move.
 */
export function fakeShortcut(opts: { webhooks?: "admin" | "member"; rejectAll?: boolean; failUploads?: boolean } = {}) {
  const calls: ShortcutCall[] = [];
  const stories = new Map<number, Story>();
  let nextId = 100;
  let nextFile = 9000;

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "api.app.shortcut.com") return realFetch(input, init);
    const method = init?.method ?? "GET";
    const raw = init?.body;
    const body =
      raw instanceof FormData
        ? [...raw.values()].map((v) => (v instanceof File ? v.name : v))
        : typeof raw === "string"
          ? (JSON.parse(raw) as unknown)
          : undefined;
    calls.push({ method, path: url.pathname + url.search, body });
    const reply = route(method, url, body, new Headers(init?.headers).get("shortcut-token"));
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  });

  const stateType = (id: number) => SC_WORKFLOWS.flatMap((w) => w.states).find((s) => s.id === id)?.type;
  const workflowOf = (stateId: number) => SC_WORKFLOWS.find((w) => w.states.some((s) => s.id === stateId));

  function route(method: string, url: URL, body: unknown, token: string | null): Reply {
    if (opts.rejectAll || token !== SC_TOKEN) return { status: 401, body: { message: "Unauthorized" } };
    const p = url.pathname;
    if (method === "GET" && p === "/api/v3/member") {
      return { status: 200, body: { id: "m-1", name: "Ana Lima", mention_name: "ana", workspace2: SC_WORKSPACE } };
    }
    if (method === "GET" && p === "/api/v3/workflows") return { status: 200, body: SC_WORKFLOWS };
    const wf = /^\/api\/v3\/workflows\/(\d+)$/.exec(p);
    if (method === "GET" && wf) {
      const found = SC_WORKFLOWS.find((w) => w.id === Number(wf[1]));
      return found ? { status: 200, body: found } : { status: 404, body: { message: "Resource not found" } };
    }
    if (method === "GET" && p === "/api/v3/groups") {
      return {
        status: 200,
        body: [
          { id: "g-web", name: "Web", archived: false, workflow_ids: [500000010] },
          { id: "g-mobile", name: "Mobile", archived: false, workflow_ids: [500000020] },
        ],
      };
    }
    if (method === "GET" && p === "/api/v3/labels") {
      return { status: 200, body: [{ id: 1, name: "tellfix", archived: false }] };
    }
    if (method === "POST" && p === "/api/v3/integrations/webhook") {
      return opts.webhooks === "member" ? { status: 403, body: { message: "Forbidden" } } : { status: 204 };
    }
    if (method === "POST" && p === "/api/v3/files") {
      if (opts.failUploads) return { status: 500, body: { message: "Upload failed" } };
      const names = (body as string[]).filter((n) => n.includes("."));
      return {
        status: 201,
        body: names.map((name) => {
          const id = nextFile++;
          return {
            id,
            name,
            filename: name,
            url: `https://media.app.shortcut.com/api/attachments/files/clubhouse-assets/${id}/${name}`,
          };
        }),
      };
    }
    if (method === "POST" && p === "/api/v3/stories") {
      const b = body as { workflow_state_id?: number };
      const workflow = b.workflow_state_id === undefined ? undefined : workflowOf(b.workflow_state_id);
      if (!workflow || b.workflow_state_id === undefined) {
        return { status: 422, body: { message: "Unprocessable", errors: { workflow_state_id: "not found" } } };
      }
      const id = nextId++;
      stories.set(id, { id, workflow_id: workflow.id, workflow_state_id: b.workflow_state_id });
      return { status: 201, body: { id, app_url: `https://app.shortcut.com/acme/story/${id}/x` } };
    }
    const one = /^\/api\/v3\/stories\/(\d+)$/.exec(p);
    if (one) {
      const story = stories.get(Number(one[1]));
      if (!story) return { status: 404, body: { message: "Resource not found" } };
      if (method === "PUT") {
        const next = (body as { workflow_state_id: number }).workflow_state_id;
        const workflow = workflowOf(next);
        if (!workflow) return { status: 422, body: { message: "Unprocessable" } };
        story.workflow_state_id = next;
        story.workflow_id = workflow.id;
      }
      return { status: 200, body: { ...story, completed: stateType(story.workflow_state_id) === "done" } };
    }
    return { status: 404, body: { message: `No route for ${p}` } };
  }

  return {
    calls,
    stories,
    /** The JSON body of each story made. */
    created: () =>
      calls
        .filter((c) => c.method === "POST" && c.path === "/api/v3/stories")
        .map((c) => c.body as Record<string, unknown>),
    moves: () =>
      calls
        .filter((c) => c.method === "PUT" && c.path.startsWith("/api/v3/stories/"))
        .map((c) => ({ path: c.path, state: (c.body as { workflow_state_id: number }).workflow_state_id })),
    webhooksAdded: () => calls.filter((c) => c.path === "/api/v3/integrations/webhook"),
  };
}

/** An outgoing-webhook event, signed as Shortcut signs it, to a connection's address. */
export function sendShortcutEvent(
  connectionId: string,
  body: object,
  secret: string,
  to: Pick<typeof app, "request"> = app,
) {
  const raw = JSON.stringify(body);
  return to.request(`/webhooks/shortcut/${connectionId}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "payload-signature": createHmac("sha256", secret).update(raw).digest("hex"),
    },
    body: raw,
  });
}

/** What Shortcut sends when a story moves from one workflow state to another. */
export function storyMoved(storyId: number, from: number, to: number) {
  return {
    id: "595285dc-9c43-4b9c-a1e6-0cd9aff5b084",
    changed_at: "2026-12-16T09:30:00Z",
    version: "v1",
    primary_id: storyId,
    member_id: "m-2",
    actions: [
      {
        id: storyId,
        entity_type: "story",
        action: "update",
        name: "Save does nothing",
        changes: { workflow_state_id: { new: to, old: from } },
      },
    ],
    references: [
      { id: to, entity_type: "workflow-state", name: "to" },
      { id: from, entity_type: "workflow-state", name: "from" },
    ],
  };
}
