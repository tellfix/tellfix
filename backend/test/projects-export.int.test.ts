import type { ExecutionContext } from "hono";
import { describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { CSV_BOM, CSV_HEADERS } from "../src/lib/csv.ts";
import { serveThenCleanUp } from "../src/runtime/workers.ts";
import { getStore } from "../src/store/index.ts";
import { authCookie, makeIssue, makeProject, makeUser, REPORT_METADATA } from "./helpers.ts";

/** Minimal RFC 4180 parser for verifying exported CSV payloads in tests. */
function parseCsv(raw: string): string[][] {
  const text = raw.startsWith(CSV_BOM) ? raw.slice(1) : raw;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell === "") {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      row.push(cell);
      if (row.length > 1 || row[0] !== "") rows.push(row);
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

describe("GET /api/projects/:id/issues/export.csv", () => {
  it("enforces authentication and project membership", async () => {
    const owner = await makeUser();
    const outsider = await makeUser();
    const project = await makeProject(owner.id);

    const unauth = await app.request(`/api/projects/${project.id}/issues/export.csv`);
    expect(unauth.status).toBe(401);

    const other = await app.request(`/api/projects/${project.id}/issues/export.csv`, {
      headers: { cookie: await authCookie(outsider.id) },
    });
    expect(other.status).toBe(404);
  });

  it("returns 400 JSON on invalid query parameters", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const res = await app.request(`/api/projects/${project.id}/issues/export.csv?sort=invalid`, {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(400);
    expect(res.headers.get("content-type")).toContain("application/json");
  });

  it("streams more than 100 issues without truncation and sets CSV headers with BOM", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    await getStore().projects.update(project.id, { name: "Acme / Prod App!" });
    const baseTime = Date.parse("2026-01-01T00:00:00.000Z");

    for (let i = 0; i < 125; i += 1) {
      await makeIssue(project.id, {
        text: `Issue #${i}`,
        createdAt: new Date(baseTime + i * 1000),
      });
    }

    const res = await app.request(`/api/projects/${project.id}/issues/export.csv`, {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    const disposition = res.headers.get("content-disposition") ?? "";
    expect(disposition).toMatch(/^attachment; filename="acme-prod-app-issues-\d{4}-\d{2}-\d{2}\.csv"$/);

    const rawBytes = new Uint8Array(await res.arrayBuffer());
    expect(Array.from(rawBytes.slice(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
    const body = new TextDecoder("utf-8").decode(rawBytes);
    const rows = parseCsv(body);
    expect(rows[0]).toEqual([...CSV_HEADERS]);
    expect(rows).toHaveLength(126); // 1 header + 125 rows
    // Newest first
    expect(rows[1]?.[3]).toBe("Issue #124");
    expect(rows[125]?.[3]).toBe("Issue #0");
  });

  it("supports filtering, sorting, and formula injection neutralization", async () => {
    const me = await makeUser("alice@example.com");
    const project = await makeProject(me.id);
    const cookie = await authCookie(me.id);

    const low = await makeIssue(project.id, {
      text: '=HYPERLINK("https://evil.test","click")',
      priority: "low",
      status: "open",
      createdAt: new Date("2026-02-01T00:00:00Z"),
      metadata: {
        ...REPORT_METADATA,
        identity: { name: "+Bob", email: "bob@example.com" },
        consoleErrors: ["TypeError: boom"],
      },
    });
    const urgent = await makeIssue(project.id, {
      text: "-2+3 critical bug",
      priority: "urgent",
      status: "open",
      sessionKey: "sessions/urgent.json.gz",
      createdAt: new Date("2026-01-15T00:00:00Z"),
      metadata: {
        ...REPORT_METADATA,
        identity: { name: "@carol", email: "carol@example.com" },
        consoleErrors: [],
      },
    });
    const feature = await makeIssue(project.id, {
      text: "Export to CSV",
      kind: "feature",
      status: "new",
      createdAt: new Date("2026-02-05T00:00:00Z"),
    });

    // Assign and tag `urgent`
    const store = getStore();
    if (store.collaboration) {
      const tag = await store.collaboration.createTag({
        projectId: project.id,
        name: "payments",
        slug: "payments",
        description: null,
      });
      await app.request(`/api/issues/${urgent.id}`, {
        method: "PATCH",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ assigneeId: me.id, tagIds: [tag.id] }),
      });
    }

    // 1. Sort by priority
    const byPrio = await app.request(`/api/projects/${project.id}/issues/export.csv?kind=bug&sort=priority`, {
      headers: { cookie },
    });
    expect(byPrio.status).toBe(200);
    const prioRows = parseCsv(await byPrio.text());
    expect(prioRows).toHaveLength(3);
    expect(prioRows[1]?.[0]).toBe(urgent.id);
    expect(prioRows[1]?.[3]).toBe("'-2+3 critical bug");
    expect(prioRows[1]?.[7]).toBe("Test");
    expect(prioRows[1]?.[8]).toBe("payments");
    expect(prioRows[1]?.[9]).toBe("'@carol");
    expect(prioRows[2]?.[0]).toBe(low.id);
    expect(prioRows[2]?.[3]).toBe(`'=HYPERLINK("https://evil.test","click")`);
    expect(prioRows[2]?.[9]).toBe("'+Bob");
    expect(prioRows[2]?.[15]).toBe("1");

    // 2. Quick filter (replay)
    const replays = await app.request(`/api/projects/${project.id}/issues/export.csv?filter=replay`, {
      headers: { cookie },
    });
    const replayRows = parseCsv(await replays.text());
    expect(replayRows).toHaveLength(2);
    expect(replayRows[1]?.[0]).toBe(urgent.id);

    // 3. Kind filter (feature)
    const features = await app.request(`/api/projects/${project.id}/issues/export.csv?kind=feature`, {
      headers: { cookie },
    });
    const featureRows = parseCsv(await features.text());
    expect(featureRows).toHaveLength(2);
    expect(featureRows[1]?.[0]).toBe(feature.id);
  });

  it("exports the reports picked, in the order given, and none that isn't the project's", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const elsewhere = await makeIssue((await makeProject(me.id)).id);
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) ids.push((await makeIssue(project.id, { text: `Issue ${i}` })).id);
    const post = async (body: unknown) =>
      app.request(`/api/projects/${project.id}/issues/export.csv`, {
        method: "POST",
        headers: { cookie: await authCookie(me.id), "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const picked = [ids[1], elsewhere.id, "gone", ids[2], ids[1]];
    const res = await post({ ids: picked });
    expect(res.status).toBe(200);
    const rows = parseCsv(await res.text());
    expect(rows.slice(1).map((row) => row[0])).toEqual([ids[1], ids[2]]);
    expect(rows[1]?.[1]).toBe(project.name);
    expect(rows[1]?.[16]).toMatch(new RegExp(`/projects/${project.id}/issues/${ids[1]}$`));

    expect((await post({ ids: [] })).status).toBe(400);
    expect((await post({ ids: Array.from({ length: 2000 }, () => crypto.randomUUID()) })).status).toBe(204);

    const empty = await app.request(`/api/projects/${project.id}/issues/export.csv?kind=feature`, {
      headers: { cookie: await authCookie(me.id) },
    });
    expect(empty.status).toBe(204);
  });

  it("still has the database while the file is being read, on a host that closes it after the response", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    for (let i = 0; i < 250; i += 1) await makeIssue(project.id, { text: `Issue ${i}` });
    const store = getStore();
    let open = true;
    const read = store.issues.listExportRows.bind(store.issues);
    vi.spyOn(store.issues, "listExportRows").mockImplementation(async (...args) => {
      if (!open) throw new Error("the connection is closed");
      return read(...args);
    });
    const cookie = await authCookie(me.id);
    const kept: Promise<unknown>[] = [];
    const res = await serveThenCleanUp(
      { waitUntil: (task) => void kept.push(task), passThroughOnException: () => {} },
      async (ctx) =>
        app.fetch(
          new Request(`http://localhost/api/projects/${project.id}/issues/export.csv`, { headers: { cookie } }),
          undefined,
          ctx as ExecutionContext,
        ),
      async () => {
        open = false;
      },
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(parseCsv(await res.text())).toHaveLength(251);
    await Promise.all(kept);
    expect(open).toBe(false);
    vi.restoreAllMocks();
  });

  it("uses lean export store methods for GET and POST export.csv and matches full CSV output", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const cookie = await authCookie(me.id);
    const store = getStore();

    const textIssue = await makeIssue(project.id, {
      text: "Checkout fails",
      createdAt: new Date("2026-03-03T00:00:00Z"),
      region: { x: 1, y: 2, width: 100, height: 50, selector: "button.pay" },
      metadata: {
        ...REPORT_METADATA,
        viewport: { width: 1440, height: 900 },
        consoleErrors: ["Err 1", "Err 2"],
        console: [{ at: 1, level: "log", text: "huge console entry" }],
      },
    });
    const crashIssue = await makeIssue(project.id, {
      text: null,
      createdAt: new Date("2026-03-02T00:00:00Z"),
      crash: {
        kind: "crash",
        at: 1_700_000_000_000,
        exception: "NSInvalidArgumentException",
        reason: "Bad state",
        appVersion: "2.1.0",
        build: "42",
        stackHead: "0 App 0x001",
        stackLines: 12,
      },
      metadata: {
        ...REPORT_METADATA,
        platform: "ios",
        viewport: { width: 390, height: 844 },
        consoleErrors: [],
      },
    });
    const fallbackIssue = await makeIssue(project.id, {
      text: null,
      createdAt: new Date("2026-03-01T00:00:00Z"),
      metadata: {
        ...REPORT_METADATA,
        title: "",
        url: "",
        app: { id: "com.acme.ios", name: "Acme Mobile", version: "1.0.0", build: "1" },
        consoleErrors: ["Err A"],
      },
    });
    await store.issues.setTranscript(textIssue.id, "audio", { status: "done", text: "audio transcript secret" });
    await store.triage?.setEmbedding(
      textIssue.id,
      Array.from({ length: 64 }, () => 0.25),
    );

    const listFullSpy = vi.spyOn(store.issues, "listForProject");
    const getManySpy = vi.spyOn(store.issues, "getMany");
    const listExportSpy = vi.spyOn(store.issues, "listExportRows");
    const getExportSpy = vi.spyOn(store.issues, "getExportRowsByIds");

    try {
      const getRes = await app.request(`/api/projects/${project.id}/issues/export.csv`, { headers: { cookie } });
      expect(getRes.status).toBe(200);
      const getCsv = await getRes.text();

      const postRes = await app.request(`/api/projects/${project.id}/issues/export.csv`, {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ ids: [textIssue.id, crashIssue.id, fallbackIssue.id] }),
      });
      expect(postRes.status).toBe(200);
      const postCsv = await postRes.text();

      expect(listFullSpy).not.toHaveBeenCalled();
      expect(getManySpy).not.toHaveBeenCalled();
      expect(listExportSpy).toHaveBeenCalledTimes(1);
      expect(getExportSpy).toHaveBeenCalledTimes(1);

      expect(postCsv).toBe(getCsv);
      const rows = parseCsv(getCsv);
      expect(rows).toHaveLength(4);
      // Text title, viewport, console error count
      expect(rows[1]?.[2]).toBe("Checkout fails");
      expect(rows[1]?.[14]).toBe("1440x900");
      expect(rows[1]?.[15]).toBe("2");
      // Crash title, viewport, 0 console errors
      expect(rows[2]?.[2]).toContain("NSInvalidArgumentException");
      expect(rows[2]?.[14]).toBe("390x844");
      expect(rows[2]?.[15]).toBe("0");
      // Fallback app name title
      expect(rows[3]?.[2]).toBe("Acme Mobile");
      expect(rows[3]?.[15]).toBe("1");
    } finally {
      listFullSpy.mockRestore();
      getManySpy.mockRestore();
      listExportSpy.mockRestore();
      getExportSpy.mockRestore();
    }
  });
});
