import type { Context } from "hono";
import { describe, expect, it, vi } from "vitest";
import type { IssuePriority } from "@tellfix/shared";

import type { IssueRecord, ProjectRecord, Store } from "../store/types.ts";
import type { AppEnv } from "../types.ts";
import { exportMatching, streamExport } from "./issue-export.ts";

const project = { id: "p1", name: "Acme", teamId: "t1" } as ProjectRecord;

function report(n: number, priority: IssuePriority = "none"): IssueRecord {
  return {
    id: `i${String(n).padStart(4, "0")}`,
    projectId: "p1",
    createdAt: new Date(1_000_000 - n),
    priority,
    metadata: { consoleErrors: [] },
  } as unknown as IssueRecord;
}

/** A store that answers with these pages, one per read. */
function reading(...pages: IssueRecord[][]) {
  const listForProject = vi.fn<Store["issues"]["listForProject"]>(async () => pages.shift() ?? []);
  const store = { issues: { listForProject } } as unknown as Store;
  const c = { get: () => ({ store, options: { dashboardOrigin: "https://app.test" } }) } as unknown as Context<AppEnv>;
  return { c, store, listForProject };
}

const pageOf = (from: number, size = 100) => Array.from({ length: size }, (_, i) => report(from + i));

describe("streamExport", () => {
  it("reads on only as the file is downloaded, and stops when the download is given up", async () => {
    const { c, store, listForProject } = reading(pageOf(0), pageOf(100), pageOf(200), pageOf(300, 5));
    const reader = (await streamExport(c, project, exportMatching(store, "p1", {}))).getReader();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listForProject).toHaveBeenCalledTimes(1);
    await reader.read();
    await reader.read();
    expect(listForProject).toHaveBeenCalledTimes(2);
    await reader.cancel();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(listForProject).toHaveBeenCalledTimes(2);
  });

  it("fails before the response when the first read does, and breaks the file off when a later one does", async () => {
    const down = reading();
    down.listForProject.mockRejectedValue(new Error("down"));
    await expect(streamExport(down.c, project, exportMatching(down.store, "p1", {}))).rejects.toThrow("down");

    const later = reading(pageOf(0));
    later.listForProject.mockResolvedValueOnce(pageOf(0)).mockRejectedValueOnce(new Error("lost"));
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
    const { store, listForProject } = reading(first, [report(100, "low"), { ...first[3]!, priority: "none" }]);
    const ids: string[] = [];
    for await (const rows of exportMatching(store, "p1", { sort: "priority" })) ids.push(...rows.map((r) => r.id));
    expect(ids).toHaveLength(101);
    expect(new Set(ids).size).toBe(101);
    expect(listForProject.mock.calls[1]?.[1]?.after).toEqual({
      id: "i0099",
      createdAt: first[99]!.createdAt,
      priorityRank: 0,
    });
  });
});
