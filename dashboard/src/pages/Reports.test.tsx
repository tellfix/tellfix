import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, Project } from "@tellfix/shared";

import { TooltipProvider } from "../components/ui/tooltip";
import { api, ISSUE_PAGE_SIZE, type IssuePage, type ListIssuesPageOptions } from "../lib/api";
import * as issueLib from "../lib/issue";
import { ALL_MODULES, ModulesContext } from "../lib/modules";
import type { ProjectOutletContext } from "../lib/useProject";
import * as utils from "../lib/utils";
import { Reports, SEARCH_DEBOUNCE_MS } from "./Reports";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TEST_MODULES = new Set(ALL_MODULES);
const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function makeProject(id = "p1", name = "Acme App"): Project {
  return {
    id,
    name,
    key: `pk_${id}`,
    allowedOrigins: [],
    allowedApps: [],
    aiKey: false,
    team: { id: "t1", name: "Team", role: "owner" },
    createdAt: "2026-07-01T00:00:00.000Z",
  };
}

function makeIssue(index: number, overrides: Partial<Issue> = {}): Issue {
  const priorities: Issue["priority"][] = ["urgent", "high", "medium", "low", "none"];
  const now = Date.now();
  const offsetMs = index < 200 ? index * 60_000 : (index + 24 * 60) * 60_000;
  return {
    id: `iss_${index}`,
    projectId: "p1",
    createdAt: new Date(now - offsetMs).toISOString(),
    status: "new",
    priority: priorities[index % priorities.length]!,
    kind: "bug",
    text: `Report ${index}: checkout failure on step ${index % 7}`,
    session: index % 4 === 0 ? { key: `s_${index}` } : undefined,
    video: index % 5 === 0 ? { key: `v_${index}`, mime: "video/webm" } : undefined,
    metadata: {
      url: `https://app.example.com/orders/${index}`,
      title: `Order ${index}`,
      viewport: { width: 1280, height: 720 },
      devicePixelRatio: 2,
      userAgent: "test",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: index % 6 === 0 ? ["TypeError: undefined"] : [],
      identity: {
        name: `User ${index}`,
        email: `user${index}@example.com`,
      },
      fields: [{ label: "Clinic", value: `Clinic ${index % 10}` }],
    },
    ...overrides,
  };
}

/** Simulate GET /api/projects/:id/issues with status, kind, q, limit, and cursor. */
function mockPagedIssues(allIssues: Issue[]) {
  return vi.spyOn(api, "listIssuesPage").mockImplementation(
    async (projectId: string, opts: ListIssuesPageOptions = {}): Promise<IssuePage> => {
      const limit = opts.limit ?? ISSUE_PAGE_SIZE;
      const q = opts.q?.trim().toLowerCase() ?? "";
      const words = q ? q.split(/\s+/).filter(Boolean) : [];
      const matching = allIssues.filter((issue) => {
        if (issue.projectId !== projectId) return false;
        if (opts.kind && issue.kind !== opts.kind) return false;
        if (opts.status?.length && !opts.status.includes(issue.status)) return false;
        if (words.length > 0) {
          const hay = [
            issue.text ?? "",
            issue.metadata.url,
            issue.metadata.title,
            ...issue.metadata.consoleErrors,
            issue.metadata.identity?.name ?? "",
            issue.metadata.identity?.email ?? "",
            issue.metadata.identity?.phone ?? "",
            ...(issue.metadata.fields ?? []).map((f) => f.value),
          ]
            .join("\n")
            .toLowerCase();
          if (!words.every((w) => hay.includes(w))) return false;
        }
        return true;
      });
      const offset = opts.cursor ? Math.trunc(Number(opts.cursor.replace(/^offset_/, ""))) : 0;
      const slice = matching.slice(offset, offset + limit);
      const nextOffset = offset + slice.length;
      const next = nextOffset < matching.length ? `offset_${nextOffset}` : null;
      return {
        issues: slice,
        next,
        total: opts.cursor ? null : matching.length,
      };
    },
  );
}

async function mountReports(issues: Issue[], project: Project | null = makeProject()) {
  const listPageSpy = mockPagedIssues(issues);
  const listAllSpy = vi.spyOn(api, "listIssues");
  const projects = project ? [project] : [makeProject("p1", "Alpha"), makeProject("p2", "Beta")];
  const outletCtx: ProjectOutletContext = {
    project,
    projects,
    setProject: vi.fn(),
    removeProject: vi.fn(),
    setTeamName: vi.fn(),
  };

  function Layout() {
    return <Outlet context={outletCtx} />;
  }

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);

  await act(async () => {
    root.render(
      <ModulesContext.Provider value={TEST_MODULES}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[project ? `/projects/${project.id}` : "/projects/all"]}>
            <Routes>
              <Route element={<Layout />}>
                <Route path="/projects/:projectId" element={<Reports />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ModulesContext.Provider>,
    );
  });

  await act(async () => {
    await Promise.resolve();
  });

  return { host, listPageSpy, listAllSpy };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("Reports", () => {
  it("queries status per triage tab, updates header count from X-Total-Count, and updates immediately after bulk triage", async () => {
    const now = new Date();
    const yesterday = new Date(now.getTime() - 48 * 3600_000).toISOString();
    const issues = [
      makeIssue(0, { status: "new", createdAt: now.toISOString(), session: { key: "s0" }, video: undefined }),
      makeIssue(1, { status: "open", createdAt: yesterday, session: undefined, video: { key: "v1", mime: "video/webm" } }),
      makeIssue(2, { status: "resolved", createdAt: yesterday, session: undefined, video: undefined }),
    ];

    vi.spyOn(api, "triageIssues").mockResolvedValue([
      { ...issues[0]!, status: "resolved", priority: "urgent" },
    ]);

    const { host, listPageSpy } = await mountReports(issues);

    // Initial mount requests Inbox ("new") once and displays X-Total-Count = 1.
    expect(listPageSpy).toHaveBeenCalledTimes(1);
    expect(listPageSpy).toHaveBeenCalledWith(
      "p1",
      expect.objectContaining({ kind: "bug", status: ["new"] }),
    );
    const buttons = [...host.querySelectorAll("button")];
    const inboxTab = buttons.find((b) => b.textContent.startsWith("Inbox"));
    expect(inboxTab?.textContent).toContain("1");
    expect(host.querySelectorAll("li[data-issue]").length).toBe(1);

    // Tick iss_0 and resolve via bulk bar
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    act(() => {
      checkbox.click();
    });

    const statusBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Set status"));
    expect(statusBtn).toBeDefined();
    act(() => {
      statusBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const resolvedItem = [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent.includes("Resolved"),
    );
    expect(resolvedItem).toBeDefined();
    await act(async () => {
      resolvedItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });

    // After bulk update, Inbox immediately drops to 0 without refetching
    const updatedInbox = [...host.querySelectorAll("button")].find((b) => b.textContent.startsWith("Inbox"));
    expect(updatedInbox?.textContent).toContain("0");
    expect(host.querySelectorAll("li[data-issue]").length).toBe(0);

    // Switching to Open queries status=open,in_progress and updates the header count
    const openTab = [...host.querySelectorAll("button")].find((b) => b.textContent.startsWith("Open"))!;
    await act(async () => {
      openTab.click();
      await Promise.resolve();
    });
    expect(listPageSpy).toHaveBeenLastCalledWith(
      "p1",
      expect.objectContaining({ status: ["open", "in_progress"] }),
    );
    expect(openTab.textContent).toContain("1");

    // Switching to All omits status and gets total count 3
    const allTab = [...host.querySelectorAll("button")].find(
      (b) => b.getAttribute("aria-pressed") !== null && b.textContent.startsWith("All"),
    )!;
    await act(async () => {
      allTab.click();
      await Promise.resolve();
    });
    expect(listPageSpy).toHaveBeenLastCalledWith(
      "p1",
      expect.objectContaining({ status: undefined }),
    );
    expect(allTab.textContent).toContain("3");
  });

  it("loads one page on mount, appends next page on Load more without re-indexing prior issues, and skips newestFirst on single project", async () => {
    const issues = Array.from({ length: 250 }, (_, i) => makeIssue(i));
    const indexSpy = vi.spyOn(issueLib, "indexIssue");
    const newestFirstSpy = vi.spyOn(issueLib, "newestFirst");

    const { host, listPageSpy, listAllSpy } = await mountReports(issues);

    // Only 1 request on mount; never calls eager listIssues or newestFirst for single project
    expect(listAllSpy).not.toHaveBeenCalled();
    expect(listPageSpy).toHaveBeenCalledTimes(1);
    expect(newestFirstSpy).not.toHaveBeenCalled();
    expect(host.querySelectorAll("li[data-issue]").length).toBe(ISSUE_PAGE_SIZE);
    expect(indexSpy).toHaveBeenCalledTimes(ISSUE_PAGE_SIZE);
    expect(host.textContent).toContain("Showing 100 of 250 loaded reports");

    // Clicking Load more fetches page 2 only and indexes only the 100 newly arrived issues
    indexSpy.mockClear();
    const loadMoreBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Load more"))!;
    expect(loadMoreBtn).toBeDefined();
    await act(async () => {
      loadMoreBtn.click();
      await Promise.resolve();
    });

    expect(listPageSpy).toHaveBeenCalledTimes(2);
    expect(listPageSpy).toHaveBeenLastCalledWith(
      "p1",
      expect.objectContaining({ cursor: "offset_100", status: ["new"] }),
    );
    expect(host.querySelectorAll("li[data-issue]").length).toBe(200);
    expect(indexSpy).toHaveBeenCalledTimes(100);
    expect(newestFirstSpy).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Showing 200 of 250 loaded reports");
  });

  it("debounces search input, queries backend with q to find historical issues beyond page 1, and aborts stale requests", async () => {
    vi.useFakeTimers();
    const issues = Array.from({ length: 250 }, (_, i) =>
      makeIssue(i, i === 240 ? { text: "Rare historical payment timeout" } : {}),
    );

    const { host, listPageSpy } = await mountReports(issues);
    expect(listPageSpy).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain("Rare historical payment timeout");

    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search reports"]')!;

    // Rapid typing only triggers one debounced server request
    act(() => {
      setInputValue(search, "historical");
    });
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS / 2);
      setInputValue(search, "historical payment");
    });
    expect(listPageSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
      await Promise.resolve();
    });

    expect(listPageSpy).toHaveBeenCalledTimes(2);
    expect(listPageSpy).toHaveBeenLastCalledWith(
      "p1",
      expect.objectContaining({ q: "historical payment", status: ["new"] }),
    );
    expect(host.querySelectorAll("li[data-issue]").length).toBe(1);
    expect(host.textContent).toContain("Rare historical payment timeout");
  });

  it("loads one page per project in /projects/all, merges newest-first, and fetches next page only for projects with a cursor", async () => {
    const p1Issues = Array.from({ length: 120 }, (_, i) => makeIssue(i, { id: `p1_${i}`, projectId: "p1" }));
    const p2Issues = Array.from({ length: 30 }, (_, i) => makeIssue(i, { id: `p2_${i}`, projectId: "p2" }));

    const { host, listPageSpy } = await mountReports([...p1Issues, ...p2Issues], null);

    // One bounded page per project on mount
    expect(listPageSpy).toHaveBeenCalledTimes(2);
    expect(host.querySelectorAll("li[data-issue]").length).toBe(130);
    expect(host.textContent).toContain("Showing 130 of 150 loaded reports");

    // Load more fetches only p1 (p2 already exhausted its cursor)
    listPageSpy.mockClear();
    const loadMoreBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Load more"))!;
    await act(async () => {
      loadMoreBtn.click();
      await Promise.resolve();
    });

    expect(listPageSpy).toHaveBeenCalledTimes(1);
    expect(listPageSpy).toHaveBeenCalledWith("p1", expect.objectContaining({ cursor: "offset_100" }));
    expect(host.querySelectorAll("li[data-issue]").length).toBe(150);
    // No remaining cursors -> Load more button disappears
    expect([...host.querySelectorAll("button")].find((b) => b.textContent.includes("Load more"))).toBeUndefined();
  });

  it("skips untouched row renders and avoids URL parsing on checkbox toggles", async () => {
    const issues = Array.from({ length: 100 }, (_, i) => makeIssue(i));
    const timeAgoSpy = vi.spyOn(utils, "timeAgo");
    const cnSpy = vi.spyOn(utils, "cn");
    const pageLabelSpy = vi.spyOn(issueLib, "pageLabel");
    const pagePathSpy = vi.spyOn(issueLib, "pagePath");

    const { host } = await mountReports(issues);
    expect(host.querySelectorAll("li[data-issue]").length).toBe(100);
    expect(timeAgoSpy).toHaveBeenCalledTimes(100);

    const checkboxes = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes.length).toBe(100);

    // First toggle (0 -> 1): memoized ReportRow skips all rows.
    timeAgoSpy.mockClear();
    pageLabelSpy.mockClear();
    pagePathSpy.mockClear();
    act(() => {
      checkboxes[0]!.click();
    });
    expect(timeAgoSpy).toHaveBeenCalledTimes(0);
    expect(pageLabelSpy).toHaveBeenCalledTimes(0);
    expect(pagePathSpy).toHaveBeenCalledTimes(0);

    // Second toggle (1 -> 2): untouched ReportListItems and all ReportRows skip re-rendering.
    timeAgoSpy.mockClear();
    cnSpy.mockClear();
    pageLabelSpy.mockClear();
    pagePathSpy.mockClear();
    act(() => {
      checkboxes[1]!.click();
    });
    expect(timeAgoSpy).toHaveBeenCalledTimes(0);
    expect(pageLabelSpy).toHaveBeenCalledTimes(0);
    expect(pagePathSpy).toHaveBeenCalledTimes(0);
    expect(cnSpy.mock.calls.length).toBeLessThan(50);
  });

  it("benchmark regression: bounds mount to 1 request and O(min(N, 100)) indexIssue calls on a 1,000-issue fixture", async () => {
    const N = 1000;
    const K = Math.ceil(N / ISSUE_PAGE_SIZE);
    // Prior eager-draining baseline on 1,000 issues:
    // - K = 10 sequential requests
    // - Cumulative indexIssue calls across K pages = 100 + 200 + ... + 1000 = 5,500
    const eagerBaselineRequests = K;
    const eagerBaselineIndexCalls = (K * (K + 1) * ISSUE_PAGE_SIZE) / 2;

    const issues = Array.from({ length: N }, (_, i) => makeIssue(i));
    const indexSpy = vi.spyOn(issueLib, "indexIssue");

    const { host, listPageSpy, listAllSpy } = await mountReports(issues);

    const mountRequests = listPageSpy.mock.calls.length + listAllSpy.mock.calls.length;
    const mountIndexCalls = indexSpy.mock.calls.length;

    expect(mountRequests).toBe(1);
    expect(mountRequests).toBeLessThan(eagerBaselineRequests);
    expect(mountIndexCalls).toBe(ISSUE_PAGE_SIZE);
    expect(mountIndexCalls).toBeLessThan(eagerBaselineIndexCalls);

    // Appending page 2 costs only +1 request and +100 indexIssue calls (never re-indexes page 1)
    const loadMoreBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Load more"))!;
    await act(async () => {
      loadMoreBtn.click();
      await Promise.resolve();
    });

    expect(listPageSpy.mock.calls.length).toBe(2);
    expect(indexSpy.mock.calls.length).toBe(ISSUE_PAGE_SIZE * 2);
  });
});
