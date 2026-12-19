import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, Project } from "@tellfix/shared";

import { TooltipProvider } from "../components/ui/tooltip";
import { api } from "../lib/api";
import * as issueLib from "../lib/issue";
import { ALL_MODULES, ModulesContext } from "../lib/modules";
import type { ProjectOutletContext } from "../lib/useProject";
import * as utils from "../lib/utils";
import { Reports } from "./Reports";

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

async function mountReports(issues: Issue[], project: Project | null = makeProject()) {
  vi.spyOn(api, "listIssues").mockResolvedValue(issues);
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

  return { host };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("Reports", () => {
  it("computes single-pass triage tab and filter counts and updates immediately after bulk triage", async () => {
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

    const { host } = await mountReports(issues);

    // Default tab is Inbox (1 item: iss_0)
    const buttons = [...host.querySelectorAll("button")];
    const inboxTab = buttons.find((b) => b.textContent.startsWith("Inbox"));
    const openTab = buttons.find((b) => b.textContent.startsWith("Open"));
    const doneTab = buttons.find((b) => b.textContent.startsWith("Done"));
    const allTab = buttons.find((b) => b.getAttribute("aria-pressed") !== null && b.textContent.startsWith("All"));

    expect(inboxTab?.textContent).toContain("1");
    expect(openTab?.textContent).toContain("1");
    expect(doneTab?.textContent).toContain("1");
    expect(allTab?.textContent).toContain("3");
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

    // After bulk update, Inbox has 0 and Done has 2
    const updatedButtons = [...host.querySelectorAll("button")];
    const updatedInbox = updatedButtons.find((b) => b.textContent.startsWith("Inbox"));
    const updatedDone = updatedButtons.find((b) => b.textContent.startsWith("Done"));
    expect(updatedInbox?.textContent).toContain("0");
    expect(updatedDone?.textContent).toContain("2");
  });

  it("skips untouched row renders and avoids URL parsing on checkbox toggles and search across 1,000 issues", async () => {
    const issues = Array.from({ length: 1000 }, (_, i) => makeIssue(i));
    const timeAgoSpy = vi.spyOn(utils, "timeAgo");
    const cnSpy = vi.spyOn(utils, "cn");
    const pageLabelSpy = vi.spyOn(issueLib, "pageLabel");
    const pagePathSpy = vi.spyOn(issueLib, "pagePath");

    const { host } = await mountReports(issues);
    expect(host.querySelectorAll("li[data-issue]").length).toBe(1000);
    expect(timeAgoSpy).toHaveBeenCalledTimes(1000);

    const checkboxes = host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
    expect(checkboxes.length).toBe(1000);

    // First toggle (0 -> 1): anySelected flips false -> true so ReportListItem updates
    // checkbox visibility class, while memoized ReportRow skips all 1,000 rows.
    timeAgoSpy.mockClear();
    pageLabelSpy.mockClear();
    pagePathSpy.mockClear();
    act(() => {
      checkboxes[0]!.click();
    });
    expect(timeAgoSpy).toHaveBeenCalledTimes(0);
    expect(pageLabelSpy).toHaveBeenCalledTimes(0);
    expect(pagePathSpy).toHaveBeenCalledTimes(0);

    // Second toggle (1 -> 2): anySelected stays true, so 999 untouched ReportListItems
    // and all 1,000 ReportRows skip re-rendering.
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
    // Only the 1 toggled ReportListItem (2 cn calls) plus top-level Reports controls
    expect(cnSpy.mock.calls.length).toBeLessThan(50);

    // Search keystrokes use precomputed searchHaystack without calling pageLabel/pagePath.
    const search = host.querySelector<HTMLInputElement>('input[aria-label="Search reports"]')!;
    pageLabelSpy.mockClear();
    pagePathSpy.mockClear();
    for (const q of ["report 99", "report 999"]) {
      act(() => {
        setInputValue(search, q);
      });
    }
    expect(host.querySelectorAll("li[data-issue]").length).toBe(1);
    expect(pageLabelSpy).toHaveBeenCalledTimes(0);
    expect(pagePathSpy).toHaveBeenCalledTimes(0);
  }, 30_000);

  it("renders assignee initials and tag chips and filters by assignee and tag", async () => {
    Element.prototype.scrollIntoView = () => {};
    const members = [
      { userId: "u1", email: "ada@acme.dev", name: "Ada Lin", image: null, role: "owner" as const, joinedAt: "2026-07-01T00:00:00.000Z" },
      { userId: "u2", email: "ben@acme.dev", name: "Ben Park", image: null, role: "member" as const, joinedAt: "2026-07-01T00:00:00.000Z" },
    ];
    vi.spyOn(api, "listMembers").mockResolvedValue(members);

    const issues = [
      makeIssue(0, { status: "new", assigneeId: "u1", tags: ["checkout", "payments"] }),
      makeIssue(1, { status: "new", assigneeId: "u2", tags: ["billing"] }),
      makeIssue(2, { status: "new", assigneeId: undefined, tags: ["checkout"] }),
    ];

    const { host } = await mountReports(issues);
    // Allow listMembers promise to settle
    await act(async () => {
      await Promise.resolve();
    });

    expect(host.querySelectorAll("li[data-issue]").length).toBe(3);
    // Row 0 displays Ada's initials ("AL") and tag chips ("checkout", "payments")
    const row0 = host.querySelector('li[data-issue="iss_0"]')!;
    expect(row0.textContent).toContain("AL");
    expect(row0.textContent).toContain("checkout");
    expect(row0.textContent).toContain("payments");

    // Filter by Assignee -> Ada Lin
    const assigneeSelect = host.querySelector<HTMLButtonElement>('button[aria-label="Filter by assignee"]')!;
    expect(assigneeSelect).toBeTruthy();
    act(() => {
      assigneeSelect.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const adaOption = [...document.querySelectorAll('[role="option"]')].find((el) =>
      el.textContent?.includes("Ada Lin"),
    );
    expect(adaOption).toBeDefined();
    act(() => {
      adaOption!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(host.querySelectorAll("li[data-issue]").length).toBe(1);
    expect(host.querySelector('li[data-issue="iss_0"]')).toBeTruthy();

    // Reset Assignee -> All, then filter by Tag -> checkout (matches iss_0 and iss_2)
    act(() => {
      assigneeSelect.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const allAssignee = [...document.querySelectorAll('[role="option"]')].find((el) => el.textContent === "All");
    act(() => {
      allAssignee!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(host.querySelectorAll("li[data-issue]").length).toBe(3);

    const tagSelect = host.querySelector<HTMLButtonElement>('button[aria-label="Filter by tag"]')!;
    expect(tagSelect).toBeTruthy();
    act(() => {
      tagSelect.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const checkoutOption = [...document.querySelectorAll('[role="option"]')].find(
      (el) => el.textContent === "checkout",
    );
    expect(checkoutOption).toBeDefined();
    act(() => {
      checkoutOption!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(host.querySelectorAll("li[data-issue]").length).toBe(2);
    expect(host.querySelector('li[data-issue="iss_0"]')).toBeTruthy();
    expect(host.querySelector('li[data-issue="iss_2"]')).toBeTruthy();
  });
});
