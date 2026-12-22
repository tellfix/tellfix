import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Feature, Issue, IssueSummary, Project } from "@tellfix/shared";

import { api } from "../lib/api";
import { ALL_MODULES, ModulesContext } from "../lib/modules";
import type { ProjectOutletContext } from "../lib/useProject";
import { Features } from "./Features";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TEST_MODULES = new Set(ALL_MODULES);
const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function makeProject(id = "p1", name = "Web App"): Project {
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
    team: { id: "t1", name: "Core", role: "owner" },
    createdAt: "2026-07-01T00:00:00.000Z",
  };
}

function makeFeature(over: Partial<Feature> & { id: string; title: string }): Feature {
  return {
    projectId: "p1",
    status: "under_review",
    isPublic: false,
    requestCount: 1,
    voteCount: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    ...over,
  };
}

function makeSummary(over: Partial<IssueSummary> & { id: string }): IssueSummary {
  return {
    projectId: "p1",
    createdAt: "2026-10-01T00:00:00.000Z",
    status: "new",
    priority: "none",
    kind: "feature",
    consoleErrorCount: 0,
    metadata: { url: "https://app.example.com/", title: "App" },
    ...over,
  };
}

function ProjectOutletProvider({ project }: { project: Project }) {
  const ctx: ProjectOutletContext = {
    project,
    projects: [project],
    setProject: vi.fn(),
    removeProject: vi.fn(),
    setTeamName: vi.fn(),
  };
  return <Outlet context={ctx} />;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function mountFeatures(project = makeProject()) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(
      <ModulesContext value={TEST_MODULES}>
        <MemoryRouter initialEntries={[`/projects/${project.id}/features`]}>
          <Routes>
            <Route element={<ProjectOutletProvider project={project} />}>
              <Route path="/projects/:projectId/features" element={<Features />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </ModulesContext>,
    );
  });
  return host;
}

describe("Features board", () => {
  it("loads only one unattached summary page on mount regardless of historical attached requests", async () => {
    const waiting = Array.from({ length: 12 }, (_, idx) =>
      makeSummary({
        id: `w-${idx + 1}`,
        text: `Waiting request ${idx + 1}`,
        createdAt: new Date(Date.UTC(2026, 9, 1, 0, idx)).toISOString(),
      }),
    );
    const listFeatures = vi
      .spyOn(api, "listFeatures")
      .mockResolvedValue([makeFeature({ id: "f1", title: "Export CSV", requestCount: 350 })]);
    const listIssues = vi.spyOn(api, "listIssues");
    const listIssuesPage = vi
      .spyOn(api, "listIssuesPage")
      .mockResolvedValue({ issues: waiting, next: null, total: 12 });

    const host = mountFeatures();
    await flush();

    expect(listFeatures).toHaveBeenCalledTimes(1);
    expect(listIssues).not.toHaveBeenCalled();
    expect(listIssuesPage).toHaveBeenCalledTimes(1);
    expect(listIssuesPage).toHaveBeenCalledWith("p1", {
      kind: "feature",
      unattached: true,
      view: "summary",
    });
    expect(host.textContent).toContain("Waiting to be sorted · 12");
    expect(host.textContent).not.toContain("Load more");
  });

  it("paginates waiting requests with Load more and displays X-Total-Count", async () => {
    const page1 = Array.from({ length: 100 }, (_, idx) =>
      makeSummary({
        id: `w-${idx + 1}`,
        text: `Waiting request ${idx + 1}`,
        createdAt: new Date(Date.UTC(2026, 9, 2, 0, 100 - idx)).toISOString(),
      }),
    );
    const page2 = Array.from({ length: 20 }, (_, idx) =>
      makeSummary({
        id: `w-${idx + 101}`,
        text: `Waiting request ${idx + 101}`,
        createdAt: new Date(Date.UTC(2026, 9, 1, 0, 20 - idx)).toISOString(),
      }),
    );
    vi.spyOn(api, "listFeatures").mockResolvedValue([]);
    const listIssuesPage = vi
      .spyOn(api, "listIssuesPage")
      .mockResolvedValueOnce({ issues: page1, next: "cur_page_2", total: 120 })
      .mockResolvedValueOnce({ issues: page2, next: null, total: null });

    const host = mountFeatures();
    await flush();

    expect(listIssuesPage).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Waiting to be sorted · 120");
    expect(host.textContent).toContain("Showing 100 of 120 waiting requests");
    expect(host.textContent).toContain("Waiting request 1");
    expect(host.textContent).not.toContain("Waiting request 101");

    const loadMoreBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Load more");
    expect(loadMoreBtn).toBeDefined();
    await act(async () => {
      loadMoreBtn?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(listIssuesPage).toHaveBeenCalledTimes(2);
    expect(listIssuesPage).toHaveBeenLastCalledWith("p1", {
      kind: "feature",
      unattached: true,
      view: "summary",
      cursor: "cur_page_2",
    });
    expect(host.textContent).toContain("Waiting to be sorted · 120");
    expect(host.textContent).toContain("Waiting request 120");
    expect([...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Load more")).toBeUndefined();
  });

  it("displays transcriptTitle for voice/video waiting requests without typed text", async () => {
    vi.spyOn(api, "listFeatures").mockResolvedValue([]);
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({
      issues: [
        makeSummary({
          id: "voice-1",
          audio: true,
          transcriptTitle: "Add dark mode to settings",
        }),
        makeSummary({
          id: "video-1",
          video: {},
          transcriptTitle: "Export invoices as PDF",
        }),
      ],
      next: null,
      total: 2,
    });

    const host = mountFeatures();
    await flush();

    expect(host.textContent).toContain("Add dark mode to settings");
    expect(host.textContent).toContain("Export invoices as PDF");
  });

  it("updates waiting list and feature demand locally on Add to… without re-fetching issues", async () => {
    const fLow = makeFeature({
      id: "f-low",
      title: "Dark mode",
      requestCount: 2,
      updatedAt: "2026-10-01T00:00:00.000Z",
    });
    const fHigh = makeFeature({
      id: "f-high",
      title: "CSV export",
      requestCount: 2,
      updatedAt: "2026-10-02T00:00:00.000Z",
    });
    const req1 = makeSummary({ id: "req-1", text: "Please add dark mode" });
    const req2 = makeSummary({ id: "req-2", text: "Support keyboard shortcuts" });

    vi.spyOn(api, "listFeatures").mockResolvedValue([fLow, fHigh]);
    const listIssuesPage = vi
      .spyOn(api, "listIssuesPage")
      .mockResolvedValue({ issues: [req1, req2], next: null, total: 2 });
    const listIssues = vi.spyOn(api, "listIssues");
    const setIssueFeature = vi.spyOn(api, "setIssueFeature").mockResolvedValue({} as Issue);

    const host = mountFeatures();
    await flush();

    expect(listIssuesPage).toHaveBeenCalledTimes(1);

    // Open the first "Add to…" menu and select "Dark mode"
    const addBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Add to"));
    expect(addBtn).toBeDefined();
    act(() => {
      addBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const darkModeItem = [...document.body.querySelectorAll('[role="menuitem"]')].find((el) =>
      el.textContent?.includes("Dark mode"),
    ) as HTMLElement | undefined;
    expect(darkModeItem).toBeDefined();
    await act(async () => {
      darkModeItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(setIssueFeature).toHaveBeenCalledWith("req-1", "f-low");
    // Zero extra issue fetches!
    expect(listIssuesPage).toHaveBeenCalledTimes(1);
    expect(listIssues).not.toHaveBeenCalled();

    // Waiting item removed and count decremented
    expect(host.textContent).not.toContain("Please add dark mode");
    expect(host.textContent).toContain("Support keyboard shortcuts");
    expect(host.textContent).toContain("Waiting to be sorted · 1");

    // Target feature incremented to 3 requests and sorted to the top above CSV export (2)
    const featureLinks = [...host.querySelectorAll('a[href^="/projects/p1/features/"]')];
    expect(featureLinks.map((a) => a.getAttribute("href"))).toEqual([
      "/projects/p1/features/f-low",
      "/projects/p1/features/f-high",
    ]);
    expect(featureLinks[0]?.textContent).toContain("3requests");
  });

  it("orders the board as the server will after a request joins a feature, which doesn't touch the feature", async () => {
    vi.spyOn(api, "listFeatures").mockResolvedValue([
      makeFeature({ id: "f-new", title: "CSV export", requestCount: 2, updatedAt: "2026-10-02T00:00:00.000Z" }),
      makeFeature({ id: "f-old", title: "Dark mode", requestCount: 1, updatedAt: "2026-01-01T00:00:00.000Z" }),
    ]);
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({
      issues: [makeSummary({ id: "req-1", text: "Please add dark mode" })],
      next: null,
      total: 1,
    });
    vi.spyOn(api, "setIssueFeature").mockResolvedValue({} as Issue);

    const host = mountFeatures();
    await flush();
    const addBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Add to"));
    act(() => {
      addBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const item = [...document.body.querySelectorAll('[role="menuitem"]')].find((el) =>
      el.textContent?.includes("Dark mode"),
    );
    act(() => {
      item?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();

    // Two requests each now, and CSV export is still the one touched last.
    const rows = [...host.querySelectorAll('a[href^="/projects/p1/features/"]')];
    expect(rows.map((a) => a.getAttribute("href"))).toEqual([
      "/projects/p1/features/f-new",
      "/projects/p1/features/f-old",
    ]);
    expect(rows[1]?.textContent).toContain("2requests");
  });

  it("keeps the waiting request in place and shows an error banner when setIssueFeature fails", async () => {
    const feature = makeFeature({ id: "f1", title: "Dark mode", requestCount: 1 });
    const req1 = makeSummary({ id: "req-1", text: "Please add dark mode" });

    vi.spyOn(api, "listFeatures").mockResolvedValue([feature]);
    const listIssuesPage = vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [req1], next: null, total: 1 });
    vi.spyOn(api, "setIssueFeature").mockRejectedValue(new Error("Network error"));

    const host = mountFeatures();
    await flush();

    const addBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Add to"));
    act(() => {
      addBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const item = [...document.body.querySelectorAll('[role="menuitem"]')].find((el) =>
      el.textContent?.includes("Dark mode"),
    ) as HTMLElement | undefined;
    await act(async () => {
      item?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(listIssuesPage).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Please add dark mode");
    expect(host.textContent).toContain("Waiting to be sorted · 1");
    expect(host.textContent).toContain("Network error");
  });
});
