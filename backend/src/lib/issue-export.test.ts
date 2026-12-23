import type { Context } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { IssuePriority } from "@tellfix/shared";

import type { IssueExportRecord, ProjectRecord, Store } from "../store/types.ts";
import type { AppEnv } from "../types.ts";
import { exportById, exportMatching, streamExport } from "./issue-export.ts";

const project = { id: "p1", name: "Acme", teamId: "t1" } as ProjectRecord;

function report(
  n: number,
  priority: IssuePriority = "none",
  overrides: Partial<IssueExportRecord> = {},
): IssueExportRecord {
  return {
    id: `i${String(n).padStart(4, "0")}`,
    projectId: "p1",
    createdAt: new Date(1_000_000 - n),
    status: "open",
    priority,
    statusChangedAt: null,
    assigneeId: null,
    kind: "bug",
    text: null,
    crash: null,
    consoleErrorCount: 0,
    metadata: { url: "", title: "" },
    ...overrides,
  };
}

/** A store that answers with these pages, one per read. */
function reading(...pages: IssueExportRecord[][]) {
  const listExportRows = vi.fn<Store["issues"]["listExportRows"]>(async () => pages.shift() ?? []);
  const getExportRowsByIds = vi.fn<Store["issues"]["getExportRowsByIds"]>(async () => pages.shift() ?? []);
  const store = { issues: { listExportRows, getExportRowsByIds } } as unknown as Store;
  const c = { get: () => ({ store, options: { dashboardOrigin: "https://app.test" } }) } as unknown as Context<AppEnv>;
  return { c, store, listExportRows, getExportRowsByIds };
}

const pageOf = (from: number, size = 100) => Array.from({ length: size }, (_, i) => report(from + i));

describe("streamExport", () => {
  it("reads on only as the file is downloaded, and stops when the download is given up", async () => {
    const { c, store, listExportRows } = reading(pageOf(0), pageOf(100), pageOf(200), pageOf(300, 5));
    const reader = (await streamExport(c, project, exportMatching(store, "p1", {}))).getReader();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listExportRows).toHaveBeenCalledTimes(1);
    await reader.read();
    await reader.read();
    expect(listExportRows).toHaveBeenCalledTimes(2);
    await reader.cancel();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listExportRows).toHaveBeenCalledTimes(2);
  });

  it("fails before the response when the first read does, and breaks the file off when a later one does", async () => {
    const down = reading();
    down.listExportRows.mockRejectedValue(new Error("down"));
    await expect(streamExport(down.c, project, exportMatching(down.store, "p1", {}))).rejects.toThrow("down");

    const later = reading(pageOf(0));
    later.listExportRows.mockResolvedValueOnce(pageOf(0)).mockRejectedValueOnce(new Error("lost"));
    const file = new Response(await streamExport(later.c, project, exportMatching(later.store, "p1", {})));
    await expect(file.text()).rejects.toThrow("lost");
  });

  it("is a header alone when nothing matches", async () => {
    const { c, store } = reading();
    const text = await new Response(await streamExport(c, project, exportMatching(store, "p1", {}))).text();
    expect(text.trim().split("\r\n")).toHaveLength(1);
    expect(text).toContain("report_url");
  });
});

describe("exportMatching", () => {
  it("lists a report once when its priority drops while the export reads", async () => {
    const first = Array.from({ length: 100 }, (_, i) => report(i, "urgent"));
    const { store, listExportRows } = reading(first, [report(100, "low"), { ...first[3]!, priority: "none" }]);
    const ids: string[] = [];
    for await (const rows of exportMatching(store, "p1", { sort: "priority" })) ids.push(...rows.map((r) => r.id));
    expect(ids).toHaveLength(101);
    expect(new Set(ids).size).toBe(101);
    expect(listExportRows.mock.calls[1]?.[1]?.after).toEqual({
      id: "i0099",
      createdAt: first[99]!.createdAt,
      priorityRank: 0,
    });
  });
});

describe("exportById", () => {
  it("fetches lean rows via getExportRowsByIds, preserves order, and filters project and since", async () => {
    const keep1 = report(1, "high", { createdAt: new Date(2_000) });
    const keep2 = report(2, "low", { createdAt: new Date(3_000) });
    const old = report(3, "low", { createdAt: new Date(1_000) });
    const otherProject = report(4, "low", { projectId: "p2", createdAt: new Date(4_000) });
    const { store, getExportRowsByIds } = reading([keep2, otherProject, old, keep1]);

    const batches: IssueExportRecord[][] = [];
    for await (const rows of exportById(store, "p1", [keep1.id, otherProject.id, old.id, keep2.id, keep1.id], 2_000)) {
      batches.push(rows);
    }

    expect(getExportRowsByIds).toHaveBeenCalledTimes(1);
    expect(getExportRowsByIds).toHaveBeenCalledWith([keep1.id, otherProject.id, old.id, keep2.id]);
    expect(batches).toEqual([[keep1, keep2]]);
  });
});
