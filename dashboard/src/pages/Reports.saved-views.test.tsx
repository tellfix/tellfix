import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, Project, SavedView } from "@tellfix/shared";

import { TooltipProvider } from "../components/ui/tooltip";
import { api, ISSUE_PAGE_SIZE, type IssuePage, type ListIssuesPageOptions } from "../lib/api";
import { EVERY_MODULE, ModulesContext } from "../lib/modules";
import { parseReportsParams } from "../lib/reports-params";
import type { ProjectOutletContext } from "../lib/useProject";
import { Reports } from "./Reports";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const COLLAB_MODULES = new Set(EVERY_MODULE);
const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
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
    team: { id: "t1", name: "Core Team", role: "owner" },
    createdAt: "2026-07-01T00:00:00.000Z",
  };
}

function makeIssue(index: number, overrides: Partial<Issue> = {}): Issue {
  return {
    id: `iss_${index}`,
    projectId: "p1",
    createdAt: new Date(Date.now() - index * 60_000).toISOString(),
    status: "new",
    priority: index === 0 ? "urgent" : "high",
    kind: "bug",
    text: `Checkout crash ${index}`,
    metadata: {
      url: `https://app.example.com/orders/${index}`,
      title: `Order ${index}`,
      viewport: { width: 1280, height: 720 },
      devicePixelRatio: 2,
      userAgent: "test",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: ["TypeError: boom"],
      identity: { name: `User ${index}`, email: `user${index}@example.com` },
    },
    ...overrides,
  };
}

function makeSavedView(overrides: Partial<SavedView> = {}): SavedView {
  return {
    id: "v1",
    projectId: "p1",
    teamId: null,
    createdBy: "u1",
    name: "Urgent crashes",
    visibility: "personal",
    pinned: true,
    filters: {
      tab: "open",
      filter: "errors",
      priorities: ["urgent"],
      sort: "priority",
      q: "checkout",
    },
    canEdit: true,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

async function flush(ticks = 6) {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

function setupCommonMocks(initialViews: SavedView[] = []) {
  const issues = [makeIssue(0), makeIssue(1)];
  vi.spyOn(api, "listIssuesPage").mockImplementation(
    async (_projectId: string, opts: ListIssuesPageOptions = {}): Promise<IssuePage> => {
      const limit = opts.limit ?? ISSUE_PAGE_SIZE;
      return {
        issues: issues.slice(0, limit),
        next: null,
        total: issues.length,
      };
    },
  );
  vi.spyOn(api, "issueCounts").mockResolvedValue({
    byStatus: { new: 2, open: 0, in_progress: 0, resolved: 0, closed: 0 },
    total: 2,
  });
  vi.spyOn(api, "listMembers").mockResolvedValue([
    {
      userId: "u1",
      name: "Alice",
      email: "alice@example.com",
      image: null,
      role: "owner",
      joinedAt: "2026-07-01T00:00:00.000Z",
    },
  ]);
  vi.spyOn(api, "listProjectTags").mockResolvedValue([
    {
      id: "tag_1",
      projectId: "p1",
      name: "checkout",
      slug: "checkout",
      createdAt: "2026-07-01T00:00:00.000Z",
    },
  ]);
  vi.spyOn(api, "listSavedViews").mockResolvedValue(initialViews);
}

function mountReports(opts: {
  initialEntry: string;
  initialViews?: SavedView[];
  project?: Project | null;
  saveViewRequested?: boolean;
}) {
  const project = opts.project === undefined ? makeProject() : opts.project;
  const projects = project ? [project] : [makeProject("p1", "Acme App"), makeProject("p2", "Beta App")];
  let latestSearch = "";

  function Harness() {
    const location = useLocation();
    const [savedViews, setSavedViews] = useState<SavedView[]>(opts.initialViews ?? []);
    const [saveViewRequested, setSaveViewRequested] = useState(opts.saveViewRequested ?? false);
    useEffect(() => {
      latestSearch = location.search;
    }, [location.search]);

    const ctx: ProjectOutletContext = {
      project,
      projects,
      teams: [{ id: "t1", name: "Core Team", role: "owner", createdAt: "2026-07-01T00:00:00.000Z" }],
      setProject: () => {},
      removeProject: () => {},
      setTeamName: () => {},
      savedViews,
      addSavedView: (view) => setSavedViews((prev) => [view, ...prev.filter((v) => v.id !== view.id)]),
      updateSavedView: (view) => setSavedViews((prev) => prev.map((v) => (v.id === view.id ? view : v))),
      removeSavedView: (viewId) => setSavedViews((prev) => prev.filter((v) => v.id !== viewId)),
      saveViewRequested,
      clearSaveViewRequest: () => setSaveViewRequested(false),
    };
    return <Outlet context={ctx} />;
  }

  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);

  act(() => {
    root.render(
      <ModulesContext value={COLLAB_MODULES}>
        <TooltipProvider>
          <MemoryRouter initialEntries={[opts.initialEntry]}>
            <Routes>
              <Route element={<Harness />}>
                <Route path="/projects/:id" element={<Reports />} />
                <Route path="/all" element={<Reports />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ModulesContext>,
    );
  });

  return { host, getSearch: () => latestSearch };
}

describe("Reports saved views", () => {
  it("saves the current filtered state as a new view from the toolbar popover", async () => {
    setupCommonMocks([]);
    const created = makeSavedView({
      id: "v_new",
      name: "Critical checkout",
      visibility: "team",
      pinned: true,
      filters: {
        tab: "open",
        filter: "errors",
        priorities: ["urgent"],
        sort: "priority",
        q: "checkout",
        assignee: "u1",
        tag: "tag_1",
        unresolved: true,
      },
    });
    const createSpy = vi.spyOn(api, "createSavedView").mockResolvedValue(created);

    const { host, getSearch } = mountReports({
      initialEntry:
        "/projects/p1?tab=open&filter=errors&priority=urgent&sort=priority&q=checkout&assignee=u1&tag=tag_1&unresolved=1",
    });
    await flush();

    // 1. Click "Save view" button in the toolbar
    const saveTrigger = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Save view");
    expect(saveTrigger).toBeTruthy();
    await act(async () => {
      saveTrigger!.click();
    });
    await flush();

    // 2. Fill name and select Team visibility
    const nameInput = document.body.querySelector<HTMLInputElement>('input[placeholder="e.g. Critical crashes"]');
    expect(nameInput).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(nameInput, "Critical checkout");
      nameInput!.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const teamBtn = Array.from(document.body.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Team");
    expect(teamBtn).toBeTruthy();
    await act(async () => {
      teamBtn!.click();
    });

    // 3. Click Save
    const submitBtn = Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[type="submit"]')).find(
      (b) => b.textContent?.trim() === "Save",
    );
    expect(submitBtn).toBeTruthy();
    await act(async () => {
      submitBtn!.click();
    });
    await flush();

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy).toHaveBeenCalledWith("p1", {
      name: "Critical checkout",
      visibility: "team",
      pinned: true,
      filters: {
        tab: "open",
        filter: "errors",
        priorities: ["urgent"],
        sort: "priority",
        q: "checkout",
        assignee: "u1",
        tag: "tag_1",
        unresolved: true,
      },
    });
    expect(new URLSearchParams(getSearch()).get("view")).toBe("v_new");
    expect(host.querySelector('[data-testid="active-view-bar"]')?.textContent).toContain("Critical checkout");
  });

  it("opens the Save view popover for a request made before Reports mounted, once", async () => {
    setupCommonMocks([]);
    mountReports({ initialEntry: "/projects/p1", saveViewRequested: true });
    await flush();

    const nameInput = () => document.body.querySelector('input[placeholder="e.g. Critical crashes"]');
    expect(nameInput()).toBeTruthy();
    await act(async () => {
      document.body.querySelector<HTMLButtonElement>('button[aria-label="Close save view popover"]')!.click();
    });
    await flush();
    expect(nameInput()).toBeNull();
  });

  it("shows Modified and updates an active view when filters diverge", async () => {
    const view = makeSavedView({
      id: "v1",
      name: "Urgent crashes",
      filters: { tab: "open", filter: "errors", priorities: ["urgent"] },
    });
    setupCommonMocks([view]);
    const updatedView: SavedView = {
      ...view,
      filters: { tab: "open", filter: "all", priorities: ["urgent"] },
    };
    const updateSpy = vi.spyOn(api, "updateSavedView").mockResolvedValue(updatedView);

    // Start with a diverged filter (filter=all instead of filter=errors) while view=v1 is active
    const { host } = mountReports({
      initialEntry: "/projects/p1?view=v1&tab=open&priority=urgent",
      initialViews: [view],
    });
    await flush();

    const bar = host.querySelector('[data-testid="active-view-bar"]');
    expect(bar).toBeTruthy();
    expect(bar!.textContent).toContain("Urgent crashes");
    expect(bar!.textContent).toContain("Modified");

    const updateBtn = Array.from(bar!.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Update view");
    expect(updateBtn).toBeTruthy();
    await act(async () => {
      updateBtn!.click();
    });
    await flush();

    expect(updateSpy).toHaveBeenCalledWith("p1", "v1", {
      filters: { tab: "open", priorities: ["urgent"] },
    });
    expect(host.querySelector('[data-testid="active-view-bar"]')?.textContent).not.toContain("Modified");
  });

  it("tolerates deleted tags and removed assignees in an active view without crashing or spuriously marking Modified", async () => {
    const view = makeSavedView({
      id: "v_stale",
      name: "Stale references",
      filters: {
        tab: "open",
        tag: "tag_deleted",
        assignee: "u_removed",
      },
    });
    setupCommonMocks([view]);

    const { host, getSearch } = mountReports({
      initialEntry: "/projects/p1?view=v_stale&tab=open&tag=tag_deleted&assignee=u_removed",
      initialViews: [view],
    });
    await flush();

    const bar = host.querySelector('[data-testid="active-view-bar"]');
    expect(bar).toBeTruthy();
    expect(bar!.textContent).toContain("Stale references");
    expect(bar!.textContent).not.toContain("Modified");
    const params = parseReportsParams(new URLSearchParams(getSearch()));
    expect(params.tab).toBe("open");
    expect(params.tag).toBe("tag_deleted");
    expect(params.assignee).toBe("u_removed");
  });

  it("exits an active view cleanly without dropping active filters", async () => {
    const view = makeSavedView({
      id: "v1",
      name: "Urgent crashes",
      filters: { tab: "open", filter: "errors", priorities: ["urgent"] },
    });
    setupCommonMocks([view]);

    const { host, getSearch } = mountReports({
      initialEntry: "/projects/p1?view=v1&tab=open&filter=errors&priority=urgent",
      initialViews: [view],
    });
    await flush();

    const exitBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Exit saved view"]');
    expect(exitBtn).toBeTruthy();
    await act(async () => {
      exitBtn!.click();
    });
    await flush();

    const sp = new URLSearchParams(getSearch());
    expect(sp.get("view")).toBeNull();
    expect(sp.get("tab")).toBe("open");
    expect(sp.get("filter")).toBe("errors");
    expect(sp.get("priority")).toBe("urgent");
    expect(host.querySelector('[data-testid="active-view-bar"]')).toBeNull();
  });
});
