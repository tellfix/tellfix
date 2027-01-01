import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes, useLocation, useNavigate, type NavigateFunction } from "react-router";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, Project } from "@tellfix/shared";

import { TooltipProvider } from "../components/ui/tooltip";
import { api, AuthRedirectError, ISSUE_PAGE_SIZE, type IssuePage, type ListIssuesPageOptions } from "../lib/api";
import * as csvDownload from "../lib/csv-download";
import { clearBootCache, firstIssuesPage, prefetchIssuesPage } from "../lib/boot-cache";
import * as issueLib from "../lib/issue";
import * as triageLib from "../lib/triage";
import * as issueCache from "../lib/issue-cache";
import { ALL_MODULES, EVERY_MODULE, ModulesContext } from "../lib/modules";
import { parseReportsParams } from "../lib/reports-params";
import type { ProjectOutletContext } from "../lib/useProject";
import * as utils from "../lib/utils";
import { Reports, SEARCH_DEBOUNCE_MS } from "./Reports";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TEST_MODULES = new Set(ALL_MODULES);
const COLLAB_MODULES = new Set(EVERY_MODULE);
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
    emailCapture: "off",
    nameCapture: false,
    sendReceiptEmail: false,
    sendResolutionEmail: false,
    replyToEmail: null,
    showFixedNotice: false,
    resolutionMessage: null,
    teamAlertEmails: [],
    portalEnabled: false,
    portalSlug: null,
    portalShowDeclined: false,
    portalAllowSubmissions: false,
    portalAllowComments: false,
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

/** Simulate GET /api/projects/:id/issues with status, kind, priority, filter, sort, collaboration filters, q, limit, and cursor. */
function mockPagedIssues(allIssues: Issue[]) {
  const rank: Record<Issue["priority"], number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };
  return vi
    .spyOn(api, "listIssuesPage")
    .mockImplementation(async (projectId: string, opts: ListIssuesPageOptions = {}): Promise<IssuePage> => {
      const limit = opts.limit ?? ISSUE_PAGE_SIZE;
      const q = opts.q?.trim().toLowerCase() ?? "";
      const words = q ? q.split(/\s+/).filter(Boolean) : [];
      const matching = allIssues.filter((issue) => {
        if (issue.projectId !== projectId) return false;
        if (opts.kind && issue.kind !== opts.kind) return false;
        if (opts.status?.length && !opts.status.includes(issue.status)) return false;
        if (opts.priority?.length && !opts.priority.includes(issue.priority)) return false;
        if (opts.filter === "replay" && !issue.session) return false;
        if (opts.filter === "video" && !issue.video) return false;
        if (opts.filter === "errors" && issue.metadata.consoleErrors.length === 0) return false;
        if (opts.filter === "crash" && !issue.crash) return false;
        if (
          opts.filter === "failed_delivery" &&
          !(issue.deliveries ?? []).some((d) => d.status === "failed" && d.destinationId !== undefined)
        ) {
          return false;
        }
        if (opts.assigneeId === "unassigned" && issue.assigneeId) return false;
        if (opts.assigneeId && opts.assigneeId !== "unassigned" && issue.assigneeId !== opts.assigneeId) return false;
        if (opts.tagId && !(issue.tags ?? []).some((t) => t.id === opts.tagId)) return false;
        if (opts.unresolved && !(issue.unresolvedThreadCount && issue.unresolvedThreadCount > 0)) return false;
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
      if (opts.sort === "priority") {
        matching.sort(
          (a, b) =>
            rank[a.priority] - rank[b.priority] ||
            b.createdAt.localeCompare(a.createdAt) ||
            (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
        );
      }
      const offset = opts.cursor ? Math.trunc(Number(opts.cursor.replace(/^offset_/, ""))) : 0;
      const slice = matching.slice(offset, offset + limit);
      const nextOffset = offset + slice.length;
      const next = nextOffset < matching.length ? `offset_${nextOffset}` : null;
      return {
        issues: slice,
        next,
        total: opts.cursor ? null : matching.length,
      };
    });
}

/** Simulate GET /api/projects/:id/issues/counts, as the reports stand when asked. */
function mockIssueCounts(allIssues: Issue[]) {
  return vi.spyOn(api, "issueCounts").mockImplementation(async (projectId, { kind } = {}) => {
    const byStatus = { new: 0, open: 0, in_progress: 0, resolved: 0, closed: 0 };
    for (const issue of allIssues) {
      if (issue.projectId === projectId && (!kind || issue.kind === kind)) byStatus[issue.status] += 1;
    }
    return { byStatus, total: Object.values(byStatus).reduce((a, b) => a + b, 0) };
  });
}

async function mountReports(
  issues: Issue[],
  project: Project | null = makeProject(),
  initialEntry?: string | { pathname: string; search?: string; state?: unknown },
  modules: ReadonlySet<(typeof EVERY_MODULE)[number]> = TEST_MODULES,
) {
  const listPageSpy = mockPagedIssues(issues);
  const countsSpy = mockIssueCounts(issues);
  const projects = project ? [project] : [makeProject("p1", "Alpha"), makeProject("p2", "Beta")];
  const outletCtx: ProjectOutletContext = {
    project,
    projects,
    setProject: vi.fn(),
    removeProject: vi.fn(),
    setTeamName: vi.fn(),
  };

  const locationBox: { current: ReturnType<typeof useLocation> | null } = { current: null };
  const navigateBox: { current: NavigateFunction | null } = { current: null };
  function LocationSpy() {
    const loc = useLocation();
    const navigate = useNavigate();
    useEffect(() => {
      locationBox.current = loc;
      navigateBox.current = navigate;
    }, [loc, navigate]);
    return null;
  }

  function Layout() {
    return (
      <>
        <LocationSpy />
        <Outlet context={outletCtx} />
      </>
    );
  }

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);

  const entry = initialEntry ?? (project ? `/projects/${project.id}` : "/projects/all");

  await act(async () => {
    root.render(
      <ModulesContext value={modules}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[entry]}>
            <Routes>
              <Route element={<Layout />}>
                <Route path="/projects/:projectId" element={<Reports />} />
                <Route path="/projects/:projectId/issues/:issueId" element={<div data-detail />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ModulesContext>,
    );
  });

  await act(async () => {
    await Promise.resolve();
  });

  return {
    host,
    listPageSpy,
    countsSpy,
    getLocation: () => locationBox.current!,
    navigate: (to: string | number) =>
      act(async () => {
        if (typeof to === "number") await navigateBox.current!(to);
        else await navigateBox.current!(to);
        await Promise.resolve();
      }),
  };
}

/** Lets the list's own follow-up reads (timers, then their answers) land. */
async function settle(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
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
      makeIssue(1, {
        status: "open",
        createdAt: yesterday,
        session: undefined,
        video: { key: "v1", mime: "video/webm" },
      }),
      makeIssue(2, { status: "resolved", createdAt: yesterday, session: undefined, video: undefined }),
    ];

    vi.spyOn(api, "triageIssues").mockResolvedValue([{ ...issues[0]!, status: "resolved", priority: "urgent" }]);

    const { host, listPageSpy } = await mountReports(issues);

    // Initial mount requests Inbox ("new") once and displays X-Total-Count = 1.
    expect(listPageSpy).toHaveBeenCalledTimes(1);
    expect(listPageSpy).toHaveBeenCalledWith("p1", expect.objectContaining({ kind: "bug", status: ["new"] }));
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
    expect(listPageSpy).toHaveBeenLastCalledWith("p1", expect.objectContaining({ status: ["open", "in_progress"] }));
    expect(openTab.textContent).toContain("1");

    // Switching to All omits status and gets total count 3
    const allTab = [
      ...host.querySelectorAll<HTMLButtonElement>(
        '[role="group"][aria-label="Filter reports by status"] button[aria-pressed]',
      ),
    ].find((b) => b.textContent.startsWith("All"))!;
    await act(async () => {
      allTab.click();
      await Promise.resolve();
    });
    expect(listPageSpy).toHaveBeenLastCalledWith("p1", expect.objectContaining({ status: undefined }));
    expect(allTab.textContent).toContain("3");
  });

  it("loads one page on mount, appends next page on Load more without re-indexing prior issues, and skips newestFirst on single project", async () => {
    const issues = Array.from({ length: 250 }, (_, i) => makeIssue(i));
    const indexSpy = vi.spyOn(issueLib, "indexIssue");
    const newestFirstSpy = vi.spyOn(issueLib, "newestFirst");

    const { host, listPageSpy } = await mountReports(issues);

    // Only 1 request on mount; never calls newestFirst for single project
    expect(listPageSpy).toHaveBeenCalledTimes(1);
    expect(newestFirstSpy).not.toHaveBeenCalled();
    expect(host.querySelectorAll("li[data-issue]").length).toBe(ISSUE_PAGE_SIZE);
    expect(indexSpy).toHaveBeenCalledTimes(ISSUE_PAGE_SIZE);
    expect(host.textContent).toContain("Showing 100 of 250 reports");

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
    expect(host.textContent).toContain("Showing 200 of 250 reports");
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
    expect(host.textContent).toContain("Showing 130 of 150 reports");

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

  it("keeps the loaded reports when Load more fails, says so beside it, and tries again", async () => {
    const issues = Array.from({ length: 250 }, (_, i) => makeIssue(i));
    const { host, listPageSpy } = await mountReports(issues);
    listPageSpy.mockRejectedValueOnce(new Error("Server unavailable"));
    const button = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent.includes(label));

    await act(async () => {
      button("Load more")!.click();
      await Promise.resolve();
    });
    expect(host.querySelectorAll("li[data-issue]").length).toBe(100);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Server unavailable");
    expect(host.textContent).not.toContain("Couldn't load reports");

    await act(async () => {
      button("Try again")!.click();
      await Promise.resolve();
    });
    expect(listPageSpy).toHaveBeenLastCalledWith("p1", expect.objectContaining({ cursor: "offset_100" }));
    expect(host.querySelectorAll("li[data-issue]").length).toBe(200);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("in the all view, holds back a quiet project's old reports until the busy one's newer pages are read", async () => {
    const busy = Array.from({ length: 150 }, (_, i) => makeIssue(i, { id: `busy_${i}`, projectId: "p1" }));
    const yearAgo = new Date(Date.now() - 365 * 24 * 3600_000).toISOString();
    const quiet = [
      makeIssue(0, { id: "quiet_new", projectId: "p2", createdAt: new Date(Date.now() - 30_000).toISOString() }),
      makeIssue(1, { id: "quiet_old", projectId: "p2", createdAt: yearAgo }),
    ];
    const { host } = await mountReports([...busy, ...quiet], null);
    const ids = () => [...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"));

    expect(ids()).toContain("quiet_new");
    expect(ids()).not.toContain("quiet_old");
    expect(ids().at(-1)).toBe("busy_99");

    await act(async () => {
      [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Load more"))!.click();
      await Promise.resolve();
    });
    expect(ids()).toHaveLength(152);
    expect(ids().slice(-2)).toEqual(["busy_149", "quiet_old"]);
  });

  it("reads the next page when every loaded Inbox report is triaged, rather than calling the Inbox empty", async () => {
    const issues = Array.from({ length: 150 }, (_, i) => makeIssue(i));
    vi.spyOn(api, "triageIssues").mockImplementation(async (ids) =>
      issues.filter((i) => ids.includes(i.id)).map((i) => ({ ...i, status: "resolved" as const })),
    );
    const { host, listPageSpy } = await mountReports(issues);

    act(() => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === "Select all")?.click();
    });
    const statusBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Set status"));
    act(() => {
      statusBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const resolvedItem = [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent.includes("Resolved"),
    );
    await act(async () => {
      resolvedItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });
    await settle();

    expect(listPageSpy).toHaveBeenLastCalledWith("p1", expect.objectContaining({ cursor: "offset_100" }));
    expect(host.querySelectorAll("li[data-issue]").length).toBe(50);
    expect(host.textContent).not.toContain("Inbox zero");
  });

  it("a triage that lands after a switch to another tab leaves that tab's reports listed", async () => {
    const issues = [
      makeIssue(0, { id: "new_a", status: "new" }),
      makeIssue(1, { id: "open_a", status: "open" }),
      makeIssue(2, { id: "open_b", status: "in_progress" }),
    ];
    let land: (updated: Issue[]) => void = () => {};
    vi.spyOn(api, "triageIssues").mockImplementation(() => new Promise<Issue[]>((resolve) => (land = resolve)));
    const { host } = await mountReports(issues);

    act(() => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === "Select all")?.click();
    });
    const statusBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Set status"));
    act(() => {
      statusBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const resolvedItem = [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent.includes("Resolved"),
    );
    act(() => {
      resolvedItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const openTab = [...host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((b) =>
      b.textContent.startsWith("Open"),
    )!;
    await act(async () => {
      openTab.click();
      await Promise.resolve();
    });
    const ids = () => [...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"));
    expect(ids()).toEqual(["open_a", "open_b"]);

    await act(async () => {
      land([{ ...issues[0]!, status: "resolved" }]);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(ids()).toEqual(["open_a", "open_b"]);
    expect(openTab.textContent).toContain("2");
  });

  it("counts every tab and the header from one counts read per project, and keeps them right through a triage and its undo", async () => {
    const issues = [
      makeIssue(0, { id: "n1", status: "new" }),
      makeIssue(1, { id: "n2", status: "new" }),
      makeIssue(2, { id: "n3", status: "new" }),
      makeIssue(3, { id: "o1", status: "open" }),
      makeIssue(4, { id: "o2", status: "in_progress" }),
      makeIssue(5, { id: "d1", status: "resolved" }),
      // a feature request lives on the Features board, so isn't counted
      makeIssue(6, { id: "f1", status: "new", kind: "feature" }),
    ];
    const resolved = issues.slice(0, 3).map((i) => ({ ...i, status: "resolved" as const }));
    vi.spyOn(api, "triageIssues")
      .mockResolvedValueOnce(resolved)
      .mockImplementationOnce(async (ids) => issues.filter((i) => ids.includes(i.id)));
    const { host, countsSpy } = await mountReports(issues);
    const tabText = () =>
      [...host.querySelectorAll('[role="group"][aria-label="Filter reports by status"] button[aria-pressed]')]
        .map((b) => b.textContent)
        .filter((t) => /^(Inbox|Open|Done|All)/.test(t));
    const header = () => host.querySelector("h1")?.nextElementSibling?.textContent;

    expect(countsSpy).toHaveBeenCalledTimes(1);
    expect(countsSpy).toHaveBeenCalledWith("p1", { kind: "bug" });
    expect(tabText()).toEqual(["Inbox 3", "Open 2", "Done 1", "All 6"]);
    expect(header()).toBe("6");

    act(() => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === "Select all")?.click();
    });
    const statusBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Set status"));
    act(() => {
      statusBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const resolvedItem = [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent.includes("Resolved"),
    );
    await act(async () => {
      resolvedItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });
    expect(tabText()).toEqual(["Inbox 0", "Open 2", "Done 4", "All 6"]);
    expect(header()).toBe("6");

    const toasts = toast.getToasts();
    const undo = (toasts[toasts.length - 1] as { action?: { onClick: () => void } } | undefined)?.action;
    await act(async () => {
      undo?.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(tabText()).toEqual(["Inbox 3", "Open 2", "Done 1", "All 6"]);
    // the counts were adjusted, not read again
    expect(countsSpy).toHaveBeenCalledTimes(1);
  });

  it("reads the counts once per project in the all view, whatever the tab or search", async () => {
    vi.useFakeTimers();
    const issues = [
      makeIssue(0, { id: "a", projectId: "p1", status: "new" }),
      makeIssue(1, { id: "b", projectId: "p2", status: "open" }),
    ];
    const { host, countsSpy } = await mountReports(issues, null);
    expect(countsSpy).toHaveBeenCalledTimes(2);
    expect(countsSpy).toHaveBeenCalledWith("p1", { kind: "bug" });
    expect(countsSpy).toHaveBeenCalledWith("p2", { kind: "bug" });
    const tabs = () =>
      [
        ...host.querySelectorAll<HTMLButtonElement>(
          '[role="group"][aria-label="Filter reports by status"] button[aria-pressed]',
        ),
      ].filter((b) => /^(Inbox|Open|Done|All) /.test(b.textContent));
    expect(tabs().map((b) => b.textContent)).toEqual(["Inbox 1", "Open 1", "Done 0", "All 2"]);

    await act(async () => {
      tabs()[1]!.click();
      await Promise.resolve();
    });
    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search reports"]')!;
    await act(async () => {
      setInputValue(search, "report");
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
      await Promise.resolve();
    });
    expect(countsSpy).toHaveBeenCalledTimes(2);
    expect(tabs().map((b) => b.textContent)).toEqual(["Inbox 1", "Open 1", "Done 0", "All 2"]);
  });

  it("opens on Open when no tab is picked and nothing is new", async () => {
    const issues = [makeIssue(0, { id: "a", status: "open" }), makeIssue(1, { id: "b", status: "in_progress" })];
    const { host, listPageSpy } = await mountReports(issues);
    const tab = (label: string) =>
      [...host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((b) =>
        b.textContent.startsWith(label),
      );

    expect(tab("Open")?.getAttribute("aria-pressed")).toBe("true");
    expect(listPageSpy).toHaveBeenLastCalledWith("p1", expect.objectContaining({ status: ["open", "in_progress"] }));
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual(["a", "b"]);
  });

  it("back from a report in an older page, reads on to its row", async () => {
    // jsdom has no CSS.escape (these ids need no escaping) nor scrolling
    vi.stubGlobal("CSS", { escape: (s: string) => s });
    const scrolled = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { value: scrolled, configurable: true });
    const issues = Array.from({ length: 250 }, (_, i) => makeIssue(i));
    const { host, listPageSpy } = await mountReports(issues, makeProject(), {
      pathname: "/projects/p1",
      state: { tab: "inbox", from: "iss_240" },
    });
    await settle();

    expect(listPageSpy).toHaveBeenCalledTimes(3);
    const li = host.querySelector('li[data-issue="iss_240"]');
    expect(li?.hasAttribute("data-returned")).toBe(true);
    expect(document.activeElement).toBe(li?.querySelector("a[data-row]"));
    expect(scrolled).toHaveBeenCalledTimes(1);
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  }, 15_000);

  it("applies the Failed delivery filter server-side in a single page request", async () => {
    const failed = {
      id: "d1",
      issueId: "iss_240",
      destinationId: "dest1",
      provider: "github",
      status: "failed",
      attempts: 3,
      createdAt: new Date().toISOString(),
    } as NonNullable<Issue["deliveries"]>[number];
    const issues = Array.from({ length: 250 }, (_, i) => makeIssue(i, i === 240 ? { deliveries: [failed] } : {}));
    const { host, listPageSpy } = await mountReports(issues, makeProject(), "/projects/p1?filter=failed_delivery");
    await settle();

    expect(listPageSpy).toHaveBeenCalledTimes(1);
    expect(listPageSpy).toHaveBeenCalledWith("p1", expect.objectContaining({ filter: "failed_delivery" }));
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual([
      "iss_240",
    ]);
  });

  it("keeps the list on screen while a narrower search is on its way", async () => {
    vi.useFakeTimers();
    const issues = Array.from({ length: 20 }, (_, i) => makeIssue(i));
    const { host, listPageSpy } = await mountReports(issues);
    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search reports"]')!;
    let answer: (page: IssuePage) => void = () => {};
    listPageSpy.mockImplementationOnce(() => new Promise<IssuePage>((resolve) => (answer = resolve)));

    act(() => {
      setInputValue(search, "orders/1");
    });
    act(() => {
      vi.advanceTimersByTime(SEARCH_DEBOUNCE_MS);
    });
    expect(listPageSpy).toHaveBeenLastCalledWith("p1", expect.objectContaining({ q: "orders/1" }));
    // searched here among the ones already listed, no spinner in between
    expect(host.textContent).not.toContain("Loading");
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual(
      [1, ...Array.from({ length: 10 }, (_, i) => 10 + i)].map((i) => `iss_${i}`),
    );

    await act(async () => {
      answer({ issues: [issues[1]!], next: null, total: 1 });
      await Promise.resolve();
    });
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual(["iss_1"]);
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

    const { host, listPageSpy } = await mountReports(issues);

    const mountRequests = listPageSpy.mock.calls.length;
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

  it("renders merged duplicate count chip alongside similar count chip on parent rows", async () => {
    const issues = [
      makeIssue(0, { status: "open", mergedCount: 3, similarCount: 2 }),
      makeIssue(1, { status: "open", mergedCount: 0, similarCount: 0 }),
    ];

    const { host } = await mountReports(issues, makeProject(), "/projects/p1?tab=open");
    const rows = host.querySelectorAll("li[data-issue]");
    expect(rows.length).toBe(2);
    expect(rows[0]?.textContent).toContain("3 merged");
    expect(rows[0]?.textContent).toContain("2 similar");
    expect(rows[1]?.textContent).not.toContain("merged");
    expect(rows[1]?.textContent).not.toContain("similar");
  });

  it("guards hover-only checkbox hiding with @media (hover: hover) and (pointer: fine) and reserves mobile bulk bar padding", async () => {
    const { host } = await mountReports([makeIssue(0)]);
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox).not.toBeNull();
    const classes = checkbox?.className.split(/\s+/) ?? [];
    expect(classes).toContain("[@media(hover:hover)_and_(pointer:fine)]:opacity-0");
    expect(classes).not.toContain("opacity-0");

    const listWrapper = host.querySelector("ul")?.parentElement;
    // the bar sits above the home indicator on phones, so the room under the list does too
    expect(listWrapper?.className).toContain("pb-[calc(9rem+env(safe-area-inset-bottom))]");
    expect(listWrapper?.className).toContain("sm:pb-24");
  });

  it("keeps healthy projects visible with an inline retry banner when 1 of 3 projects fails and retries only the failed project", async () => {
    const p1 = makeProject("p1", "Web App");
    const p2 = makeProject("p2", "Mobile API");
    const p3 = makeProject("p3", "Marketing Site");
    const webIssue = makeIssue(1, { id: "iss_web", projectId: "p1", text: "Checkout button unresponsive" });
    const mobileIssue = makeIssue(2, { id: "iss_mob", projectId: "p2", text: "Broken avatar upload" });
    const marketingIssue = makeIssue(3, { id: "iss_mkt", projectId: "p3", text: "Hero banner clipped" });

    let marketingFailedOnce = false;
    const listIssuesPage = vi.spyOn(api, "listIssuesPage").mockImplementation(async (projectId: string) => {
      if (projectId === "p1") return { issues: [webIssue], next: null, total: 1 };
      if (projectId === "p2") return { issues: [mobileIssue], next: null, total: 1 };
      if (projectId === "p3" && !marketingFailedOnce) {
        marketingFailedOnce = true;
        throw new Error("503 Service Unavailable");
      }
      return { issues: [marketingIssue], next: null, total: 1 };
    });

    const outletCtx: ProjectOutletContext = {
      project: null,
      projects: [p1, p2, p3],
      setProject: vi.fn(),
      removeProject: vi.fn(),
      setTeamName: vi.fn(),
    };
    function AllProjectsOutlet() {
      return <Outlet context={outletCtx} />;
    }

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(
        <ModulesContext value={TEST_MODULES}>
          <TooltipProvider>
            <MemoryRouter initialEntries={["/projects/all"]}>
              <Routes>
                <Route element={<AllProjectsOutlet />}>
                  <Route path="/projects/:projectId" element={<Reports />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ModulesContext>,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Healthy projects render immediately alongside the inline error banner.
    expect(host.textContent).toContain("Checkout button unresponsive");
    expect(host.textContent).toContain("Broken avatar upload");
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(
      "Couldn't load reports for Marketing Site. Showing reports from 2 of 3 projects.",
    );

    listIssuesPage.mockClear();
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Retry failed");
    expect(retry).toBeDefined();

    await act(async () => {
      retry?.click();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Only the failed project (p3) was re-fetched, and its reports merge into the inbox.
    expect(listIssuesPage).toHaveBeenCalledTimes(1);
    expect(listIssuesPage).toHaveBeenCalledWith("p3", expect.anything());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Hero banner clipped");
    expect(host.textContent).toContain("Checkout button unresponsive");
  });

  it("leaves out a project that failed to load, and says nothing is wrong only when nothing failed", async () => {
    const p1 = makeProject("p1", "Web App");
    const p2 = makeProject("p2", "Marketing Site");
    vi.spyOn(api, "listIssuesPage").mockImplementation(async (projectId) => {
      if (projectId === "p1") return { issues: [], next: null, total: 0 };
      throw new Error("503 Service Unavailable");
    });
    // Unmocked, this is a real request, and the export button waits for it to fail.
    vi.spyOn(api, "issueCounts").mockRejectedValue(new Error("503 Service Unavailable"));

    const outletCtx: ProjectOutletContext = {
      project: null,
      projects: [p1, p2],
      setProject: vi.fn(),
      removeProject: vi.fn(),
      setTeamName: vi.fn(),
    };
    function AllProjectsOutlet() {
      return <Outlet context={outletCtx} />;
    }

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(
        <ModulesContext value={TEST_MODULES}>
          <TooltipProvider>
            <MemoryRouter initialEntries={["/projects/all"]}>
              <Routes>
                <Route element={<AllProjectsOutlet />}>
                  <Route path="/projects/:projectId" element={<Reports />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ModulesContext>,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't load reports for Marketing Site. Showing reports from 1 of 2 projects.",
    );
    expect(host.textContent).not.toContain("Inbox zero");
    expect(host.textContent).not.toContain("No reports yet");

    // What the failed project holds isn't known, so it can still be exported, uncounted.
    const exportBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Export listed"));
    expect(exportBtn?.textContent).toBe("Export listed");
    expect(exportBtn?.getAttribute("aria-disabled")).toBe("false");
    expect(exportBtn?.hasAttribute("title")).toBe(false);
  });

  it("shows a full-view LoadError with Try again when every project fails", async () => {
    const p1 = makeProject("p1", "Web App");
    const listIssuesPage = vi
      .spyOn(api, "listIssuesPage")
      .mockRejectedValueOnce(new Error("Backend unreachable"))
      .mockResolvedValueOnce({
        issues: [makeIssue(1, { id: "iss_1", projectId: "p1", text: "Recovered report" })],
        next: null,
        total: 1,
      });

    const outletCtx: ProjectOutletContext = {
      project: p1,
      projects: [p1],
      setProject: vi.fn(),
      removeProject: vi.fn(),
      setTeamName: vi.fn(),
    };
    function SingleProjectOutlet() {
      return <Outlet context={outletCtx} />;
    }

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(
        <ModulesContext value={TEST_MODULES}>
          <TooltipProvider>
            <MemoryRouter initialEntries={["/projects/p1"]}>
              <Routes>
                <Route element={<SingleProjectOutlet />}>
                  <Route path="/projects/:projectId" element={<Reports />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ModulesContext>,
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Backend unreachable");
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Try again");
    await act(async () => {
      retry?.click();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(listIssuesPage).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Recovered report");
  });

  it("hydrates filters from a shared URL and preserves search params in queue.back on report open", async () => {
    const issues = [
      makeIssue(0, {
        id: "iss_high",
        status: "open",
        priority: "high",
        text: "Checkout spinner hangs",
        metadata: { ...makeIssue(0).metadata, consoleErrors: ["500"] },
      }),
      makeIssue(1, {
        id: "iss_urgent",
        status: "open",
        priority: "urgent",
        text: "Checkout payment fails",
        metadata: { ...makeIssue(1).metadata, consoleErrors: ["500"] },
      }),
      makeIssue(2, {
        id: "iss_low",
        status: "open",
        priority: "low",
        text: "Checkout copy typo",
        metadata: { ...makeIssue(2).metadata, consoleErrors: ["warn"] },
      }),
      makeIssue(3, {
        id: "iss_no_err",
        status: "open",
        priority: "urgent",
        text: "Checkout alignment",
        metadata: { ...makeIssue(3).metadata, consoleErrors: [] },
      }),
    ];

    const url = "/projects/p1?tab=open&priority=urgent,high&filter=errors&sort=priority&q=checkout";
    const { host, getLocation } = await mountReports(issues, makeProject(), url);

    // Urgent comes before High in priority sort; low and no-error rows are filtered out
    const renderedIds = [...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"));
    expect(renderedIds).toEqual(["iss_urgent", "iss_high"]);
    expect(host.textContent).toContain("Priority: Urgent, High");

    // Clicking a report passes pathname+search in queue.back
    const firstLink = host.querySelector<HTMLAnchorElement>("li[data-issue='iss_urgent'] a[data-row]")!;
    act(() => {
      firstLink.click();
    });
    expect(getLocation().pathname).toBe("/projects/p1/issues/iss_urgent");
    expect((getLocation().state as { queue?: { back: string } })?.queue?.back).toBe(url);
  });

  it("syncs Priority dropdown and controls to URL params and updates filter counts", async () => {
    const issues = [
      makeIssue(0, {
        id: "u1",
        status: "new",
        priority: "urgent",
        metadata: { ...makeIssue(0).metadata, consoleErrors: ["err"] },
      }),
      makeIssue(1, {
        id: "h1",
        status: "new",
        priority: "high",
        metadata: { ...makeIssue(1).metadata, consoleErrors: [] },
      }),
      makeIssue(2, {
        id: "l1",
        status: "new",
        priority: "low",
        metadata: { ...makeIssue(2).metadata, consoleErrors: ["err"] },
      }),
    ];

    const { host, getLocation } = await mountReports(issues);
    expect(getLocation().search).toBe("");

    // Open Priority dropdown and pick Urgent
    const priorityTrigger = [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Priority");
    expect(priorityTrigger).toBeDefined();
    act(() => {
      priorityTrigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const urgentItem = [...document.querySelectorAll('[role="menuitemcheckbox"]')].find((el) =>
      el.textContent.includes("Urgent"),
    );
    expect(urgentItem).toBeDefined();
    act(() => {
      urgentItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(getLocation().search).toBe("?priority=urgent");
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual(["u1"]);
    const withErrorsBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("With errors"));
    expect(withErrorsBtn?.textContent).toContain("1");
  });

  it("supports Shift+Click range selection, Select all / Deselect all, and Escape to clear ticks", async () => {
    const issues = Array.from({ length: 5 }, (_, i) => makeIssue(i, { id: `iss_${i}`, status: "new" }));
    const { host } = await mountReports(issues);

    const checkboxes = () => [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];

    // Click row 0, then Shift+Click row 3 -> rows 0..3 selected (4 selected)
    act(() => {
      checkboxes()[0]!.click();
    });
    act(() => {
      checkboxes()[3]!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    });
    expect(checkboxes().map((c) => c.checked)).toEqual([true, true, true, true, false]);
    expect(host.querySelector('[role="toolbar"]')?.textContent).toContain("4 selected");

    // Click Select all -> all 5 selected and button flips to Deselect all
    const selectAllBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Select all");
    expect(selectAllBtn).toBeDefined();
    act(() => {
      selectAllBtn?.click();
    });
    expect(checkboxes().map((c) => c.checked)).toEqual([true, true, true, true, true]);
    expect([...host.querySelectorAll("button")].some((b) => b.textContent === "Deselect all")).toBe(true);

    // Shift+Click row 2 after clicking row 4 to uncheck -> clears range 2..4
    act(() => {
      checkboxes()[4]!.click();
    });
    act(() => {
      checkboxes()[2]!.dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
    });
    expect(checkboxes().map((c) => c.checked)).toEqual([true, true, false, false, false]);

    // Escape while search input is focused does NOT clear ticks
    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search reports"]')!;
    act(() => {
      search.focus();
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(checkboxes().filter((c) => c.checked).length).toBe(2);

    // Escape on page clears ticks
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(checkboxes().filter((c) => c.checked).length).toBe(0);
  });

  it("shows a Sonner Undo toast after bulk triage and restores heterogeneous prior fields", async () => {
    const issues = [
      makeIssue(0, { id: "a", status: "new", priority: "urgent" }),
      makeIssue(1, { id: "b", status: "closed", priority: "low", closeReason: "spam" }),
    ];

    const triageSpy = vi
      .spyOn(api, "triageIssues")
      .mockResolvedValueOnce([
        { ...issues[0]!, status: "open" },
        { ...issues[1]!, status: "open", closeReason: undefined },
      ])
      .mockResolvedValueOnce([issues[0]!])
      .mockResolvedValueOnce([issues[1]!]);
    const forgetSpy = vi.spyOn(issueCache, "forgetIssue");
    const { host } = await mountReports(issues, makeProject(), "/projects/p1?tab=all");

    const checkboxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    act(() => {
      checkboxes[0]!.click();
      checkboxes[1]!.click();
    });

    const statusBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Set status"));
    act(() => {
      statusBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const openItem = [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent.includes("Open"),
    );
    await act(async () => {
      openItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });

    expect(triageSpy).toHaveBeenCalledTimes(1);
    expect(triageSpy).toHaveBeenNthCalledWith(1, ["a", "b"], { status: "open" });

    const activeToasts = toast.getToasts();
    const lastToast = activeToasts[activeToasts.length - 1] as
      | { title?: string; action?: { label: string; onClick: () => void } }
      | undefined;
    expect(lastToast?.title).toBe("Marked 2 reports as Open");
    const capturedAction = lastToast?.action;
    expect(capturedAction?.label).toBe("Undo");

    forgetSpy.mockClear();
    await act(async () => {
      capturedAction?.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(triageSpy).toHaveBeenCalledTimes(3);
    expect(triageSpy.mock.calls[1]).toEqual([["a"], { status: "new", closeReason: undefined }]);
    expect(triageSpy.mock.calls[2]).toEqual([["b"], { status: "closed", closeReason: "spam" }]);
    expect(forgetSpy).toHaveBeenCalledWith("a");
    expect(forgetSpy).toHaveBeenCalledWith("b");
  });
  it("undoes a bulk Assign by putting back each report's own assignee", async () => {
    vi.spyOn(api, "listMembers").mockResolvedValue([
      {
        userId: "u1",
        email: "ada@example.com",
        name: "Ada",
        image: null,
        role: "owner",
        joinedAt: "2026-07-01T00:00:00.000Z",
      },
      {
        userId: "u2",
        email: "alex@example.com",
        name: "Alex",
        image: null,
        role: "member",
        joinedAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
    vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
    const issues = [makeIssue(0, { id: "a", assigneeId: "u1" }), makeIssue(1, { id: "b" })];
    const triageSpy = vi
      .spyOn(api, "triageIssues")
      .mockResolvedValueOnce([
        { ...issues[0]!, assigneeId: "u2" },
        { ...issues[1]!, assigneeId: "u2" },
      ])
      .mockResolvedValueOnce([issues[0]!])
      .mockResolvedValueOnce([issues[1]!]);
    const { host } = await mountReports(issues, makeProject(), "/projects/p1?tab=all");
    await act(async () => {
      await Promise.resolve();
    });

    const checkboxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    act(() => {
      checkboxes[0]!.click();
      checkboxes[1]!.click();
    });
    const assignBtn = [...host.querySelectorAll('[role="toolbar"] button')].find((b) =>
      b.textContent.includes("Assign"),
    );
    expect(assignBtn).toBeDefined();
    act(() => {
      assignBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const alex = [...document.querySelectorAll('[role="menuitem"]')].find((item) => item.textContent.includes("Alex"));
    await act(async () => {
      alex?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });
    expect(triageSpy).toHaveBeenNthCalledWith(1, ["a", "b"], { assigneeId: "u2" });

    const toasts = toast.getToasts();
    const last = toasts[toasts.length - 1] as
      | { title?: string; action?: { label: string; onClick: () => void } }
      | undefined;
    expect(last?.title).toBe("Assigned 2 reports");
    await act(async () => {
      last?.action?.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(triageSpy).toHaveBeenNthCalledWith(2, ["a"], { assigneeId: "u1" });
    expect(triageSpy).toHaveBeenNthCalledWith(3, ["b"], { assigneeId: null });
  });

  it("keeps search typing local and writes ?q= once typing rests", async () => {
    const issues = [
      makeIssue(0, { id: "c", text: "Checkout fails" }),
      makeIssue(1, { id: "t", text: "Typo on the pricing page" }),
    ];
    const { host, getLocation } = await mountReports(issues);
    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search reports"]')!;

    act(() => {
      setInputValue(search, "check");
    });
    // the list follows at once; the URL waits, so a held key doesn't replaceState per keystroke
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual(["c"]);
    expect(search.value).toBe("check");
    expect(getLocation().search).toBe("");

    await act(async () => {
      await new Promise((r) => setTimeout(r, 400));
    });
    expect(getLocation().search).toBe("?q=check");
    expect(search.value).toBe("check");

    // Enter writes at once
    act(() => {
      setInputValue(search, "typo");
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(getLocation().search).toBe("?q=typo");
  });

  it("takes a ?q= changed from elsewhere, and from Back, into the search box", async () => {
    const issues = [
      makeIssue(0, { id: "c", text: "Checkout fails" }),
      makeIssue(1, { id: "t", text: "Typo on the pricing page" }),
    ];
    const { host, navigate } = await mountReports(issues, makeProject(), "/projects/p1?q=checkout");
    const search = () => host.querySelector<HTMLInputElement>('input[aria-label="Search reports"]')!;
    const rows = () => [...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"));
    expect(search().value).toBe("checkout");
    expect(rows()).toEqual(["c"]);

    await navigate("/projects/p1?q=typo");
    expect(search().value).toBe("typo");
    expect(rows()).toEqual(["t"]);

    await navigate(-1);
    expect(search().value).toBe("checkout");
    expect(rows()).toEqual(["c"]);

    await navigate("/projects/p1");
    expect(search().value).toBe("");
    expect(rows()).toEqual(["c", "t"]);
  });

  it("keeps the tab a report was opened from when a filter changes and there is no ?tab=", async () => {
    const issues = [makeIssue(0, { id: "a", status: "open", text: "Checkout fails" })];
    const { host, getLocation } = await mountReports(issues, makeProject(), {
      pathname: "/projects/p1",
      state: { tab: "inbox" },
    });
    const tab = (label: string) =>
      [...host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")].find((b) =>
        b.textContent.startsWith(label),
      );
    expect(tab("Inbox")?.getAttribute("aria-pressed")).toBe("true");

    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search reports"]')!;
    act(() => {
      setInputValue(search, "checkout");
      search.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(getLocation().search).toBe("?q=checkout");
    expect(tab("Inbox")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("ignores ?sort=priority without triage, which has no control to undo it", async () => {
    const issues = [makeIssue(0, { id: "newer", priority: "low" }), makeIssue(1, { id: "older", priority: "urgent" })];
    const noTriage = new Set(ALL_MODULES.filter((m) => m !== "triage"));
    const { host } = await mountReports(issues, makeProject(), "/projects/p1?sort=priority", noTriage);
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual([
      "newer",
      "older",
    ]);
  });

  it("shows the batches that landed when a later batch of a bulk change fails", async () => {
    const issues = Array.from({ length: 150 }, (_, i) => makeIssue(i, { id: `iss_${i}`, status: "new" }));
    const triageSpy = vi
      .spyOn(api, "triageIssues")
      .mockImplementationOnce(async (ids, patch) =>
        issues.filter((i) => ids.includes(i.id)).map((i) => ({ ...i, status: patch.status ?? i.status })),
      )
      .mockRejectedValueOnce(new Error("Server unavailable"));
    const { host } = await mountReports(issues);

    // Load page 2 so all 150 reports are loaded before selecting all across 2 batches (100 + 50)
    const loadMoreBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Load more"))!;
    await act(async () => {
      loadMoreBtn.click();
      await Promise.resolve();
    });

    act(() => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === "Select all")?.click();
    });
    const statusBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Set status"));
    act(() => {
      statusBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const resolvedItem = [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent.includes("Resolved"),
    );
    await act(async () => {
      resolvedItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(triageSpy).toHaveBeenCalledTimes(2);
    expect(triageSpy.mock.calls[0]![0]).toHaveLength(100);
    expect(triageSpy.mock.calls[1]![0]).toHaveLength(50);
    const inbox = [...host.querySelectorAll("button")].find((b) => b.textContent.startsWith("Inbox"));
    expect(inbox?.textContent).toContain("50");
    expect(host.querySelectorAll("li[data-issue]").length).toBe(50);
    expect(host.textContent).toContain("Server unavailable");
  });

  it("restores the prior status and priority on a list read again after the change", async () => {
    const issues = [
      makeIssue(0, { id: "a", status: "new", priority: "urgent" }),
      makeIssue(1, { id: "b", status: "new", priority: "none" }),
    ];
    const applied = issues.map((i) => ({ ...i, status: "resolved" as const }));
    vi.spyOn(api, "triageIssues")
      .mockResolvedValueOnce(applied)
      .mockImplementationOnce(async (ids) => issues.filter((i) => ids.includes(i.id)));
    const first = await mountReports(issues);

    act(() => {
      [...first.host.querySelectorAll("button")].find((b) => b.textContent === "Select all")?.click();
    });
    const statusBtn = [...first.host.querySelectorAll("button")].find((b) => b.textContent.includes("Set status"));
    act(() => {
      statusBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const resolvedItem = [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent.includes("Resolved"),
    );
    await act(async () => {
      resolvedItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });
    const toasts = toast.getToasts();
    const undo = (toasts[toasts.length - 1] as { action?: { onClick: () => void } } | undefined)?.action;

    // away and back: the list is a new one, read after the change
    act(() => {
      roots.shift()?.unmount();
    });
    first.host.remove();
    // the Inbox picked: with nothing new, the list would open on Open
    const second = await mountReports(applied, makeProject(), "/projects/p1?tab=inbox");
    const count = (label: string) =>
      [...second.host.querySelectorAll("button")].find((b) => b.textContent.startsWith(label))?.textContent;
    expect(count("Inbox")).toContain("0");

    await act(async () => {
      undo?.onClick();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(count("Inbox")).toContain("2");
    expect([...second.host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual([
      "a",
      "b",
    ]);
  });

  it("keeps the active filter pill visible when a filtered page returns zero rows so users can clear it", async () => {
    const issues = [makeIssue(1, { id: "a" }), makeIssue(2, { id: "b" })];
    const { host } = await mountReports(issues, makeProject(), "/projects/p1?filter=video");
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual([]);
    expect([...host.querySelectorAll("button")].some((b) => b.textContent.includes("Recordings"))).toBe(true);
    expect([...host.querySelectorAll("button")].some((b) => b.textContent.includes("Clear filters"))).toBe(true);
  });

  it("drops unticked projects in the all view before the filter and search", async () => {
    const issues = [
      makeIssue(1, { id: "a1", projectId: "p1", text: "save button dead" }),
      makeIssue(2, { id: "b1", projectId: "p2", text: "save fails" }),
      makeIssue(3, { id: "b2", projectId: "p2", text: "other" }),
    ];
    const rendered = (host: HTMLElement) =>
      [...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"));

    const hidden = await mountReports(issues, null, "/projects/all?hide=p2");
    expect(rendered(hidden.host)).toEqual(["a1"]);
    act(() => {
      roots.shift()?.unmount();
    });
    hidden.host.remove();

    const searched = await mountReports(issues, null, "/projects/all?hide=p1&q=save");
    expect(rendered(searched.host)).toEqual(["b1"]);
  });

  it("exposes screen-reader status and priority text inside report rows and a named filter group", async () => {
    const issues = [makeIssue(1, { id: "a1", status: "new", priority: "urgent", text: "Payment error" })];
    const { host } = await mountReports(issues, makeProject(), "/projects/p1");

    const rowLink = host.querySelector<HTMLAnchorElement>("a[data-row]");
    expect(rowLink).not.toBeNull();
    expect(rowLink?.querySelectorAll("button").length).toBe(0);
    const srTexts = [...(rowLink?.querySelectorAll(".sr-only") ?? [])].map((el) => el.textContent);
    expect(srTexts).toContain("Status: New");
    expect(srTexts).toContain("Urgent priority");

    const filterGroup = host.querySelector('[role="group"][aria-label="Filter reports by status"]');
    expect(filterGroup).not.toBeNull();
    const pressed = [...(filterGroup?.querySelectorAll<HTMLButtonElement>("button[aria-pressed]") ?? [])];
    expect(pressed.some((b) => b.getAttribute("aria-pressed") === "true")).toBe(true);

    const reportFilters = host.querySelector('[role="group"][aria-label="Filter reports"]');
    expect(reportFilters).not.toBeNull();
    const reportFilterButtons = [...(reportFilters?.querySelectorAll<HTMLButtonElement>("button[aria-pressed]") ?? [])];
    expect(reportFilterButtons.length).toBeGreaterThan(0);
    expect(reportFilterButtons[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(reportFilterButtons.slice(1).every((b) => b.getAttribute("aria-pressed") === "false")).toBe(true);
  });

  it("drops a filter the list has nothing for when All is clicked", async () => {
    const issues = [
      makeIssue(1, { status: "open", session: undefined }),
      makeIssue(2, { status: "new", session: { key: "s2" } }),
    ];
    const { host, getLocation } = await mountReports(issues, makeProject(), "/projects/p1?tab=open&filter=replay");
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Filter reports"] button')];
    const all = buttons.find((b) => b.textContent.startsWith("All"))!;
    const replay = buttons.find((b) => b.textContent.startsWith("Replay"))!;
    expect(all.getAttribute("aria-pressed")).toBe("false");
    expect(replay.getAttribute("aria-pressed")).toBe("true");
    await act(async () => all.click());
    await settle();
    expect(getLocation().search).toBe("?tab=open");
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual(["iss_1"]);
  });

  it("only blames the plan's history for an empty list when the project is older than it", async () => {
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({ allowedOrigins: [], lastOk: null, lastBlocked: null });
    const empty = { ...makeProject(), issueCount: 0, historyMonths: 12 };
    const fresh = await mountReports([], { ...empty, createdAt: new Date().toISOString() });
    expect(fresh.host.textContent).toContain("Waiting for the first report");
    const old = await mountReports([], { ...empty, createdAt: "2020-01-01T00:00:00.000Z" });
    expect(old.host.textContent).toContain("No reports in the last 12 months");
  });

  it("keeps the status filters on an empty tab after the first sample report", async () => {
    const issues: Issue[] = [];
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({ allowedOrigins: [], lastOk: null, lastBlocked: null });
    vi.spyOn(api, "createSampleReport").mockImplementation(async () => {
      const sample = makeIssue(1);
      issues.push(sample);
      return sample;
    });
    const { host } = await mountReports(issues, { ...makeProject(), issueCount: 0 });
    const click = async (label: string) => {
      const button = [...host.querySelectorAll("button")].find((b) => b.textContent === label);
      expect(button, label).toBeDefined();
      await act(async () => button?.click());
      await settle(2);
    };
    await click("Send sample report");
    await click("Done 0");
    expect(host.textContent).not.toContain("Waiting for the first report");
    await click("All 1");
    expect(host.querySelector('[data-issue="iss_1"]')).not.toBeNull();
  });

  it("ignores stale or unknown project IDs in ?hide= so project counts stay accurate", async () => {
    const issues = [
      makeIssue(1, { id: "a1", projectId: "p1", text: "alpha bug" }),
      makeIssue(2, { id: "b1", projectId: "p2", text: "beta bug" }),
    ];
    const { host } = await mountReports(issues, null, "/projects/all?hide=stale_1,stale_2,p2");
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual(["a1"]);
    const projectsTrigger = [...host.querySelectorAll("button")].find((b) => b.textContent.startsWith("Projects"));
    expect(projectsTrigger?.textContent).toContain("1/2");
    expect(projectsTrigger?.parentElement?.lastElementChild).toBe(projectsTrigger);
  });

  it("shows an inline Clear search button when query is present and clears search + ?q= on click", async () => {
    const issues = [
      makeIssue(0, { id: "c", text: "Checkout fails" }),
      makeIssue(1, { id: "t", text: "Typo on pricing" }),
    ];
    const { host, getLocation } = await mountReports(issues, makeProject(), "/projects/p1?q=checkout");
    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search reports"]')!;
    const clearBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]');
    expect(search.value).toBe("checkout");
    expect(clearBtn).not.toBeNull();
    expect(clearBtn?.classList.contains("min-w-[24px]")).toBe(true);
    expect(clearBtn?.classList.contains("min-h-[24px]")).toBe(true);
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual(["c"]);

    await act(async () => {
      clearBtn?.click();
      await Promise.resolve();
    });

    expect(search.value).toBe("");
    expect(getLocation().search).toBe("");
    expect(host.querySelector('button[aria-label="Clear search"]')).toBeNull();
    expect(document.activeElement).toBe(search);
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual(["c", "t"]);
  });

  it("shows a compact Reset button when filters are active and resets filters while keeping the tab", async () => {
    const issues = [
      makeIssue(0, {
        id: "a1",
        projectId: "p1",
        status: "open",
        priority: "urgent",
        text: "Checkout fails",
        metadata: { ...makeIssue(0).metadata, consoleErrors: ["500"] },
      }),
      makeIssue(1, {
        id: "b1",
        projectId: "p2",
        status: "open",
        priority: "low",
        text: "Pricing typo",
        metadata: { ...makeIssue(1).metadata, consoleErrors: [] },
      }),
    ];
    const url = "/projects/all?tab=open&filter=errors&sort=priority&q=checkout&hide=p2";
    const { host, getLocation } = await mountReports(issues, null, url);

    const resetBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Reset");
    expect(resetBtn).toBeDefined();

    await act(async () => {
      resetBtn?.click();
      await Promise.resolve();
    });

    expect(getLocation().search).toBe("?tab=open");
    expect([...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Reset")).toBeUndefined();
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual([
      "a1",
      "b1",
    ]);
  });

  it("renders Clear filters in the empty filtered state and restores the unfiltered list in one click", async () => {
    const issues = [
      makeIssue(0, {
        id: "a1",
        status: "new",
        priority: "low",
        text: "Checkout button aligned",
        metadata: { ...makeIssue(0).metadata, consoleErrors: [] },
      }),
      makeIssue(1, {
        id: "a2",
        status: "new",
        priority: "urgent",
        text: "Profile avatar",
        metadata: { ...makeIssue(1).metadata, consoleErrors: ["500"] },
      }),
    ];
    const { host, getLocation } = await mountReports(
      issues,
      makeProject(),
      "/projects/p1?priority=urgent&sort=priority&q=checkout",
    );

    expect(host.querySelectorAll("li[data-issue]").length).toBe(0);
    expect(host.textContent).toContain('No reports match "checkout" with current filters.');
    const clearFiltersBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Clear filters");
    expect(clearFiltersBtn).toBeDefined();

    await act(async () => {
      clearFiltersBtn?.click();
      await Promise.resolve();
    });

    expect(getLocation().search).toBe("");
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual([
      "a1",
      "a2",
    ]);
  });

  it("omits Reset and Clear filters when the list is genuinely empty with no active filters", async () => {
    const issues = [makeIssue(0, { id: "o1", status: "open" })];
    const { host } = await mountReports(issues, makeProject(), "/projects/p1?tab=inbox");

    expect(host.textContent).toContain("Inbox zero.");
    expect([...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Reset")).toBeUndefined();
    expect([...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Clear filters")).toBeUndefined();
  });

  it("syncs collaboration filters to URL params, preserves them in queue.back, and aligns filterCounts", async () => {
    vi.spyOn(api, "listMembers").mockResolvedValue([
      {
        userId: "u1",
        email: "maya@example.com",
        name: "Maya Lin",
        image: null,
        role: "owner",
        joinedAt: "2026-07-01T00:00:00.000Z",
      },
      {
        userId: "u2",
        email: "alex@example.com",
        name: "Alex",
        image: null,
        role: "member",
        joinedAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
    vi.spyOn(api, "listProjectTags").mockResolvedValue([
      {
        id: "tag_checkout",
        projectId: "p1",
        name: "Checkout",
        slug: "checkout",
        createdAt: "2026-07-01T00:00:00.000Z",
      },
      {
        id: "tag_billing",
        projectId: "p1",
        name: "Billing",
        slug: "billing",
        createdAt: "2026-07-01T00:00:00.000Z",
      },
    ]);

    const checkoutTag = {
      id: "tag_checkout",
      projectId: "p1",
      name: "Checkout",
      slug: "checkout",
      createdAt: "2026-07-01T00:00:00.000Z",
    };

    const issues = [
      makeIssue(0, {
        id: "match_1",
        status: "new",
        assigneeId: "u1",
        tags: [checkoutTag],
        unresolvedThreadCount: 2,
        session: { key: "s_0" },
        metadata: { ...makeIssue(0).metadata, consoleErrors: ["TypeError: boom"] },
      }),
      makeIssue(1, {
        id: "other_assignee",
        status: "new",
        assigneeId: "u2",
        tags: [checkoutTag],
        unresolvedThreadCount: 1,
        session: { key: "s_1" },
        metadata: { ...makeIssue(1).metadata, consoleErrors: ["TypeError: boom"] },
      }),
      makeIssue(2, {
        id: "resolved_only",
        status: "new",
        assigneeId: "u1",
        tags: [checkoutTag],
        unresolvedThreadCount: 0,
        session: undefined,
        metadata: { ...makeIssue(2).metadata, consoleErrors: [] },
      }),
    ];

    const url = "/projects/p1?assignee=u1&tag=tag_checkout&unresolved=1";
    const { host, getLocation } = await mountReports(issues, makeProject(), url, COLLAB_MODULES);

    // Only match_1 satisfies assignee=u1, tag=tag_checkout, unresolved=1
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual([
      "match_1",
    ]);

    // Quick-filter counts reflect the collaboration-filtered subset (1, not 3)
    const buttonText = (prefix: string) =>
      [...host.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(prefix))?.textContent.trim();
    expect(buttonText("All")).toBe("All 1");
    expect(buttonText("Replays")).toBe("Replays 1");
    expect(buttonText("With errors")).toBe("With errors 1");

    // Opening a report preserves collaboration filters in queue.back
    const rowLink = host.querySelector<HTMLAnchorElement>("li[data-issue='match_1'] a[data-row]")!;
    act(() => {
      rowLink.click();
    });
    expect(getLocation().pathname).toBe("/projects/p1/issues/match_1");
    expect((getLocation().state as { queue?: { back: string } })?.queue?.back).toBe(url);
  });

  it("shows filter-aware empty-state copy and zeroed quick-filter counts, and clears collaboration URL params on Clear filters", async () => {
    vi.spyOn(api, "listMembers").mockResolvedValue([
      {
        userId: "u1",
        email: "maya@example.com",
        name: "Maya Lin",
        image: null,
        role: "owner",
        joinedAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
    vi.spyOn(api, "listProjectTags").mockResolvedValue([
      {
        id: "tag_checkout",
        projectId: "p1",
        name: "Checkout",
        slug: "checkout",
        createdAt: "2026-07-01T00:00:00.000Z",
      },
    ]);

    const issues = [
      makeIssue(0, {
        id: "r1",
        status: "new",
        assigneeId: undefined,
        tags: [],
        unresolvedThreadCount: 0,
        session: { key: "s_0" },
        metadata: { ...makeIssue(0).metadata, consoleErrors: ["500"] },
      }),
      makeIssue(1, {
        id: "r2",
        status: "new",
        assigneeId: "u1",
        tags: [],
        unresolvedThreadCount: 0,
        session: undefined,
        metadata: { ...makeIssue(1).metadata, consoleErrors: [] },
      }),
    ];

    const { host, getLocation } = await mountReports(
      issues,
      makeProject(),
      "/projects/p1?assignee=u1&tag=tag_checkout&unresolved=1",
      COLLAB_MODULES,
    );

    expect(host.querySelectorAll("li[data-issue]").length).toBe(0);
    expect(host.textContent).toContain("No reports matching current filters in Inbox in this project.");

    const buttonText = (prefix: string) =>
      [...host.querySelectorAll("button")].find((b) => b.textContent.trim().startsWith(prefix))?.textContent.trim();
    expect(buttonText("All")).toBe("All 0");
    expect(buttonText("Replays")).toBe("Replays 0");
    expect(buttonText("With errors")).toBe("With errors 0");

    const clearFiltersBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === "Clear filters");
    expect(clearFiltersBtn).toBeDefined();

    await act(async () => {
      clearFiltersBtn?.click();
      await Promise.resolve();
    });

    expect(getLocation().search).toBe("");
    expect([...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual([
      "r1",
      "r2",
    ]);
    expect(buttonText("All")).toBe("All 2");
  });

  it("falls back to all for stale member or tag IDs after collabData loads and keeps unresolved active in all-projects view", async () => {
    vi.spyOn(api, "listMembers").mockResolvedValue([
      {
        userId: "u1",
        email: "maya@example.com",
        name: "Maya Lin",
        image: null,
        role: "owner",
        joinedAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
    vi.spyOn(api, "listProjectTags").mockResolvedValue([
      {
        id: "tag_checkout",
        projectId: "p1",
        name: "Checkout",
        slug: "checkout",
        createdAt: "2026-07-01T00:00:00.000Z",
      },
    ]);

    const issues = [
      makeIssue(0, { id: "i1", projectId: "p1", status: "new", assigneeId: "u1", unresolvedThreadCount: 1 }),
      makeIssue(1, { id: "i2", projectId: "p2", status: "new", assigneeId: undefined, unresolvedThreadCount: 0 }),
    ];

    // Stale assignee and tag IDs fall back to "all" once collabData resolves
    const stale = await mountReports(
      [issues[0]!],
      makeProject("p1"),
      "/projects/p1?assignee=deleted_user&tag=deleted_tag",
      COLLAB_MODULES,
    );
    expect([...stale.host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual([
      "i1",
    ]);
    act(() => {
      roots.shift()?.unmount();
    });
    stale.host.remove();

    // All-projects view keeps ?unresolved=1 active and toggles it via URL params
    const allView = await mountReports(
      issues,
      null,
      "/projects/all?assignee=u1&tag=tag_checkout&unresolved=1",
      COLLAB_MODULES,
    );
    expect([...allView.host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual([
      "i1",
    ]);
    const unresolvedBtn = [...allView.host.querySelectorAll("button")].find((b) =>
      b.textContent.trim().includes("Unresolved"),
    );
    expect(unresolvedBtn?.getAttribute("aria-pressed")).toBe("true");

    await act(async () => {
      unresolvedBtn?.click();
      await Promise.resolve();
    });

    expect(allView.getLocation().search).not.toContain("unresolved=1");
    expect([...allView.host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"))).toEqual([
      "i1",
      "i2",
    ]);
  });

  it("exports filtered reports from the toolbar and selected reports from BulkBar", async () => {
    const issues = [
      makeIssue(0, { id: "i1", status: "open", priority: "urgent", text: "Checkout broken" }),
      makeIssue(1, { id: "i2", status: "open", priority: "low", text: "Footer typo" }),
    ];
    const blob = new Blob(["\uFEFFid,title\r\ni1,Checkout broken\r\n"], { type: "text/csv" });
    const exportSpy = vi.spyOn(api, "exportIssuesCsv").mockResolvedValue({
      blob,
      filename: "acme-app-issues-2026-07-04.csv",
    });
    const downloadSpy = vi.spyOn(csvDownload, "triggerCsvDownload").mockImplementation(() => {});

    const { host } = await mountReports(
      issues,
      makeProject("p1", "Acme App"),
      "/projects/p1?tab=open&priority=urgent&sort=priority",
    );

    const toolbarExport = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Export filtered (1)"),
    );
    expect(toolbarExport).toBeDefined();

    await act(async () => {
      toolbarExport?.click();
      await Promise.resolve();
    });

    expect(exportSpy).toHaveBeenCalledWith("p1", {
      kind: "bug",
      status: ["open", "in_progress"],
      priority: ["urgent"],
      sort: "priority",
      filter: undefined,
      q: undefined,
      assigneeId: undefined,
      tagId: undefined,
      unresolved: undefined,
    });
    expect(downloadSpy).toHaveBeenCalledWith(blob, "acme-app-issues-2026-07-04.csv");

    // Tick the visible urgent row and export via BulkBar
    exportSpy.mockClear();
    downloadSpy.mockClear();
    const checkbox = host.querySelector<HTMLInputElement>('li[data-issue="i1"] input[type="checkbox"]');
    expect(checkbox).toBeTruthy();
    await act(async () => {
      checkbox?.click();
      await Promise.resolve();
    });

    const bulkBar = host.querySelector('[role="toolbar"][aria-label="Change the selected reports"]');
    const bulkExport = [...(bulkBar?.querySelectorAll("button") ?? [])].find((b) =>
      b.textContent?.includes("Export 1 selected"),
    );
    expect(bulkExport).toBeDefined();

    await act(async () => {
      bulkExport?.click();
      await Promise.resolve();
    });

    expect(exportSpy).toHaveBeenCalledWith("p1", { ids: ["i1"] });
    expect(downloadSpy).toHaveBeenCalledWith(blob, "acme-app-issues-2026-07-04.csv");
  });

  it("gates empty filtered views, isolates loading states between header and BulkBar, and skips empty backend exports", async () => {
    const issues = [
      makeIssue(0, { id: "i1", status: "open", priority: "urgent", text: "Checkout broken" }),
      makeIssue(1, { id: "i2", status: "open", priority: "low", text: "Footer typo" }),
    ];
    const downloadSpy = vi.spyOn(csvDownload, "triggerCsvDownload").mockImplementation(() => {});
    const exportSpy = vi.spyOn(api, "exportIssuesCsv");

    // 1. Empty filtered view disables the header export button and blocks download
    const emptyFiltered = await mountReports(
      issues,
      makeProject("p1", "Acme App"),
      "/projects/p1?tab=open&priority=high",
    );
    const disabledExport = [...emptyFiltered.host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Export filtered"),
    );
    expect(disabledExport).toBeDefined();
    expect(disabledExport?.getAttribute("aria-disabled")).toBe("true");
    expect(disabledExport?.getAttribute("title")).toBe("No matching reports to export");

    await act(async () => {
      disabledExport?.click();
      await Promise.resolve();
    });
    expect(exportSpy).not.toHaveBeenCalled();
    expect(downloadSpy).not.toHaveBeenCalled();

    // 2. Unfiltered view shows Export listed (N) and clicking BulkBar export only switches BulkBar to Exporting…
    let resolveExport!: (value: { blob: Blob; filename: string } | null) => void;
    exportSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveExport = resolve;
        }),
    );

    const listed = await mountReports(issues, makeProject("p1", "Acme App"), "/projects/p1?tab=open");
    const headerExport = [...listed.host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Export listed (2)"),
    );
    expect(headerExport).toBeDefined();
    expect(headerExport?.getAttribute("aria-disabled")).toBe("false");

    const checkbox = listed.host.querySelector<HTMLInputElement>('li[data-issue="i1"] input[type="checkbox"]');
    await act(async () => {
      checkbox?.click();
      await Promise.resolve();
    });

    const bulkBar = listed.host.querySelector('[role="toolbar"][aria-label="Change the selected reports"]');
    const bulkExport = [...(bulkBar?.querySelectorAll("button") ?? [])].find((b) =>
      b.textContent?.includes("Export 1 selected"),
    );
    expect(bulkExport).toBeDefined();

    await act(async () => {
      bulkExport?.click();
      await Promise.resolve();
    });

    // Only BulkBar shows Exporting…; header keeps its label and blocks concurrent clicks
    expect(bulkExport?.textContent).toContain("Exporting…");
    expect(headerExport?.textContent).toContain("Export listed (2)");
    expect(headerExport?.getAttribute("aria-disabled")).toBe("true");

    await act(async () => {
      headerExport?.click();
      await Promise.resolve();
    });
    expect(exportSpy).toHaveBeenCalledTimes(1);

    // Backend returning null (204 No Content) skips file download
    await act(async () => {
      resolveExport(null);
      await Promise.resolve();
    });
    expect(downloadSpy).not.toHaveBeenCalled();
    expect(bulkExport?.textContent).toContain("Export 1 selected");
    expect(headerExport?.getAttribute("aria-disabled")).toBe("false");
  });

  it("doesn't say nothing matches while the list is still being read", async () => {
    const { host, listPageSpy, navigate } = await mountReports(
      [makeIssue(0, { id: "i1", status: "open" })],
      makeProject("p1", "Acme App"),
      "/projects/p1?tab=open",
    );
    listPageSpy.mockReturnValue(new Promise(() => {}));
    await navigate("/projects/p1?tab=done");

    const exportBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Export listed"));
    expect(exportBtn?.textContent).toBe("Export listed");
    expect(exportBtn?.getAttribute("aria-disabled")).toBe("false");
    expect(exportBtn?.hasAttribute("title")).toBe(false);
  });

  it("calls the export filtered only when something is left out, not when it is only sorted", async () => {
    const { host, navigate } = await mountReports(
      [makeIssue(0, { id: "i1", status: "open", priority: "urgent" })],
      makeProject("p1", "Acme App"),
      "/projects/p1?tab=open&sort=priority",
    );
    const label = () =>
      [...host.querySelectorAll("button")].find((b) => b.textContent?.startsWith("Export"))?.textContent;
    expect(label()).toBe("Export listed (1)");
    await navigate("/projects/p1?tab=open&sort=priority&priority=urgent");
    expect(label()).toBe("Export filtered (1)");
  });

  it("merges exports across visible projects in the all-projects view and toasts on failure", async () => {
    const issues = [
      makeIssue(0, { id: "a1", projectId: "p1", status: "open", createdAt: "2026-07-01T10:00:00.000Z" }),
      makeIssue(1, { id: "b1", projectId: "p2", status: "open", createdAt: "2026-07-02T10:00:00.000Z" }),
    ];
    const header =
      "id,title,text,status,priority,kind,assignee,tags,reporter_name,reporter_email,url,platform,user_agent,viewport,console_error_count,screenshot_url,created_at,status_changed_at";
    const exportSpy = vi.spyOn(api, "exportIssuesCsv").mockImplementation(async (pid) => ({
      blob: new Blob(
        [
          `\uFEFF${header}\r\n${pid === "p1" ? "a1,Alpha,Alpha,open,low,bug,,,,a@t.co,https://a.test,web,UA,1280x720,0,,2026-07-01T10:00:00.000Z," : "b1,Beta,Beta,open,urgent,bug,,,,b@t.co,https://b.test,web,UA,1280x720,0,,2026-07-02T10:00:00.000Z,"}\r\n`,
        ],
        { type: "text/csv" },
      ),
      filename: `${pid}.csv`,
    }));
    const downloadSpy = vi.spyOn(csvDownload, "triggerCsvDownload").mockImplementation(() => {});
    const toastErrorSpy = vi.spyOn(toast, "error").mockImplementation(() => "");

    const { host } = await mountReports(issues, null, "/projects/all?tab=open");
    const toolbarExport = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Export listed (2)"),
    );
    expect(toolbarExport).toBeDefined();

    await act(async () => {
      toolbarExport?.click();
      const deadline = Date.now() + 2000;
      while (downloadSpy.mock.calls.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 10));
      }
      await Promise.resolve();
    });

    expect(exportSpy).toHaveBeenCalledTimes(2);
    expect(downloadSpy).toHaveBeenCalledTimes(1);
    const mergedCall = downloadSpy.mock.calls[0];
    expect(mergedCall?.[1]).toMatch(/^all-projects-issues-\d{4}-\d{2}-\d{2}\.csv$/);
    const mergedText = mergedCall ? await csvDownload.readBlobText(mergedCall[0]) : "";
    expect(mergedText.indexOf("b1")).toBeLessThan(mergedText.indexOf("a1"));

    // Failure shows a toast error without navigating away
    exportSpy.mockRejectedValueOnce(new Error("Export service unavailable"));
    await act(async () => {
      toolbarExport?.click();
      await Promise.resolve();
    });
    expect(toastErrorSpy).toHaveBeenCalledWith("Couldn't export", { description: "Export service unavailable" });
  });

  // One test per address: each draws 100 rows, and all seven in one test ran past
  // the five-second limit on a busy machine.
  it.each([
    "/projects/p1?priority=urgent",
    "/projects/p1?filter=replay",
    "/projects/p1?filter=video",
    "/projects/p1?filter=errors",
    "/projects/p1?filter=crash",
    "/projects/p1?filter=failed_delivery",
    "/projects/p1?sort=priority",
  ])("calls listIssuesPage once, without crawling a multi-page dataset, at %s", async (url) => {
    // 250 matching issues (3 pages of 100) so every first page returns next !== null
    const failedDelivery = {
      id: "d1",
      issueId: "iss_0",
      destinationId: "dest1",
      provider: "github",
      status: "failed",
      attempts: 1,
      createdAt: new Date().toISOString(),
    } as NonNullable<Issue["deliveries"]>[number];
    const sampleTag = {
      id: "tag1",
      projectId: "p1",
      name: "Checkout",
      slug: "checkout",
      createdAt: "2026-01-01T00:00:00Z",
    };
    const issues = Array.from({ length: 250 }, (_, i) =>
      makeIssue(i, {
        id: `iss_${i}`,
        projectId: "p1",
        status: "new",
        priority: "urgent",
        session: { key: `p1/s_${i}.json.gz`, url: "https://example.com/session" },
        video: { key: `p1/v_${i}.webm`, url: "https://example.com/video.webm", mime: "video/webm" },
        crash: {
          key: `p1/c_${i}.json`,
          url: "https://example.com/crash.json",
          kind: "anr",
          at: 1000,
          exception: "TypeError",
          reason: "boom",
          appVersion: "1.0.0",
          build: "1",
          stackHead: "main",
          stackLines: 5,
        },
        deliveries: [{ ...failedDelivery, id: `d_${i}`, issueId: `iss_${i}` }],
        assigneeId: "u1",
        tags: [sampleTag],
        unresolvedThreadCount: 1,
        metadata: { ...makeIssue(i).metadata, consoleErrors: ["TypeError: boom"] },
      }),
    );

    const { host, listPageSpy } = await mountReports(issues, makeProject(), url);
    await settle();
    // Must NOT auto-loop loadMore even though next !== null (would be 3 calls if needsEvery existed)
    expect(listPageSpy).toHaveBeenCalledTimes(1);
    expect(host.querySelectorAll("li[data-issue]").length).toBe(100);
    expect([...host.querySelectorAll("button")].some((b) => b.textContent?.includes("Load more"))).toBe(true);
  });

  it("forwards collaboration filters (assigneeId, tagId, unresolved) in a single request without crawling", async () => {
    const sampleTag = {
      id: "tag1",
      projectId: "p1",
      name: "Checkout",
      slug: "checkout",
      createdAt: "2026-01-01T00:00:00Z",
    };
    vi.spyOn(api, "listMembers").mockResolvedValue([
      {
        userId: "u1",
        name: "Alice",
        email: "alice@example.com",
        image: null,
        role: "member",
        joinedAt: "2026-01-01T00:00:00Z",
      },
    ]);
    vi.spyOn(api, "listProjectTags").mockResolvedValue([sampleTag]);
    const issues = Array.from({ length: 250 }, (_, i) =>
      makeIssue(i, {
        id: `iss_${i}`,
        projectId: "p1",
        status: "new",
        assigneeId: "u1",
        tags: [sampleTag],
        unresolvedThreadCount: 1,
      }),
    );

    const collabModules = new Set([...TEST_MODULES, "collaboration" as const, "teams" as const]);
    const { host, listPageSpy } = await mountReports(issues, makeProject(), "/projects/p1", collabModules);
    await settle();
    expect(listPageSpy).toHaveBeenCalledTimes(1);

    // Toggle "Unresolved" filter button -> exactly 1 new request with unresolved: true (no multi-page crawl)
    listPageSpy.mockClear();
    const unresolvedBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Unresolved"));
    expect(unresolvedBtn).toBeDefined();
    await act(async () => {
      unresolvedBtn?.click();
      await Promise.resolve();
    });
    await settle();
    expect(listPageSpy).toHaveBeenCalledTimes(1);
    expect(listPageSpy).toHaveBeenCalledWith("p1", expect.objectContaining({ unresolved: true }));

    // Open Assignee Select and select Alice -> 1 request with assigneeId: "u1"
    listPageSpy.mockClear();
    const assigneeTrigger = host.querySelector<HTMLElement>('[aria-label="Filter by assignee"]');
    expect(assigneeTrigger).toBeDefined();
    act(() => {
      assigneeTrigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const aliceItem = [...document.querySelectorAll('[role="menuitem"], [role="option"]')].find((el) =>
      el.textContent?.includes("Alice"),
    );
    expect(aliceItem).toBeDefined();
    await act(async () => {
      aliceItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });
    await settle();
    expect(listPageSpy).toHaveBeenCalledTimes(1);
    expect(listPageSpy).toHaveBeenCalledWith("p1", expect.objectContaining({ assigneeId: "u1", unresolved: true }));

    // Open Tag Select and select Checkout -> 1 request with tagId: "tag1"
    listPageSpy.mockClear();
    const tagTrigger = host.querySelector<HTMLElement>('[aria-label="Filter by tag"]');
    expect(tagTrigger).toBeDefined();
    act(() => {
      tagTrigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const checkoutItem = [...document.querySelectorAll('[role="menuitem"], [role="option"]')].find((el) =>
      el.textContent?.includes("Checkout"),
    );
    expect(checkoutItem).toBeDefined();
    await act(async () => {
      checkoutItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });
    await settle();
    expect(listPageSpy).toHaveBeenCalledTimes(1);
    expect(listPageSpy).toHaveBeenCalledWith(
      "p1",
      expect.objectContaining({ assigneeId: "u1", tagId: "tag1", unresolved: true }),
    );
    // Slow: 250 rows drawn four times, about 3s alone and over the default 5s
    // on a busy machine. Cut off, it breaks the tests after it.
  }, 30_000);

  it("sends exactly 1 request per visible project in all-projects view with sort=priority on a multi-page dataset", async () => {
    const p1Issues = Array.from({ length: 150 }, (_, i) =>
      makeIssue(i, { id: `p1_${i}`, projectId: "p1", status: "new", priority: "urgent" }),
    );
    const p2Issues = Array.from({ length: 150 }, (_, i) =>
      makeIssue(i, { id: `p2_${i}`, projectId: "p2", status: "new", priority: "high" }),
    );
    const { listPageSpy } = await mountReports([...p1Issues, ...p2Issues], null, "/projects/all?sort=priority");
    await settle();

    // 2 visible projects -> exactly 2 requests total (1 per project), not 4
    expect(listPageSpy).toHaveBeenCalledTimes(2);
    expect(listPageSpy).toHaveBeenCalledWith("p1", expect.objectContaining({ sort: "priority" }));
    expect(listPageSpy).toHaveBeenCalledWith("p2", expect.objectContaining({ sort: "priority" }));
  });

  const rowIds = (host: HTMLElement) =>
    [...host.querySelectorAll("li[data-issue]")].map((el) => el.getAttribute("data-issue"));
  const pill = (host: HTMLElement, label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Filter reports"] button')].find((b) =>
      b.textContent.startsWith(label),
    );
  /** Picks a menu's item by keyboard: the menu opened by the button named. */
  async function pick(host: HTMLElement, trigger: string, item: string) {
    const enter = () => new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
    act(() => {
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent.trim().startsWith(trigger))
        ?.dispatchEvent(enter());
    });
    await act(async () => {
      [...document.querySelectorAll('[role^="menuitem"]')]
        .find((i) => i.textContent.includes(item))
        ?.dispatchEvent(enter());
      await Promise.resolve();
    });
    await settle();
  }

  it("opens a filtered link on Open when nothing is new, and on the Inbox when something is", async () => {
    const open = makeIssue(1, { id: "open_urgent", status: "open", priority: "urgent" });
    const none = await mountReports([open], makeProject(), "/projects/p1?priority=urgent");
    await settle();
    expect(rowIds(none.host)).toEqual(["open_urgent"]);
    act(() => roots.shift()?.unmount());
    none.host.remove();

    const some = await mountReports(
      [open, makeIssue(2, { id: "new_low", status: "new", priority: "low" })],
      makeProject(),
      "/projects/p1?priority=urgent",
    );
    await settle();
    expect(rowIds(some.host)).toEqual([]);
    expect(some.host.textContent).toContain("No reports with that priority in Inbox");
  });

  it("drops rows a change takes out of the filter, counts them out, and reads on when none is left", async () => {
    const issues = Array.from({ length: 130 }, (_, i) => makeIssue(i, { priority: "urgent" }));
    vi.spyOn(api, "triageIssues").mockImplementation(async (ids, patch) =>
      issues.filter((i) => ids.includes(i.id)).map((i) => ({ ...i, ...patch }) as Issue),
    );
    const { host, listPageSpy } = await mountReports(issues, makeProject(), "/projects/p1?priority=urgent");
    expect(host.textContent).toContain("Showing 100 of 130 reports");

    act(() => host.querySelector<HTMLInputElement>('li[data-issue] input[type="checkbox"]')?.click());
    await pick(host, "Set priority", "Low");
    expect(host.textContent).toContain("Showing 99 of 129 reports");

    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent === "Select all")?.click());
    const reads = listPageSpy.mock.calls.length;
    await pick(host, "Set priority", "Low");
    expect(listPageSpy.mock.calls.length).toBeGreaterThan(reads);
    expect(host.textContent).not.toContain("Showing 0");
    expect(rowIds(host)).toHaveLength(30);
  });

  it("an undo puts nothing back in a filter it isn't part of", async () => {
    const issues = [
      makeIssue(1, { id: "plain", priority: "urgent", session: undefined }),
      makeIssue(4, { id: "replay", priority: "urgent", session: { key: "s" } }),
    ];
    vi.spyOn(api, "triageIssues").mockImplementation(async (ids, patch) =>
      issues.filter((i) => ids.includes(i.id)).map((i) => ({ ...i, ...patch }) as Issue),
    );
    const { host, navigate } = await mountReports(issues, makeProject(), "/projects/p1?tab=inbox");
    act(() => host.querySelector<HTMLInputElement>('li[data-issue="plain"] input[type="checkbox"]')?.click());
    await pick(host, "Set status", "Resolved");
    const undo = (toast.getToasts().at(-1) as { action?: { onClick: () => void } } | undefined)?.action;
    await navigate("/projects/p1?tab=inbox&filter=replay");
    await settle();
    await act(async () => undo?.onClick());
    await settle();
    expect(rowIds(host)).toEqual(["replay"]);
    expect(pill(host, "Replays")?.textContent).toBe("Replays 1");
  });

  it("filters the list it has at once, keeping the pills, their counts and focus while the API answers", async () => {
    const issues = [
      makeIssue(1, { id: "plain", priority: "low", session: undefined, video: undefined }),
      makeIssue(4, { id: "replay", priority: "urgent", session: { key: "s" }, video: undefined }),
    ];
    const { host, listPageSpy } = await mountReports(issues, makeProject(), "/projects/p1?tab=inbox");
    let answer: (page: IssuePage) => void = () => {};
    listPageSpy.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    const replays = pill(host, "Replays")!;
    replays.focus();
    await act(async () => replays.click());

    expect(rowIds(host)).toEqual(["replay"]);
    expect(host.textContent).not.toContain("Loading");
    expect(document.activeElement).toBe(replays);
    expect([pill(host, "All")?.textContent, replays.textContent]).toEqual(["All 2", "Replays 1"]);
    expect(pill(host, "Recordings")).toBeUndefined();

    await act(async () => answer({ issues: [issues[1]!], next: null, total: 1 }));
    expect([pill(host, "All")?.textContent, pill(host, "Replays")?.textContent]).toEqual(["All 2", "Replays 1"]);
  });

  it("gives no count it can't know, and doesn't call a filter empty before the API has answered", async () => {
    // the only recording is past the first page
    const issues = Array.from({ length: 130 }, (_, i) =>
      makeIssue(i, { video: i === 129 || i === 0 ? { key: "v", mime: "video/webm" } : undefined, priority: "low" }),
    );
    const { host, listPageSpy } = await mountReports(issues, makeProject(), "/projects/p1?tab=inbox");
    expect(pill(host, "All")?.textContent).toBe("All 130");
    expect(pill(host, "Recordings")?.textContent.trim()).toBe("Recordings");
    // nothing read so far failed to deliver, which says nothing of the rest
    expect(pill(host, "Failed delivery")).toBeDefined();
    await act(async () => pill(host, "Recordings")?.click());
    expect(pill(host, "Recordings")?.textContent).toBe("Recordings 2");

    listPageSpy.mockImplementation(() => new Promise(() => {}));
    await act(async () => pill(host, "All")?.click());
    await pick(host, "Priority", "Urgent");
    expect(rowIds(host)).toEqual([]);
    expect(host.textContent).toContain("Loading");
    expect(host.textContent).not.toContain("No reports");
  });

  it("uses the page the route asked for ahead, filters and sort included", async () => {
    clearBootCache();
    const issues = [makeIssue(1, { priority: "urgent", status: "open", metadata: { ...makeIssue(0).metadata } })];
    const search = "?tab=open&priority=low,urgent&filter=errors&sort=priority&q=checkout";
    const listPageSpy = mockPagedIssues(issues);
    prefetchIssuesPage("p1", firstIssuesPage(parseReportsParams(new URLSearchParams(search))));
    const { host } = await mountReports(issues, makeProject(), `/projects/p1${search}`);
    await settle();
    expect(rowIds(host)).toEqual(["iss_1"]);
    expect(listPageSpy).toHaveBeenCalledTimes(1);
  });

  it("uses the page asked for ahead with assignee, tag and unresolved filters too", async () => {
    clearBootCache();
    vi.spyOn(api, "listMembers").mockResolvedValue([
      {
        userId: "u1",
        email: "maya@example.com",
        name: "Maya Lin",
        image: null,
        role: "member",
        joinedAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
    vi.spyOn(api, "listProjectTags").mockResolvedValue([
      { id: "t1", projectId: "p1", name: "Checkout", slug: "checkout", createdAt: "2026-07-01T00:00:00Z" },
    ]);
    const search = "?tab=open&assignee=u1&tag=t1&unresolved=1";
    const listPageSpy = mockPagedIssues([]);
    prefetchIssuesPage("p1", firstIssuesPage(parseReportsParams(new URLSearchParams(search))));
    await mountReports([], makeProject(), `/projects/p1${search}`, COLLAB_MODULES);
    await settle();
    expect(listPageSpy).toHaveBeenCalledTimes(1);
    expect(listPageSpy.mock.calls[0]?.[1]).toMatchObject({ assigneeId: "u1", tagId: "t1", unresolved: true });
  });

  it("keeps an assignee or tag filter when the members or tags can't be read", async () => {
    clearBootCache();
    vi.spyOn(api, "listMembers").mockRejectedValue(new Error("offline"));
    vi.spyOn(api, "listProjectTags").mockRejectedValue(new Error("offline"));
    const listPageSpy = mockPagedIssues([]);
    const { host } = await mountReports([], makeProject(), "/projects/p1?tab=open&assignee=u1&tag=t1", COLLAB_MODULES);
    await settle();
    for (const [, opts] of listPageSpy.mock.calls) expect(opts).toMatchObject({ assigneeId: "u1", tagId: "t1" });
    expect(listPageSpy).toHaveBeenCalled();
    expect([...host.querySelectorAll("button")].map((b) => b.textContent?.trim())).toContain("Clear filters");
  });

  it("shows an Invite teammates action on the empty-project view for team admins only", async () => {
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({ allowedOrigins: [], lastOk: null, lastBlocked: null });

    const adminProject = { ...makeProject(), issueCount: 0, team: { id: "t1", name: "Acme", role: "admin" as const } };
    const { host: adminHost } = await mountReports([], adminProject);
    const inviteLink = [...adminHost.querySelectorAll("a")].find((a) => a.textContent?.trim() === "Invite teammates");
    expect(inviteLink).toBeDefined();
    expect(inviteLink?.getAttribute("href")).toBe("/projects/p1/team");

    const memberProject = {
      ...makeProject(),
      issueCount: 0,
      team: { id: "t1", name: "Acme", role: "member" as const },
    };
    const { host: memberHost } = await mountReports([], memberProject);
    const memberInviteLink = [...memberHost.querySelectorAll("a")].find(
      (a) => a.textContent?.trim() === "Invite teammates",
    );
    expect(memberInviteLink).toBeUndefined();
  });

  it("opens MergeReportDialog on bulk Close as Duplicate and merges ticked reports into the chosen target", async () => {
    const a = makeIssue(1, { id: "dup_a", status: "new", text: "Coupon breaks checkout" });
    const b = makeIssue(2, { id: "dup_b", status: "new", text: "Coupon submit freezes" });
    const canonical = makeIssue(3, { id: "canon_1", status: "open", text: "Checkout button disabled after coupon" });
    const triageSpy = vi
      .spyOn(api, "triageIssues")
      .mockImplementation(async (ids, patch) =>
        [a, b]
          .filter((i) => ids.includes(i.id))
          .map((i) => ({ ...i, status: "closed", closeReason: "duplicate", ...patch }) as Issue),
      );

    const { host } = await mountReports([a, b, canonical], makeProject(), "/projects/p1?tab=inbox");
    act(() => host.querySelector<HTMLInputElement>('li[data-issue="dup_a"] input[type="checkbox"]')?.click());
    act(() => host.querySelector<HTMLInputElement>('li[data-issue="dup_b"] input[type="checkbox"]')?.click());

    await pick(host, "Set status", "Duplicate");
    expect(triageSpy).not.toHaveBeenCalled();

    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    // Selected source IDs are excluded from selectable targets
    expect(dialog?.textContent).not.toContain("Coupon breaks checkout");
    expect(dialog?.textContent).not.toContain("Coupon submit freezes");

    const canonicalRow = [...(dialog?.querySelectorAll<HTMLButtonElement>("ul button") ?? [])].find((btn) =>
      btn.textContent?.includes("Checkout button disabled after coupon"),
    );
    expect(canonicalRow).toBeDefined();
    act(() => canonicalRow?.click());

    const mergeBtn = [...(dialog?.querySelectorAll("button") ?? [])].find(
      (btn) => btn.textContent === "Merge 2 reports",
    );
    expect(mergeBtn).toBeDefined();
    await act(async () => {
      mergeBtn?.click();
      await Promise.resolve();
    });
    await settle();

    expect(triageSpy).toHaveBeenCalledWith(["dup_a", "dup_b"], { duplicateOf: "canon_1" });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
  });

  const makeDeferred = <T,>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };

  /** Batches of 10 rather than 100: five of them without drawing 500 rows,
   *  which takes jsdom seconds. */
  function smallBatches() {
    const { chunkIds } = triageLib;
    vi.spyOn(triageLib, "chunkIds").mockImplementation((ids) => chunkIds(ids, 10));
  }

  function openBulkStatusMenu(host: HTMLElement, label: string) {
    const statusBtn = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Set status"));
    act(() => {
      statusBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const item = [...document.querySelectorAll('[role="menuitem"]')].find((el) => el.textContent.includes(label));
    act(() => {
      item?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  }

  function triggerBulkDeleteConfirm(host: HTMLElement) {
    const deleteBtn = [...host.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')].find((b) =>
      b.textContent.includes("Delete"),
    );
    act(() => {
      deleteBtn?.click();
    });
    const confirmBtn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent.includes("Delete permanently"),
    );
    act(() => {
      confirmBtn?.click();
    });
  }

  it("dispatches multi-chunk bulk triage concurrently up to 4 batches at a time", async () => {
    smallBatches();
    const issues = Array.from({ length: 50 }, (_, i) => makeIssue(i, { id: `iss_${i}`, status: "new" }));
    const gates: Array<{ ids: string[]; gate: ReturnType<typeof makeDeferred<Issue[]>> }> = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const triageSpy = vi.spyOn(api, "triageIssues").mockImplementation((ids) => {
      const gate = makeDeferred<Issue[]>();
      gates.push({ ids, gate });
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return gate.promise.finally(() => {
        inFlight--;
      });
    });

    const { host } = await mountReports(issues);
    expect(host.querySelectorAll("li[data-issue]").length).toBe(50);

    act(() => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === "Select all")?.click();
    });
    openBulkStatusMenu(host, "Resolved");

    // Fails immediately if execution reverts to sequential: 4 chunks must be in flight before any resolves.
    expect(triageSpy).toHaveBeenCalledTimes(4);
    expect(inFlight).toBe(4);
    expect(maxInFlight).toBe(4);

    // Resolving one chunk from wave 1 dispatches the 5th chunk in wave 2.
    await act(async () => {
      const first = gates[0];
      if (first) {
        first.gate.resolve(
          issues.filter((i) => first.ids.includes(i.id)).map((i) => ({ ...i, status: "resolved" as const })),
        );
      }
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(triageSpy).toHaveBeenCalledTimes(5);
    expect(inFlight).toBe(4);

    // Resolve remaining chunks.
    await act(async () => {
      for (const entry of gates.slice(1)) {
        entry.gate.resolve(
          issues.filter((i) => entry.ids.includes(i.id)).map((i) => ({ ...i, status: "resolved" as const })),
        );
      }
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(maxInFlight).toBe(4);
    const inbox = [...host.querySelectorAll("button")].find((b) => b.textContent.startsWith("Inbox"));
    expect(inbox?.textContent).toContain("0");
  });

  it("dispatches heterogeneous bulk undo groups concurrently up to 4 batches at a time", async () => {
    const issues = [
      makeIssue(0, { id: "u0", status: "new", assigneeId: "a0" }),
      makeIssue(1, { id: "u1", status: "new", assigneeId: "a1" }),
      makeIssue(2, { id: "u2", status: "new", assigneeId: "a2" }),
      makeIssue(3, { id: "u3", status: "new", assigneeId: "a3" }),
      makeIssue(4, { id: "u4", status: "new", assigneeId: "a4" }),
    ];
    vi.spyOn(api, "listMembers").mockResolvedValue([
      {
        userId: "target",
        email: "target@example.com",
        name: "Target",
        image: null,
        role: "member",
        joinedAt: "2026-07-01T00:00:00.000Z",
      },
    ]);
    vi.spyOn(api, "listProjectTags").mockResolvedValue([]);

    const undoGates: Array<{ ids: string[]; gate: ReturnType<typeof makeDeferred<Issue[]>> }> = [];
    let undoInFlight = 0;
    let maxUndoInFlight = 0;
    let applyDone = false;

    const triageSpy = vi.spyOn(api, "triageIssues").mockImplementation((ids, patch) => {
      if (!applyDone) {
        applyDone = true;
        return Promise.resolve(
          issues.filter((i) => ids.includes(i.id)).map((i) => ({ ...i, assigneeId: patch.assigneeId ?? undefined })),
        );
      }
      const gate = makeDeferred<Issue[]>();
      undoGates.push({ ids, gate });
      undoInFlight++;
      maxUndoInFlight = Math.max(maxUndoInFlight, undoInFlight);
      return gate.promise.finally(() => {
        undoInFlight--;
      });
    });

    const { host } = await mountReports(issues, makeProject(), "/projects/p1?tab=all");
    await act(async () => {
      await Promise.resolve();
    });

    act(() => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === "Select all")?.click();
    });
    const assignBtn = [...host.querySelectorAll('[role="toolbar"] button')].find((b) =>
      b.textContent.includes("Assign"),
    );
    act(() => {
      assignBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const targetItem = [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
      item.textContent.includes("Target"),
    );
    await act(async () => {
      targetItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
    });

    const activeToasts = toast.getToasts();
    const lastToast = activeToasts[activeToasts.length - 1] as
      | { action?: { label: string; onClick: () => void } }
      | undefined;
    expect(lastToast?.action?.label).toBe("Undo");

    act(() => {
      lastToast?.action?.onClick();
    });

    // 1 initial apply + 4 concurrent undo groups in wave 1.
    expect(triageSpy).toHaveBeenCalledTimes(5);
    expect(undoInFlight).toBe(4);
    expect(maxUndoInFlight).toBe(4);

    await act(async () => {
      const first = undoGates[0];
      if (first) first.gate.resolve(issues.filter((i) => first.ids.includes(i.id)));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(triageSpy).toHaveBeenCalledTimes(6);

    await act(async () => {
      for (const entry of undoGates.slice(1)) {
        entry.gate.resolve(issues.filter((i) => entry.ids.includes(i.id)));
      }
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(maxUndoInFlight).toBe(4);
  });

  it("dispatches multi-chunk bulk delete concurrently up to 4 batches at a time", async () => {
    smallBatches();
    const issues = [
      ...Array.from({ length: 50 }, (_, i) => makeIssue(i, { id: `iss_${i}`, status: "new" })),
      makeIssue(50, { id: "iss_open", status: "open" }),
    ];
    const gates: Array<{ ids: string[]; gate: ReturnType<typeof makeDeferred<{ ok: boolean; deleted: number }>> }> = [];
    let inFlight = 0;
    let maxInFlight = 0;

    const deleteSpy = vi.spyOn(api, "deleteIssues").mockImplementation((ids) => {
      const gate = makeDeferred<{ ok: boolean; deleted: number }>();
      gates.push({ ids, gate });
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      return gate.promise.finally(() => {
        inFlight--;
      });
    });

    const { host } = await mountReports(issues);
    expect(host.querySelectorAll("li[data-issue]").length).toBe(50);

    act(() => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === "Select all")?.click();
    });
    triggerBulkDeleteConfirm(host);

    expect(deleteSpy).toHaveBeenCalledTimes(4);
    expect(inFlight).toBe(4);
    expect(maxInFlight).toBe(4);

    await act(async () => {
      const first = gates[0];
      if (first) first.gate.resolve({ ok: true, deleted: first.ids.length });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(deleteSpy).toHaveBeenCalledTimes(5);

    await act(async () => {
      for (const entry of gates.slice(1)) {
        entry.gate.resolve({ ok: true, deleted: entry.ids.length });
      }
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(maxInFlight).toBe(4);
    expect(host.querySelectorAll("li[data-issue]").length).toBe(0);
    const inbox = [...host.querySelectorAll("button")].find((b) => b.textContent.startsWith("Inbox"));
    expect(inbox?.textContent).toContain("0");
    expect((toast.getToasts().at(-1) as { title?: string } | undefined)?.title).toBe("Deleted 50 reports");
  });

  it("applies completed in-flight batches on partial failure and suppresses error on auth redirect in applyBulk", async () => {
    smallBatches();
    const issues = Array.from({ length: 50 }, (_, i) => makeIssue(i, { id: `iss_${i}`, status: "new" }));
    const gates: Array<{ ids: string[]; gate: ReturnType<typeof makeDeferred<Issue[]>> }> = [];
    const triageSpy = vi.spyOn(api, "triageIssues").mockImplementation((ids) => {
      const gate = makeDeferred<Issue[]>();
      gates.push({ ids, gate });
      return gate.promise;
    });
    const forgetSpy = vi.spyOn(issueCache, "forgetIssue");
    const { host } = await mountReports(issues);

    act(() => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === "Select all")?.click();
    });
    openBulkStatusMenu(host, "Resolved");
    expect(triageSpy).toHaveBeenCalledTimes(4);

    // Chunk 1 rejects while chunks 0, 2, 3 succeed; queued chunk 4 must not start.
    await act(async () => {
      gates[1]?.gate.reject(new AuthRedirectError("Session expired"));
      await Promise.resolve();
      for (const idx of [0, 2, 3]) {
        const entry = gates[idx];
        if (entry) {
          entry.gate.resolve(
            issues.filter((i) => entry.ids.includes(i.id)).map((i) => ({ ...i, status: "resolved" as const })),
          );
        }
      }
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(triageSpy).toHaveBeenCalledTimes(4);
    expect(host.querySelectorAll("li[data-issue]").length).toBe(20);
    const inbox = [...host.querySelectorAll("button")].find((b) => b.textContent.startsWith("Inbox"));
    expect(inbox?.textContent).toContain("20");
    expect(forgetSpy).toHaveBeenCalledTimes(30);
    expect(host.textContent).not.toContain("Session expired");
  });

  it("restores completed in-flight undo groups on partial failure and suppresses toast on auth redirect", async () => {
    const runPartialUndo = async (failure: Error) => {
      const issues = [
        makeIssue(0, { id: "u0", status: "new", assigneeId: "a0" }),
        makeIssue(1, { id: "u1", status: "new", assigneeId: "a1" }),
        makeIssue(2, { id: "u2", status: "new", assigneeId: "a2" }),
        makeIssue(3, { id: "u3", status: "new", assigneeId: "a3" }),
        makeIssue(4, { id: "u4", status: "new", assigneeId: "a4" }),
      ];
      vi.spyOn(api, "listMembers").mockResolvedValue([
        {
          userId: "target",
          email: "target@example.com",
          name: "Target",
          image: null,
          role: "member",
          joinedAt: "2026-07-01T00:00:00.000Z",
        },
      ]);
      vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
      const undoGates: Array<{ ids: string[]; gate: ReturnType<typeof makeDeferred<Issue[]>> }> = [];
      let applyDone = false;
      const triageSpy = vi.spyOn(api, "triageIssues").mockImplementation((ids, patch) => {
        if (!applyDone) {
          applyDone = true;
          return Promise.resolve(
            issues.filter((i) => ids.includes(i.id)).map((i) => ({ ...i, assigneeId: patch.assigneeId ?? undefined })),
          );
        }
        const gate = makeDeferred<Issue[]>();
        undoGates.push({ ids, gate });
        return gate.promise;
      });
      const forgetSpy = vi.spyOn(issueCache, "forgetIssue");
      const toastErrorSpy = vi.spyOn(toast, "error");

      const { host } = await mountReports(issues, makeProject(), "/projects/p1?tab=all");
      await act(async () => {
        await Promise.resolve();
      });
      act(() => {
        [...host.querySelectorAll("button")].find((b) => b.textContent === "Select all")?.click();
      });
      const assignBtn = [...host.querySelectorAll('[role="toolbar"] button')].find((b) =>
        b.textContent.includes("Assign"),
      );
      act(() => {
        assignBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      const targetItem = [...document.querySelectorAll('[role="menuitem"]')].find((item) =>
        item.textContent.includes("Target"),
      );
      await act(async () => {
        targetItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await Promise.resolve();
      });

      const lastToast = toast.getToasts().at(-1) as { action?: { onClick: () => void } } | undefined;
      forgetSpy.mockClear();
      act(() => {
        lastToast?.action?.onClick();
      });
      expect(triageSpy).toHaveBeenCalledTimes(5);

      await act(async () => {
        undoGates[1]?.gate.reject(failure);
        await Promise.resolve();
        for (const idx of [0, 2, 3]) {
          const entry = undoGates[idx];
          if (entry) entry.gate.resolve(issues.filter((i) => entry.ids.includes(i.id)));
        }
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      // Queued 5th group was not started; 3 completed in-flight groups were restored and forgotten from cache.
      expect(triageSpy).toHaveBeenCalledTimes(5);
      expect(forgetSpy).toHaveBeenCalledTimes(3);
      return { toastErrorSpy, host };
    };

    const { toastErrorSpy: errSpy } = await runPartialUndo(new Error("Undo failed"));
    expect(errSpy).toHaveBeenCalledWith(
      "Couldn't undo",
      expect.objectContaining({
        description: "Undo failed",
        action: expect.objectContaining({ label: "Retry" }),
      }),
    );

    act(() => {
      for (const r of roots.splice(0)) r.unmount();
    });
    vi.restoreAllMocks();
    document.body.innerHTML = "";

    const { toastErrorSpy: authSpy } = await runPartialUndo(new AuthRedirectError("Session expired"));
    expect(authSpy).not.toHaveBeenCalled();
  });

  async function runPartialDelete(failure: Error) {
    smallBatches();
    const issues = Array.from({ length: 41 }, (_, i) => makeIssue(i, { id: `iss_${i}`, status: "new" }));
    const gates: Array<{ ids: string[]; gate: ReturnType<typeof makeDeferred<{ ok: boolean; deleted: number }>> }> = [];
    const deleteSpy = vi.spyOn(api, "deleteIssues").mockImplementation((ids) => {
      const gate = makeDeferred<{ ok: boolean; deleted: number }>();
      gates.push({ ids, gate });
      return gate.promise;
    });
    const forgetSpy = vi.spyOn(issueCache, "forgetIssue");

    const { host } = await mountReports(issues);
    act(() => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === "Select all")?.click();
    });
    triggerBulkDeleteConfirm(host);
    expect(deleteSpy).toHaveBeenCalledTimes(4);

    await act(async () => {
      gates[2]?.gate.reject(failure);
      await Promise.resolve();
      for (const idx of [0, 1, 3]) {
        const entry = gates[idx];
        if (entry) entry.gate.resolve({ ok: true, deleted: entry.ids.length });
      }
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // Queued 5th chunk never started; 3 completed chunks (30 items) were dropped from list, counts, and cache.
    expect(deleteSpy).toHaveBeenCalledTimes(4);
    expect(host.querySelectorAll("li[data-issue]").length).toBe(11);
    const inbox = [...host.querySelectorAll("button")].find((b) => b.textContent.startsWith("Inbox"));
    expect(inbox?.textContent).toContain("11");
    expect(forgetSpy).toHaveBeenCalledTimes(30);
    return host;
  }

  it("drops completed in-flight chunks and shows the error on partial failure in deleteBulk", async () => {
    const host = await runPartialDelete(new Error("Delete failed"));
    expect(document.body.textContent).toContain("Delete failed");
    expect(host.textContent).toContain("Delete failed");
  });

  it("drops completed in-flight chunks and suppresses the error on auth redirect in deleteBulk", async () => {
    const host = await runPartialDelete(new AuthRedirectError("Session expired"));
    expect(document.body.textContent).not.toContain("Session expired");
    expect(host.textContent).not.toContain("Session expired");
  });
});
