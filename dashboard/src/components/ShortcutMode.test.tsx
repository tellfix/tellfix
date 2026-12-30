import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import type { BackendModule, Issue, Project } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let enabledModules = new Set<BackendModule>(["triage", "billing", "tokens"]);
const listProjectsMock = vi.fn<() => Promise<Project[]>>();
const listIssuesMock = vi.fn<() => Promise<Issue[]>>();
const getIssueMock = vi.fn<() => Promise<Issue>>();
const getEventsMock = vi.fn<() => Promise<[]>>();
const updateIssueMock = vi.fn<() => Promise<Issue>>();

vi.mock("@hono/auth-js/react", () => ({
  authConfigManager: { setConfig: vi.fn() },
  useSession: () => ({ data: { user: { email: "alex@team.dev", name: "Alex" } } }),
}));

vi.mock("../lib/modules", () => ({
  useModules: () => ({
    has: (m: BackendModule) => enabledModules.has(m),
    loaded: true,
    modules: enabledModules,
  }),
}));

vi.mock("../lib/logout", () => ({
  logout: vi.fn(),
}));

vi.mock("../lib/api", () => ({
  api: {
    listProjects: () => listProjectsMock(),
    // ProjectLayout's trial card: never answers here.
    getBillingState: () => new Promise(() => {}),
    listIssuesPage: async () => {
      const issues = await listIssuesMock();
      return { issues, next: null, total: issues.length };
    },
    issueCounts: async () => {
      const byStatus = { new: 0, open: 0, in_progress: 0, resolved: 0, closed: 0 };
      for (const issue of await listIssuesMock()) byStatus[issue.status] += 1;
      return { byStatus, total: Object.values(byStatus).reduce((a, b) => a + b, 0) };
    },
    listProjectTags: () => Promise.resolve([]),
    listMembers: () => Promise.resolve([]),
    getIssue: () => getIssueMock(),
    getIssueActivity: () => getEventsMock(),
    getSimilarIssues: () => Promise.resolve([]),
    listMergedIssues: () => Promise.resolve([]),
    listDeliveries: () => Promise.resolve([]),
    triageIssue: (...args: unknown[]) => updateIssueMock(...(args as [])),
  },
  isAuthRedirect: () => false,
}));

import { getShortcutMode, setShortcutMode, SHORTCUT_MODE_KEY } from "../lib/keys";
import type { ProjectOutletContext } from "../lib/useProject";
import { Reports } from "../pages/Reports";
import { IssueDetailPane } from "./IssueDetailPane";
import { ProjectLayout } from "./ProjectLayout";
import { StatusMenu } from "./TriageControls";
import { Tip, TooltipProvider } from "./ui/tooltip";
import { UserMenu } from "./UserMenu";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const project: Project = {
  id: "proj_1",
  name: "Tellfix",
  key: "pk_live_1",
  allowedOrigins: [],
  allowedApps: [],
  team: { id: "team_1", name: "Core", role: "owner" },
  createdAt: "2026-01-01T00:00:00Z",
  aiKey: false,
  emailCapture: "off",
  nameCapture: false,
  sendReceiptEmail: false,
  sendResolutionEmail: false,
  replyToEmail: null,
  teamAlertEmails: [],
  portalEnabled: false,
  portalSlug: null,
  portalShowDeclined: false,
  portalAllowSubmissions: false,
  portalAllowComments: false,
  issueCount: 2,
  featureRequestCount: 0,
  showFixedNotice: false,
  resolutionMessage: null,
};

function makeIssue(id: string, status: Issue["status"] = "new"): Issue {
  return {
    id,
    projectId: "proj_1",
    createdAt: "2026-07-01T00:00:00.000Z",
    status,
    priority: "medium",
    kind: "bug",
    text: `Issue ${id}`,
    metadata: {
      url: `https://app.example.com/${id}`,
      title: `Page ${id}`,
      viewport: { width: 1280, height: 720 },
      devicePixelRatio: 2,
      userAgent: "test",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: [],
    },
  };
}

const roots: Root[] = [];

beforeEach(() => {
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
  enabledModules = new Set<BackendModule>(["triage", "billing", "tokens"]);
  setShortcutMode("single");
  localStorage.clear();
  listProjectsMock.mockReset().mockResolvedValue([project]);
  listIssuesMock.mockReset().mockResolvedValue([makeIssue("iss_1"), makeIssue("iss_2")]);
  getIssueMock.mockReset().mockResolvedValue(makeIssue("iss_1"));
  getEventsMock.mockReset().mockResolvedValue([]);
  updateIssueMock.mockReset().mockImplementation(() => Promise.resolve(makeIssue("iss_1", "open")));
});

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  setShortcutMode("single");
  localStorage.clear();
  document.body.innerHTML = "";
});

function mount(node: React.ReactNode) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(node);
  });
  return host;
}

describe("dashboard shortcut mode controls", () => {
  it("changes and persists shortcut mode from UserMenu", async () => {
    const host = mount(createElement(MemoryRouter, null, createElement(UserMenu)));
    const trigger = host.querySelector<HTMLButtonElement>('button[data-slot="dropdown-menu-trigger"]');
    expect(trigger).toBeTruthy();

    await act(async () => {
      trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    const radios = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(radios.map((el) => el.textContent?.trim())).toEqual(["Single keys", "Alt + key", "Off"]);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");

    await act(async () => {
      radios[2]?.click();
    });
    expect(getShortcutMode()).toBe("off");
    expect(localStorage.getItem(SHORTCUT_MODE_KEY)).toBe("off");

    // Reopen and switch to Alt + key
    await act(async () => {
      trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const radios2 = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(radios2[2]?.getAttribute("aria-checked")).toBe("true");
    await act(async () => {
      radios2[1]?.click();
    });
    expect(getShortcutMode()).toBe("alt");
    expect(localStorage.getItem(SHORTCUT_MODE_KEY)).toBe("alt");
  });

  it("exposes shortcut mode control in ProjectLayout mobile header", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={["/projects/proj_1"]}>
          <Routes>
            <Route path="/projects/:projectId" element={<ProjectLayout />}>
              <Route index element={<div>Reports</div>} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });

    const mobileHeader = host.querySelector("header");
    const trigger = mobileHeader?.querySelector<HTMLButtonElement>('button[aria-label="Account menu"]');
    expect(trigger).toBeTruthy();

    await act(async () => {
      trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const offItem = [...document.body.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find(
      (el) => el.textContent?.trim() === "Off",
    );
    await act(async () => {
      offItem?.click();
    });

    expect(getShortcutMode()).toBe("off");
    expect(localStorage.getItem(SHORTCUT_MODE_KEY)).toBe("off");
  });
});

describe("dashboard shortcut gating and hint synchronization", () => {
  it("gates Reports shortcuts (/, j, k, x) and updates search hint & aria-keyshortcuts", async () => {
    const outletCtx: ProjectOutletContext = {
      project,
      projects: [project],
      setProject: vi.fn(),
      removeProject: vi.fn(),
      setTeamName: vi.fn(),
    };

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    await act(async () => {
      root.render(
        <TooltipProvider>
          <MemoryRouter initialEntries={["/projects/proj_1"]}>
            <Routes>
              <Route element={<Outlet context={outletCtx} />}>
                <Route path="/projects/:projectId" element={<Reports />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </TooltipProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const searchInput = host.querySelector<HTMLInputElement>('input[aria-label="Search reports"]');
    expect(searchInput?.getAttribute("aria-keyshortcuts")).toBe("/");
    expect(host.querySelector("kbd")?.textContent).toBe("/");

    // Switch to off: hints hide, aria-keyshortcuts removed, /, j, k, x do nothing
    act(() => setShortcutMode("off"));
    expect(searchInput?.getAttribute("aria-keyshortcuts")).toBeNull();
    expect(host.querySelector("kbd")).toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).not.toBe(searchInput);
    expect(document.activeElement?.matches("a[data-row]")).toBeFalsy();

    // Switch to alt: hints show Alt+/, Alt+/ focuses search, Alt+j focuses row, Alt+x checks it
    act(() => setShortcutMode("alt"));
    expect(searchInput?.getAttribute("aria-keyshortcuts")).toBe("Alt+/");
    expect(host.querySelector("kbd")?.textContent).toBe("Alt+/");

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true, cancelable: true }));
    });
    expect(document.activeElement?.matches("a[data-row]")).toBeFalsy();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", altKey: true, bubbles: true, cancelable: true }));
    });
    expect(document.activeElement?.matches("a[data-row]")).toBe(true);

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "x", altKey: true, bubbles: true, cancelable: true }));
    });
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox?.checked).toBe(true);

    // Escape isn't a character key: it clears the ticks in every mode
    const escape = () =>
      act(() => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
    escape();
    expect(checkbox?.checked).toBe(false);
    act(() => setShortcutMode("off"));
    act(() => checkbox?.click());
    expect(checkbox?.checked).toBe(true);
    escape();
    expect(checkbox?.checked).toBe(false);
    act(() => setShortcutMode("alt"));

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "/", altKey: true, bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(searchInput);
  });

  it("gates IssueDetailPane quick triage (a, e) and synchronizes Accept/Resolve hints", async () => {
    const outletCtx: ProjectOutletContext = {
      project,
      projects: [project],
      setProject: vi.fn(),
      removeProject: vi.fn(),
      setTeamName: vi.fn(),
    };

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    await act(async () => {
      root.render(
        <TooltipProvider>
          <MemoryRouter initialEntries={["/projects/proj_1/issues/iss_1"]}>
            <Routes>
              <Route element={<Outlet context={outletCtx} />}>
                <Route
                  path="/projects/:projectId/issues/:issueId"
                  element={<IssueDetailPane issueId="iss_1" projectId="proj_1" />}
                />
              </Route>
            </Routes>
          </MemoryRouter>
        </TooltipProvider>,
      );
    });
    await act(async () => {
      await Promise.resolve();
    });

    const acceptBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Accept"));
    const resolveBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Resolve"));
    expect(acceptBtn?.getAttribute("aria-keyshortcuts")).toBe("A");
    expect(resolveBtn?.getAttribute("aria-keyshortcuts")).toBe("E");
    expect(acceptBtn?.querySelector("kbd")?.textContent).toBe("A");
    expect(resolveBtn?.querySelector("kbd")?.textContent).toBe("E");

    // In off mode, a and e do nothing and hints are hidden
    act(() => setShortcutMode("off"));
    expect(acceptBtn?.getAttribute("aria-keyshortcuts")).toBeNull();
    expect(acceptBtn?.querySelector("kbd")).toBeNull();
    expect(resolveBtn?.querySelector("kbd")).toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "e", bubbles: true, cancelable: true }));
    });
    expect(updateIssueMock).not.toHaveBeenCalled();

    // In alt mode, hints show Alt+A / Alt+E; unmodified a does nothing, Alt+A triggers triage
    act(() => setShortcutMode("alt"));
    expect(acceptBtn?.getAttribute("aria-keyshortcuts")).toBe("Alt+A");
    expect(acceptBtn?.querySelector("kbd")?.textContent).toBe("Alt+A");
    expect(resolveBtn?.querySelector("kbd")?.textContent).toBe("Alt+E");

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }));
    });
    expect(updateIssueMock).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", altKey: true, bubbles: true, cancelable: true }));
    });
    expect(updateIssueMock).toHaveBeenCalledTimes(1);
  });

  it("gates StatusMenu s shortcut while keeping focus-scoped menu digits 1-9 working in off mode", async () => {
    const onChange = vi.fn();
    const host = mount(
      <TooltipProvider>
        <StatusMenu status="new" onChange={onChange} shortcut="s" />
      </TooltipProvider>,
    );

    const trigger = host.querySelector<HTMLButtonElement>("button");
    expect(trigger?.getAttribute("aria-keyshortcuts")).toBe("S");

    act(() => setShortcutMode("off"));
    expect(trigger?.getAttribute("aria-keyshortcuts")).toBeNull();

    // Pressing s does not open menu in off mode
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[role="menu"]')).toBeNull();

    // Opening the menu directly still lets focus-scoped digit 2 pick the second item
    await act(async () => {
      trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const menu = document.body.querySelector<HTMLElement>('[role="menu"]');
    expect(menu).toBeTruthy();

    await act(async () => {
      menu?.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true, cancelable: true }));
    });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("formats single-character keys in Tip while leaving Esc unchanged", () => {
    mount(
      <TooltipProvider>
        <Tip label="Next report" keys="J" open>
          <button type="button">Next</button>
        </Tip>
        <Tip label="Close" keys="Esc" open>
          <button type="button">Close</button>
        </Tip>
      </TooltipProvider>,
    );

    const kbds = () => [...document.body.querySelectorAll('[role="tooltip"] kbd')].map((el) => el.textContent);
    expect(kbds()).toEqual(["J", "Esc"]);

    act(() => setShortcutMode("alt"));
    expect(kbds()).toEqual(["Alt+J", "Esc"]);

    act(() => setShortcutMode("off"));
    expect(kbds()).toEqual(["Esc"]);
  });
});
