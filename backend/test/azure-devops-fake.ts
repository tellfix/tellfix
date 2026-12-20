import { vi } from "vitest";

export interface AzureDevopsCall {
  method: string;
  path: string;
  /** Parsed JSON, or the byte count of an upload. */
  body: unknown;
}

type Reply = { status: number; body?: unknown };

/** A rule the fake's process enforces on create, like a custom required field. */
type Rule = (type: string, fields: Record<string, unknown>) => Reply | null;

const PAT = "fake-pat";

export interface FakeAdoHook {
  id: string;
  body: Record<string, unknown>;
}

const DEFAULT_STATES: Record<string, Array<{ name: string; category: string }>> = {
  Bug: [
    { name: "New", category: "Proposed" },
    { name: "Active", category: "InProgress" },
    { name: "Resolved", category: "Resolved" },
    { name: "Closed", category: "Completed" },
  ],
  "User Story": [
    { name: "New", category: "Proposed" },
    { name: "Active", category: "InProgress" },
    { name: "Resolved", category: "Resolved" },
    { name: "Closed", category: "Completed" },
    { name: "Removed", category: "Removed" },
  ],
  Issue: [
    { name: "To Do", category: "Proposed" },
    { name: "Doing", category: "InProgress" },
    { name: "Done", category: "Completed" },
  ],
};

/**
 * Stubs global fetch with the slice of Azure DevOps the backend calls, for
 * org `acme`, project `Web` (id p-1) and team `Web Team` (id t-1). Only the
 * token "fake-pat" is accepted. Requests to any other host go to the real
 * fetch. Returns the recorded calls.
 */
export function fakeAzureDevops(
  opts: {
    rule?: Rule;
    rejectAll?: boolean;
    rejectHooks?: number;
    states?: Record<string, Array<{ name: string; category: string }>>;
    /** What the work item type states endpoint answers instead, like a server without it. */
    failStates?: number;
  } = {},
) {
  const calls: AzureDevopsCall[] = [];
  const items = new Map<number, { type: string; state: string }>();
  const hooks = new Map<string, FakeAdoHook & { status: string }>();
  const deletedHooks: string[] = [];
  let nextId = 100;
  let nextHookId = 1;

  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.host !== "dev.azure.com") return realFetch(input, init);
    const method = init?.method ?? "GET";
    const raw = init?.body;
    const body =
      raw instanceof Uint8Array ? raw.byteLength : typeof raw === "string" ? (JSON.parse(raw) as unknown) : undefined;
    calls.push({ method, path: url.pathname + url.search, body });

    const reply = route(method, url, body, init?.headers);
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  });

  function route(method: string, url: URL, body: unknown, headers: HeadersInit | undefined): Reply {
    const auth = new Headers(headers).get("authorization") ?? "";
    if (opts.rejectAll || auth !== `Basic ${btoa(`:${PAT}`)}`) {
      return { status: 401, body: { message: "TF400813: The user is not authorized to access this resource." } };
    }
    const seg = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    if (seg[0] !== "acme") return { status: 404, body: { message: `TF400813: Organization ${seg[0]} not found` } };
    const p = seg.slice(1).join("/");

    if (p === "_apis/projects") return list([{ id: "p-1", name: "Web" }]);
    if (p === "_apis/projects/p-1/teams") return list([{ id: "t-1", name: "Web Team" }]);
    if (p === "p-1/t-1/_apis/work/teamsettings/teamfieldvalues") {
      return { status: 200, body: { defaultValue: "Web\\Checkout", values: [{ value: "Web\\Checkout" }] } };
    }
    if (p === "p-1/t-1/_apis/work/teamsettings") {
      return { status: 200, body: { bugsBehavior: "asTasks", backlogIteration: { path: "" } } };
    }
    if (p === "p-1/t-1/_apis/work/teamsettings/iterations") {
      return list([{ name: "Sprint 12", path: "Web\\Sprint 12", attributes: { timeFrame: "current" } }]);
    }
    if (p === "p-1/_apis/wit/workitemtypes") return list([{ name: "Bug" }, { name: "Issue" }, { name: "User Story" }]);
    if (p === "p-1/_apis/wit/workitemtypecategories") return list([]);
    const statesMatch = /^p-1\/_apis\/wit\/workitemtypes\/([^/]+)\/states$/.exec(p);
    if (statesMatch) {
      if (opts.failStates) return { status: opts.failStates, body: { message: "The states API isn't available." } };
      const type = statesMatch[1] ?? "";
      const states = opts.states?.[type] ?? DEFAULT_STATES[type];
      if (!states) return { status: 404, body: { message: `TF201036: Work item type ${type} does not exist` } };
      return list(states);
    }
    const fields = /^p-1\/_apis\/wit\/workitemtypes\/([^/]+)\/fields$/.exec(p);
    if (fields) {
      const type = fields[1] ?? "";
      if (!["Bug", "Issue", "User Story"].includes(type)) {
        return { status: 404, body: { message: `TF201036: Work item type ${type} does not exist` } };
      }
      return list([
        { referenceName: "System.Title", name: "Title", alwaysRequired: true },
        ...(type === "Issue" ? [] : [{ referenceName: "Microsoft.VSTS.Common.Priority", name: "Priority" }]),
        ...(type === "Bug"
          ? [
              { referenceName: "Microsoft.VSTS.TCM.ReproSteps", name: "Repro Steps" },
              { referenceName: "Microsoft.VSTS.TCM.SystemInfo", name: "System Info" },
            ]
          : [{ referenceName: "System.Description", name: "Description" }]),
      ]);
    }
    if (method === "POST" && p === "p-1/_apis/wit/attachments") {
      const id = `att-${calls.length}`;
      return { status: 201, body: { id, url: `https://dev.azure.com/acme/p-1/_apis/wit/attachments/${id}` } };
    }
    const create = /^p-1\/_apis\/wit\/workitems\/\$(.+)$/.exec(p);
    if (method === "POST" && create) {
      const type = create[1] ?? "";
      const values: Record<string, unknown> = {};
      for (const op of body as Array<{ path: string; value: unknown }>) {
        if (op.path.startsWith("/fields/")) values[op.path.slice("/fields/".length)] = op.value;
      }
      const broken = opts.rule?.(type, values);
      if (broken) return broken;
      if (url.searchParams.get("validateOnly") === "true") return { status: 200, body: { id: -1 } };
      const id = nextId++;
      const initialState = (opts.states?.[type] ?? DEFAULT_STATES[type])?.[0]?.name ?? "New";
      items.set(id, { type, state: initialState });
      return {
        status: 200,
        body: { id, _links: { html: { href: `https://dev.azure.com/acme/Web/_workitems/edit/${id}` } } },
      };
    }
    const workItem = /^p-1\/_apis\/wit\/workitems\/(\d+)$/.exec(p);
    if (workItem) {
      const id = Number(workItem[1]);
      const item = items.get(id);
      if (!item) return { status: 404, body: { message: `TF401232: Work item ${id} does not exist` } };
      if (method === "GET") {
        return {
          status: 200,
          body: { id, fields: { "System.State": item.state, "System.WorkItemType": item.type } },
        };
      }
      if (method === "PATCH") {
        for (const op of body as Array<{ path: string; value: unknown }>) {
          if (op.path === "/fields/System.State" && typeof op.value === "string") {
            item.state = op.value;
          }
        }
        return {
          status: 200,
          body: { id, fields: { "System.State": item.state, "System.WorkItemType": item.type } },
        };
      }
    }
    if (method === "POST" && p === "_apis/hooks/subscriptions") {
      if (opts.rejectHooks) {
        return { status: opts.rejectHooks, body: { message: "VS402390: Service Hooks permission denied." } };
      }
      const id = `hook-${nextHookId++}`;
      hooks.set(id, { id, body: body as Record<string, unknown>, status: "enabled" });
      return { status: 200, body: { id } };
    }
    const hookDel = /^_apis\/hooks\/subscriptions\/([^/]+)$/.exec(p);
    if (method === "GET" && hookDel) {
      const hook = hooks.get(hookDel[1] ?? "");
      if (!hook) return { status: 404, body: { message: "VS402356: The subscription does not exist." } };
      return { status: 200, body: { id: hook.id, status: hook.status } };
    }
    if (method === "DELETE" && hookDel) {
      const id = hookDel[1] ?? "";
      if (opts.rejectHooks) {
        return { status: opts.rejectHooks, body: { message: "VS402390: Service Hooks permission denied." } };
      }
      hooks.delete(id);
      deletedHooks.push(id);
      return { status: 204 };
    }
    return { status: 404, body: { message: `No route for ${url.pathname}` } };
  }

  return {
    calls,
    /** The JSON Patch ops of each work item actually created (not validate-only). */
    created: () =>
      calls
        .filter(
          (c) => c.method === "POST" && c.path.includes("/_apis/wit/workitems/") && !c.path.includes("validateOnly"),
        )
        .map((c) => ({
          type: decodeURIComponent(c.path.split("$")[1]?.split("?")[0] ?? ""),
          ops: c.body as PatchOp[],
        })),
    uploads: () => calls.filter((c) => c.method === "POST" && c.path.includes("/_apis/wit/attachments")),
    stateOf: (id: number) => items.get(id)?.state,
    setState: (id: number, state: string) => {
      const item = items.get(id);
      if (item) item.state = state;
    },
    setType: (id: number, type: string) => {
      const item = items.get(id);
      if (item) item.type = type;
    },
    hooks: () => [...hooks.values()],
    /** A Service Hook going away in Azure DevOps (`gone`), or being disabled there, without Tellfix. */
    breakHook: (id: string, how: "gone" | "disabledBySystem") => {
      if (how === "gone") hooks.delete(id);
      else {
        const hook = hooks.get(id);
        if (hook) hook.status = how;
      }
    },
    deletedHooks: () => [...deletedHooks],
  };
}

export type PatchOp = { op: string; path: string; value: unknown };

/** One field's value in a create's JSON Patch. */
export function fieldOf(ops: PatchOp[], name: string): unknown {
  return ops.find((o) => o.path === `/fields/${name}`)?.value;
}

function list(value: unknown[]): Reply {
  return { status: 200, body: { count: value.length, value } };
}
