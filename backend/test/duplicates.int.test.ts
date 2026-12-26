import type { Issue, IssueEvent, Project, SimilarIssue } from "@tellfix/shared";
import { describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import type { Embedder } from "../src/lib/embeddings.ts";
import { getStore } from "../src/store/index.ts";
import { authCookie, makeIssue, makeProject, makeUser } from "./helpers.ts";

function send(method: string, path: string, cookie: string, body?: unknown, target = app) {
  return target.request(path, {
    method,
    headers: { cookie, "content-type": "application/json" },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}

async function signedIn() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  return { me, project, cookie: await authCookie(me.id) };
}

const invoicesBroken = {
  text: "The invoice list never loads, it keeps spinning",
  metadata: {
    url: "https://app.example.com/invoices",
    title: "Invoices",
    viewport: { width: 1, height: 1 },
    devicePixelRatio: 1,
    userAgent: "x",
    language: "en",
    timezone: "UTC",
    consoleErrors: ["Error: request to /api/invoices failed with 500"],
  },
};

describe("merging duplicate reports", () => {
  it("closes the report as a duplicate of the other, and logs it", async () => {
    const { project, cookie } = await signedIn();
    const kept = await makeIssue(project.id);
    const dupe = await makeIssue(project.id);

    const res = await send("PATCH", `/api/issues/${dupe.id}`, cookie, { duplicateOf: kept.id });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: "closed", closeReason: "duplicate", duplicateOf: kept.id });

    const events = (await (await send("GET", `/api/issues/${dupe.id}/activity`, cookie)).json()) as IssueEvent[];
    expect(events.map((e) => e.kind)).toEqual(["status", "close_reason", "duplicate_of"]);
    expect(events[2]).toMatchObject({ from: null, to: kept.id });

    const merged = await send("GET", `/api/projects/${project.id}/issues?duplicateOf=${kept.id}`, cookie);
    expect(((await merged.json()) as Issue[]).map((i) => i.id)).toEqual([dupe.id]);
  });

  it("merges several at once, into the report at the end of a chain of merges", async () => {
    const { project, cookie } = await signedIn();
    const root = await makeIssue(project.id);
    const middle = await makeIssue(project.id);
    const [a, b] = [await makeIssue(project.id), await makeIssue(project.id)];
    await send("PATCH", `/api/issues/${middle.id}`, cookie, { duplicateOf: root.id });

    const res = await send("PATCH", "/api/issues", cookie, { ids: [a.id, b.id], patch: { duplicateOf: middle.id } });
    expect(res.status).toBe(200);
    expect(((await res.json()) as Issue[]).map((i) => i.duplicateOf)).toEqual([root.id, root.id]);
  });

  it("refuses a merge into itself, the other way round, another project's report or none", async () => {
    const { me, project, cookie } = await signedIn();
    const [a, b] = [await makeIssue(project.id), await makeIssue(project.id)];
    const elsewhere = await makeIssue((await makeProject(me.id)).id);
    const strangers = await makeIssue((await makeProject((await makeUser()).id)).id);

    expect((await send("PATCH", `/api/issues/${a.id}`, cookie, { duplicateOf: a.id })).status).toBe(400);
    expect((await send("PATCH", `/api/issues/${a.id}`, cookie, { duplicateOf: elsewhere.id })).status).toBe(400);
    expect((await send("PATCH", `/api/issues/${a.id}`, cookie, { duplicateOf: strangers.id })).status).toBe(404);
    expect((await send("PATCH", `/api/issues/${a.id}`, cookie, { duplicateOf: crypto.randomUUID() })).status).toBe(404);
    const open = await send("PATCH", `/api/issues/${a.id}`, cookie, { duplicateOf: b.id, status: "open" });
    expect(open.status).toBe(400);

    await send("PATCH", `/api/issues/${b.id}`, cookie, { duplicateOf: a.id });
    const back = await send("PATCH", `/api/issues/${a.id}`, cookie, { duplicateOf: b.id });
    expect(back.status).toBe(400);
    expect(((await back.json()) as { error: string }).error).toMatch(/merged into this one/);
    expect(await getStore().issues.get(a.id)).toMatchObject({ status: "new", duplicateOf: null });
  });

  it("reopening a merged report unmerges it", async () => {
    const { project, cookie } = await signedIn();
    const [kept, dupe] = [await makeIssue(project.id), await makeIssue(project.id)];
    await send("PATCH", `/api/issues/${dupe.id}`, cookie, { duplicateOf: kept.id });
    const res = await send("PATCH", `/api/issues/${dupe.id}`, cookie, { status: "open" });
    const body = (await res.json()) as Issue;
    expect(body.status).toBe("open");
    expect(body.duplicateOf).toBeUndefined();
    expect(body.duplicateTarget).toBeUndefined();
  });

  it("enriches duplicateTarget on GET/PATCH, activity targetTitle, and batched mergedCount on list", async () => {
    const { project, cookie } = await signedIn();
    const kept = await makeIssue(project.id, { text: "Checkout form freezes on invalid coupon" });
    const dupeA = await makeIssue(project.id, { text: "Promo code locks pay button" });
    const dupeB = await makeIssue(project.id, { text: "Bad coupon disables submit" });
    await send("PATCH", `/api/issues/${kept.id}`, cookie, { status: "open" });

    const patched = (await (
      await send("PATCH", `/api/issues/${dupeA.id}`, cookie, { duplicateOf: kept.id })
    ).json()) as Issue;
    expect(patched.duplicateTarget).toEqual({
      id: kept.id,
      title: "Checkout form freezes on invalid coupon",
      status: "open",
    });

    const bulk = (await (
      await send("PATCH", "/api/issues", cookie, { ids: [dupeB.id], patch: { duplicateOf: kept.id } })
    ).json()) as Issue[];
    expect(bulk[0]?.duplicateTarget).toMatchObject({ id: kept.id, title: "Checkout form freezes on invalid coupon" });

    const fetched = (await (await send("GET", `/api/issues/${dupeA.id}`, cookie)).json()) as Issue;
    expect(fetched.duplicateTarget).toEqual({
      id: kept.id,
      title: "Checkout form freezes on invalid coupon",
      status: "open",
    });

    const events = (await (await send("GET", `/api/issues/${dupeA.id}/activity`, cookie)).json()) as IssueEvent[];
    const mergeEvent = events.find((e) => e.kind === "duplicate_of");
    expect(mergeEvent).toMatchObject({
      from: null,
      to: kept.id,
      targetTitle: "Checkout form freezes on invalid coupon",
    });

    const listed = (await (await send("GET", `/api/projects/${project.id}/issues`, cookie)).json()) as Issue[];
    const byId = new Map(listed.map((i) => [i.id, i]));
    expect(byId.get(kept.id)?.mergedCount).toBe(2);
    expect(byId.get(dupeA.id)?.mergedCount).toBeUndefined();

    // Deleting the target leaves the activity event intact without crashing or leaking a title.
    await getStore().retention?.deleteIssues([kept.id]);
    const afterDelete = (await (await send("GET", `/api/issues/${dupeA.id}/activity`, cookie)).json()) as IssueEvent[];
    const afterEvent = afterDelete.find((e) => e.kind === "duplicate_of");
    expect(afterEvent).toMatchObject({ from: null, to: kept.id });
    expect(afterEvent?.targetTitle).toBeUndefined();
  });

  // The dashboard deletes a large selection as several requests at once.
  // Clearing the links to a deleted report writes rows another request may be
  // deleting, so batches merged into each other both ways could deadlock.
  it("deletes batches at once when reports in each were merged into the others", async () => {
    const { project, cookie } = await signedIn();
    for (let round = 0; round < 3; round++) {
      const made = await Promise.all(Array.from({ length: 200 }, () => makeIssue(project.id)));
      const batches = [0, 1, 2, 3].map((n) => made.slice(n * 50, (n + 1) * 50).map((i) => i.id));
      // The second half of every batch was merged into the first half of the next one.
      for (const [n, ids] of batches.entries()) {
        const into = batches[(n + 1) % batches.length] ?? [];
        await Promise.all(
          ids.slice(25).map((id, i) => getStore().triage.apply([id], { duplicateOf: into[i] ?? null }, null)),
        );
      }

      const replies = await Promise.all(batches.map((ids) => send("DELETE", "/api/issues", cookie, { ids })));
      expect(replies.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      expect(await getStore().issues.getMany(made.map((i) => i.id))).toEqual([]);
    }
  });

  it("counts merged reports in bounded reads on a list with no limit", async () => {
    const { project, cookie } = await signedIn();
    const kept = await makeIssue(project.id);
    const many = await Promise.all(Array.from({ length: 205 }, () => makeIssue(project.id)));
    await send("PATCH", `/api/issues/${many[0]?.id}`, cookie, { duplicateOf: kept.id });
    const counts = vi.spyOn(getStore().issues, "mergedCounts");

    const listed = (await (await send("GET", `/api/projects/${project.id}/issues`, cookie)).json()) as Issue[];
    expect(listed).toHaveLength(206);
    expect(listed.find((i) => i.id === kept.id)?.mergedCount).toBe(1);
    expect(counts.mock.calls.length).toBeGreaterThan(1);
    for (const [, ids] of counts.mock.calls) expect(ids.length).toBeLessThanOrEqual(200);
    counts.mockRestore();
  });
});

describe("finding similar reports", () => {
  it("lists the open reports that look alike, never closed ones or another project's", async () => {
    const { me, project, cookie } = await signedIn();
    const first = await makeIssue(project.id, invoicesBroken);
    const second = await makeIssue(project.id, {
      ...invoicesBroken,
      text: "Invoice list keeps spinning and never loads",
    });
    const closed = await makeIssue(project.id, invoicesBroken);
    await send("PATCH", `/api/issues/${closed.id}`, cookie, { status: "closed", closeReason: "wont_fix" });
    await makeIssue(project.id, {
      ...invoicesBroken,
      text: "Please add dark mode",
      metadata: { ...invoicesBroken.metadata, url: "https://app.example.com/settings", consoleErrors: [] },
    });
    await makeIssue((await makeProject(me.id)).id, invoicesBroken);

    const res = await send("GET", `/api/issues/${first.id}/similar`, cookie);
    expect(res.status).toBe(200);
    const similar = (await res.json()) as SimilarIssue[];
    expect(similar.map((s) => s.issue.id)).toEqual([second.id]);
    expect(similar[0]?.reasons).toEqual(["same_page", "same_error", "similar_text"]);
    expect(similar[0]?.score).toBeGreaterThanOrEqual(0.5);

    const list = (await (await send("GET", `/api/projects/${project.id}/issues`, cookie)).json()) as Issue[];
    const counts = Object.fromEntries(list.map((i) => [i.id, i.similarCount]));
    expect(counts[first.id]).toBe(1);
    expect(counts[second.id]).toBe(1);
    expect(counts[closed.id]).toBeUndefined();
  });

  it("stops counting a report once it is merged", async () => {
    const { project, cookie } = await signedIn();
    const first = await makeIssue(project.id, invoicesBroken);
    const second = await makeIssue(project.id, invoicesBroken);
    await send("PATCH", `/api/issues/${second.id}`, cookie, { duplicateOf: first.id });
    const similar = (await (await send("GET", `/api/issues/${first.id}/similar`, cookie)).json()) as SimilarIssue[];
    expect(similar).toEqual([]);
  });

  it("404s another user's report", async () => {
    const { cookie } = await signedIn();
    const theirs = await makeIssue((await makeProject((await makeUser()).id)).id, invoicesBroken);
    expect((await send("GET", `/api/issues/${theirs.id}/similar`, cookie)).status).toBe(404);
  });
});

describe("a project's own AI key", () => {
  const embedder = vi.fn<Embedder>();
  const withAi = createApp({ ...fromEnv(), ai: { encryptionKey: Buffer.alloc(32, 9).toString("base64"), embedder } });

  it("is kept sealed, and the project only says it has one", async () => {
    const { project, cookie } = await signedIn();
    const res = await send(
      "PATCH",
      `/api/projects/${project.id}`,
      cookie,
      { aiKey: "sk-test-0123456789abcdefghij" },
      withAi,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as Project & Record<string, unknown>;
    expect(body.aiKey).toBe(true);
    expect(JSON.stringify(body)).not.toContain("sk-test");
    const row = await getStore().projects.get(project.id);
    expect(row?.aiKey).toMatch(/^v1\./);
    expect(row?.aiKey).not.toContain("sk-test");

    const cleared = await send("PATCH", `/api/projects/${project.id}`, cookie, { aiKey: null }, withAi);
    expect(((await cleared.json()) as Project).aiKey).toBe(false);
  });

  it("can't be saved on a server that can't seal it", async () => {
    const { project, cookie } = await signedIn();
    const without = createApp({ ...fromEnv(), ai: undefined });
    const res = await send(
      "PATCH",
      `/api/projects/${project.id}`,
      cookie,
      { aiKey: "sk-test-0123456789abcdefghij" },
      without,
    );
    expect(res.status).toBe(409);
    expect((await getStore().projects.get(project.id))?.aiKey).toBeNull();
  });

  it("embeds each new report with the project's key, and compares what they mean", async () => {
    embedder.mockReset();
    embedder.mockImplementation(async (text) => (/checkout|purchase/i.test(text) ? [1, 0.1, 0] : [0, 0, 1]));
    const { project, cookie } = await signedIn();
    await send("PATCH", `/api/projects/${project.id}`, cookie, { aiKey: "sk-test-0123456789abcdefghij" }, withAi);

    const ids: string[] = [];
    for (const text of ["Checkout is broken", "I cannot complete my purchase"]) {
      const fd = new FormData();
      fd.append(
        "json",
        JSON.stringify({ projectKey: project.key, text, metadata: { ...invoicesBroken.metadata, consoleErrors: [] } }),
      );
      fd.append("screenshot", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "s.png", { type: "image/png" }));
      const res = await withAi.request("/ingest", { method: "POST", body: fd });
      expect(res.status).toBe(201);
      ids.push(((await res.json()) as { id: string }).id);
    }
    await vi.waitFor(async () => {
      for (const id of ids) expect((await getStore().issues.get(id))?.embedding).not.toBeNull();
    });
    expect(embedder).toHaveBeenCalledWith(
      "Invoices\nCheckout is broken",
      expect.objectContaining({ apiKey: "sk-test-0123456789abcdefghij" }),
    );

    const similar = (await (
      await send("GET", `/api/issues/${ids[0]}/similar`, cookie, undefined, withAi)
    ).json()) as SimilarIssue[];
    expect(similar.map((s) => [s.issue.id, s.reasons])).toEqual([[ids[1], ["same_page", "similar_meaning"]]]);
  });

  it("leaves a report to the heuristics when embedding fails", async () => {
    embedder.mockReset();
    embedder.mockRejectedValue(new Error("401 invalid key"));
    const { project, cookie } = await signedIn();
    await send("PATCH", `/api/projects/${project.id}`, cookie, { aiKey: "sk-test-0123456789abcdefghij" }, withAi);
    const fd = new FormData();
    fd.append("json", JSON.stringify({ projectKey: project.key, text: "broken", metadata: invoicesBroken.metadata }));
    fd.append("screenshot", new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "s.png", { type: "image/png" }));
    const res = await withAi.request("/ingest", { method: "POST", body: fd });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await vi.waitFor(() => expect(embedder).toHaveBeenCalled());
    expect((await getStore().issues.get(id))?.embedding).toBeNull();
  });
});
