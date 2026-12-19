import { describe, expect, it } from "vitest";

import { azureDevops } from "./catalog.ts";
import {
  AZURE_DEVOPS_SECRET_HEADER,
  azureDevopsHookLive,
  createAzureDevopsHook,
  deleteAzureDevopsHook,
  verifyAzureDevopsSecret,
} from "./hooks.ts";
import {
  getAzureDevopsWorkItemState,
  isAzureDevopsDoneCategory,
  pickAzureDevopsSyncStates,
  setAzureDevopsWorkItemState,
} from "./workitems.ts";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string | null;
}

function fakeFetch(...replies: Array<{ status: number; body?: unknown }>) {
  const calls: Call[] = [];
  const fn = async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: Object.fromEntries(new Headers(init?.headers).entries()),
      body: typeof init?.body === "string" ? init.body : null,
    });
    const next = replies.shift() ?? { status: 200, body: {} };
    return new Response(next.body === undefined ? null : JSON.stringify(next.body), {
      status: next.status,
      headers: { "content-type": "application/json" },
    });
  };
  return Object.assign(fn, { calls });
}

describe("pickAzureDevopsSyncStates", () => {
  it("maps Basic process states (To Do / Doing / Done)", () => {
    const picked = pickAzureDevopsSyncStates([
      { name: "To Do", category: "Proposed" },
      { name: "Doing", category: "InProgress" },
      { name: "Done", category: "Completed" },
    ]);
    expect(picked).toEqual({
      doneState: "Done",
      reopenState: "To Do",
      stateCategories: { "To Do": "Proposed", Doing: "InProgress", Done: "Completed" },
    });
  });

  it("maps Agile process states (New / Active / Resolved / Closed)", () => {
    const picked = pickAzureDevopsSyncStates([
      { name: "New", category: "Proposed" },
      { name: "Active", category: "InProgress" },
      { name: "Resolved", category: "Resolved" },
      { name: "Closed", category: "Completed" },
      { name: "Removed", category: "Removed" },
    ]);
    expect(picked.doneState).toBe("Closed");
    expect(picked.reopenState).toBe("New");
    expect(picked.stateCategories.Resolved).toBe("Resolved");
    expect(picked.stateCategories.Removed).toBe("Removed");
  });

  it("maps Scrum process states (New / Approved / Committed / Done)", () => {
    const picked = pickAzureDevopsSyncStates([
      { name: "New", category: "Proposed" },
      { name: "Approved", category: "Proposed" },
      { name: "Committed", category: "InProgress" },
      { name: "Done", category: "Completed" },
      { name: "Removed", category: "Removed" },
    ]);
    expect(picked.doneState).toBe("Done");
    expect(picked.reopenState).toBe("New");
  });

  it("maps CMMI process states (Proposed / Active / Resolved / Closed)", () => {
    const picked = pickAzureDevopsSyncStates([
      { name: "Proposed", category: "Proposed" },
      { name: "Active", category: "InProgress" },
      { name: "Resolved", category: "Resolved" },
      { name: "Closed", category: "Completed" },
    ]);
    expect(picked.doneState).toBe("Closed");
    expect(picked.reopenState).toBe("Proposed");
  });

  it("falls back to Resolved for doneState and InProgress for reopenState on custom processes", () => {
    const picked = pickAzureDevopsSyncStates([
      { name: "Working", category: "InProgress" },
      { name: "Shipped", category: "Resolved" },
    ]);
    expect(picked.doneState).toBe("Shipped");
    expect(picked.reopenState).toBe("Working");
  });

  it("classifies Completed, Resolved, and Removed as done categories", () => {
    expect(isAzureDevopsDoneCategory("Completed")).toBe(true);
    expect(isAzureDevopsDoneCategory("Resolved")).toBe(true);
    expect(isAzureDevopsDoneCategory("Removed")).toBe(true);
    expect(isAzureDevopsDoneCategory("Proposed")).toBe(false);
    expect(isAzureDevopsDoneCategory("InProgress")).toBe(false);
  });
});

describe("work item state & catalog state queries", () => {
  it("queries workItemTypeStates from the catalog", async () => {
    const fetch = fakeFetch({
      status: 200,
      body: {
        value: [
          { name: "New", category: "Proposed" },
          { name: "Closed", category: "Completed" },
          { name: "Weird", category: "Unknown" },
        ],
      },
    });
    const states = await azureDevops({ auth: { pat: "tok" }, fetch }).workItemTypeStates("acme", "p-1", "Bug");
    expect(states).toEqual([
      { name: "New", category: "Proposed" },
      { name: "Closed", category: "Completed" },
    ]);
    expect(fetch.calls[0]?.url).toContain("/acme/p-1/_apis/wit/workitemtypes/Bug/states?");
  });

  it("reads and updates a work item's System.State", async () => {
    const fetch = fakeFetch(
      { status: 200, body: { id: 42, fields: { "System.State": "Active", "System.WorkItemType": "Bug" } } },
      { status: 200, body: { id: 42, fields: { "System.State": "Closed" } } },
    );
    const live = await getAzureDevopsWorkItemState({
      organization: "acme",
      project: "p-1",
      id: 42,
      auth: { pat: "tok" },
      fetch,
    });
    expect(live).toEqual({ ok: true, item: { id: 42, state: "Active", type: "Bug" } });

    const patched = await setAzureDevopsWorkItemState({
      organization: "acme",
      project: "p-1",
      id: 42,
      state: "Closed",
      auth: { pat: "tok" },
      fetch,
    });
    expect(patched).toEqual({ ok: true });
    expect(fetch.calls[1]?.method).toBe("PATCH");
    expect(fetch.calls[1]?.headers["content-type"]).toBe("application/json-patch+json");
    expect(JSON.parse(fetch.calls[1]?.body ?? "[]")).toEqual([
      { op: "add", path: "/fields/System.State", value: "Closed" },
    ]);
  });
});

describe("Azure DevOps Service Hooks", () => {
  it("creates a workitem.updated Service Hook filtered on System.State with secret header", async () => {
    const fetch = fakeFetch({ status: 200, body: { id: "sub-123" } });
    const id = await createAzureDevopsHook({
      organization: "acme",
      projectId: "p-1",
      url: "https://api.tellfix.app/webhooks/azure-devops/proj-1",
      secret: "top-secret",
      auth: { pat: "tok" },
      fetch,
    });
    expect(id).toBe("sub-123");
    expect(fetch.calls[0]?.method).toBe("POST");
    expect(fetch.calls[0]?.url).toBe("https://dev.azure.com/acme/_apis/hooks/subscriptions?api-version=7.1");
    expect(JSON.parse(fetch.calls[0]?.body ?? "{}")).toMatchObject({
      publisherId: "tfs",
      eventType: "workitem.updated",
      consumerId: "webHooks",
      consumerActionId: "httpRequest",
      publisherInputs: { projectId: "p-1", changedFields: "System.State" },
      consumerInputs: {
        url: "https://api.tellfix.app/webhooks/azure-devops/proj-1",
        httpHeaders: `${AZURE_DEVOPS_SECRET_HEADER}:top-secret`,
      },
    });
  });

  it("deletes a Service Hook subscription", async () => {
    const fetch = fakeFetch({ status: 204 });
    await deleteAzureDevopsHook({
      organization: "acme",
      subscriptionId: "sub-123",
      auth: { pat: "tok" },
      fetch,
    });
    expect(fetch.calls[0]?.method).toBe("DELETE");
    expect(fetch.calls[0]?.url).toBe("https://dev.azure.com/acme/_apis/hooks/subscriptions/sub-123?api-version=7.1");
  });

  it("tells a live Service Hook from one deleted or disabled", async () => {
    const call = (fetch: ReturnType<typeof fakeFetch>) =>
      azureDevopsHookLive({ organization: "acme", subscriptionId: "sub-123", auth: { pat: "tok" }, fetch });
    const live = fakeFetch({ status: 200, body: { id: "sub-123", status: "enabled" } });
    expect(await call(live)).toBe(true);
    expect(live.calls[0]?.method).toBe("GET");
    expect(live.calls[0]?.url).toBe("https://dev.azure.com/acme/_apis/hooks/subscriptions/sub-123?api-version=7.1");
    expect(await call(fakeFetch({ status: 200, body: { id: "sub-123", status: "disabledBySystem" } }))).toBe(false);
    expect(await call(fakeFetch({ status: 404, body: { message: "gone" } }))).toBe(false);
    await expect(call(fakeFetch({ status: 403, body: { message: "no" } }))).rejects.toThrow("no");
  });

  it("verifies secrets in constant time", async () => {
    expect(await verifyAzureDevopsSecret("abc123", "abc123")).toBe(true);
    expect(await verifyAzureDevopsSecret("abc123", "abc124")).toBe(false);
    expect(await verifyAzureDevopsSecret("abc123", "short")).toBe(false);
    expect(await verifyAzureDevopsSecret("", "")).toBe(false);
    expect(await verifyAzureDevopsSecret(undefined, "abc123")).toBe(false);
  });
});
