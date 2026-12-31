import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, MemoryRouter, Outlet, Route, RouterProvider, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { Feature, FeatureDetail, Project } from "@tellfix/shared";

import { api } from "../lib/api";
import * as csvDownload from "../lib/csv-download";
import { ALL_MODULES, ModulesContext } from "../lib/modules";
import type { ProjectOutletContext } from "../lib/useProject";
import { FeaturePage } from "./Feature";
import { Features } from "./Features";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TEST_MODULES = new Set(ALL_MODULES);
const roots: Root[] = [];

const PROJECT: Project = {
  id: "p1",
  name: "Web App",
  key: "pk_p1",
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
  team: { id: "t1", name: "Core", role: "owner" },
  createdAt: "2026-07-01T00:00:00.000Z",
};

const FEATURE: Feature = {
  id: "f1",
  projectId: "p1",
  title: "Dark mode",
  status: "planned",
  isPublic: false,
  requestCount: 2,
  voteCount: 0,
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
};

let root: Root | null = null;

function unmount() {
  act(() => root?.unmount());
  root = null;
}

afterEach(() => {
  unmount();
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function makeProject(id = "p1", name = "Web App"): Project {
  return {
    ...PROJECT,
    id,
    name,
    key: `pk_${id}`,
  };
}

function makeFeature(over: Partial<Feature> & { id: string; title: string }): Feature {
  return {
    ...FEATURE,
    requestCount: 3,
    updatedAt: "2026-07-02T00:00:00.000Z",
    ...over,
  };
}

function makeDetail(f: Feature): FeatureDetail {
  return { ...f, requests: [] };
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

async function board(project: Project, { feature = FEATURE, path = "/projects/p1/features" } = {}) {
  vi.spyOn(api, "listFeatures").mockResolvedValue([feature]);
  vi.spyOn(api, "getFeature").mockResolvedValue({ ...feature, requests: [] });
  vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [], next: null, total: 0 });
  const context: ProjectOutletContext = {
    project,
    projects: [project],
    setProject: vi.fn(),
    removeProject: vi.fn(),
    setTeamName: vi.fn(),
  };
  const router = createMemoryRouter(
    [
      {
        element: <Outlet context={context} />,
        children: [
          { path: "/projects/:projectId/features", element: <Features /> },
          { path: "/projects/:projectId/features/:featureId", element: <FeaturePage /> },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => {
    root?.render(<RouterProvider router={router} />);
  });
  return host;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function mountApp(initialEntries: Array<string | { pathname: string; search?: string; state?: unknown }>) {
  const project = makeProject();
  const router = createMemoryRouter(
    [
      {
        element: <ProjectOutletProvider project={project} />,
        children: [
          { path: "/projects/:projectId/features", element: <Features /> },
          { path: "/projects/:projectId/features/:featureId", element: <FeaturePage /> },
          { path: "/projects/:projectId/issues/:issueId", element: <p>A report</p> },
        ],
      },
    ],
    { initialEntries },
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(
      <ModulesContext value={TEST_MODULES}>
        <RouterProvider router={router} />
      </ModulesContext>,
    );
  });
  return { host, router };
}

function findPill(host: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll<HTMLButtonElement>('[data-slot="filter-toggle-item"]')].find((b) =>
    b.textContent?.trim().startsWith(label),
  );
}

function clickElement(el: HTMLElement | null | undefined) {
  expect(el).toBeDefined();
  act(() => {
    el?.click();
  });
}

describe("Features status filter URL persistence", () => {
  it("restores valid status query params on reload and falls back to open for invalid values", async () => {
    const planned = makeFeature({ id: "f1", title: "Export CSV", status: "planned" });
    const shipped = makeFeature({ id: "f2", title: "Dark mode", status: "shipped" });
    vi.spyOn(api, "listFeatures").mockResolvedValue([planned, shipped]);
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [], next: null, total: 0 });

    const { host } = mountApp(["/projects/p1/features?status=shipped"]);
    await flush();

    expect(findPill(host, "Shipped")?.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).toContain("Dark mode");
    expect(host.textContent).not.toContain("Export CSV");

    const invalid = mountApp(["/projects/p1/features?status=not_a_status"]);
    await flush();

    expect(findPill(invalid.host, "Open")?.getAttribute("aria-pressed")).toBe("true");
    expect(invalid.host.textContent).toContain("Export CSV");
    expect(invalid.host.textContent).not.toContain("Dark mode");
  });

  it("updates ?status= with replace: true, omits it for open, and restores on Browser Back", async () => {
    const planned = makeFeature({ id: "f1", title: "Export CSV", status: "planned" });
    const shipped = makeFeature({ id: "f2", title: "Dark mode", status: "shipped" });
    vi.spyOn(api, "listFeatures").mockResolvedValue([planned, shipped]);
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [], next: null, total: 0 });
    vi.spyOn(api, "getFeature").mockResolvedValue(makeDetail(shipped));

    const { host, router } = mountApp(["/projects/p1/features"]);
    await flush();

    expect(router.state.location.search).toBe("");
    expect(findPill(host, "Open")?.getAttribute("aria-pressed")).toBe("true");

    clickElement(findPill(host, "All"));
    expect(router.state.location.search).toBe("?status=all");

    clickElement(findPill(host, "Shipped"));
    expect(router.state.location.search).toBe("?status=shipped");
    expect(host.textContent).toContain("Dark mode");
    expect(host.textContent).not.toContain("Export CSV");

    // Open the shipped feature row
    const rowLink = [...host.querySelectorAll<HTMLAnchorElement>("a")].find((a) =>
      a.textContent?.includes("Dark mode"),
    );
    clickElement(rowLink);
    await flush();

    expect(router.state.location.pathname).toBe("/projects/p1/features/f2");

    // Browser Back returns directly to ?status=shipped in a single step
    await act(async () => {
      await router.navigate(-1);
    });
    await flush();

    expect(router.state.location.pathname).toBe("/projects/p1/features");
    expect(router.state.location.search).toBe("?status=shipped");
    expect(findPill(host, "Shipped")?.getAttribute("aria-pressed")).toBe("true");

    // Switching back to Open removes ?status= from the URL
    clickElement(findPill(host, "Open"));
    expect(router.state.location.search).toBe("");
    expect(findPill(host, "Open")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("leaves the board in one Back, however many filters were picked", async () => {
    vi.spyOn(api, "listFeatures").mockResolvedValue([makeFeature({ id: "f1", title: "Dark mode", status: "shipped" })]);
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [], next: null, total: 0 });
    vi.spyOn(api, "getFeature").mockResolvedValue(makeDetail(FEATURE));
    const { host, router } = mountApp(["/projects/p1/features/f9", "/projects/p1/features"]);
    await flush();

    clickElement(findPill(host, "All"));
    clickElement(findPill(host, "Shipped"));
    expect(router.state.location.search).toBe("?status=shipped");

    await act(async () => {
      await router.navigate(-1);
    });
    expect(router.state.location.pathname).toBe("/projects/p1/features/f9");
  });

  it("hands the filtered board's URL to a new feature and to a waiting request", async () => {
    vi.spyOn(api, "listFeatures").mockResolvedValue([]);
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({
      issues: [
        {
          id: "w1",
          projectId: "p1",
          createdAt: "2026-07-01T00:00:00.000Z",
          status: "new",
          priority: "none",
          kind: "feature",
          text: "Please add tags",
          consoleErrorCount: 0,
          metadata: { url: "https://app.example.com/", title: "App" },
        },
      ],
      next: null,
      total: 1,
    });
    const created = makeFeature({ id: "f9", title: "Please add tags" });
    vi.spyOn(api, "createFeature").mockResolvedValue(created);
    vi.spyOn(api, "getFeature").mockResolvedValue(makeDetail(created));
    const { host, router } = mountApp(["/projects/p1/features?status=all"]);
    await flush();

    clickElement(host.querySelector<HTMLAnchorElement>('a[href="/projects/p1/issues/w1"]'));
    expect(router.state.location.state).toEqual({ back: "/projects/p1/features?status=all" });

    await act(async () => {
      await router.navigate(-1);
    });
    await flush();
    clickElement([...host.querySelectorAll("button")].findLast((b) => b.textContent?.trim() === "New feature"));
    await flush();
    expect(router.state.location.pathname).toBe("/projects/p1/features/f9");
    const back = [...host.querySelectorAll("a")].find((a) => a.textContent?.includes("Features"));
    expect(back?.getAttribute("href")).toBe("/projects/p1/features?status=all");
  });

  it("restores the filtered board URL via the in-app Features back link and keeps a zero-count selected pill visible", async () => {
    const planned = makeFeature({ id: "f1", title: "Export CSV", status: "planned" });
    const shipped = makeFeature({ id: "f2", title: "Dark mode", status: "shipped" });
    const listFeatures = vi
      .spyOn(api, "listFeatures")
      .mockResolvedValueOnce([planned, shipped])
      .mockResolvedValueOnce([planned, shipped])
      // After navigating back, imagine Dark mode was moved to planned so 0 shipped remain
      .mockResolvedValueOnce([planned, { ...shipped, status: "planned" }]);
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [], next: null, total: 0 });
    vi.spyOn(api, "getFeature").mockResolvedValue(makeDetail(shipped));

    const { host, router } = mountApp(["/projects/p1/features?status=shipped"]);
    await flush();

    const rowLink = [...host.querySelectorAll<HTMLAnchorElement>("a")].find((a) =>
      a.textContent?.includes("Dark mode"),
    );
    clickElement(rowLink);
    await flush();

    const backLink = [...host.querySelectorAll<HTMLAnchorElement>("a")].find((a) =>
      a.textContent?.includes("Features"),
    );
    expect(backLink?.getAttribute("href")).toBe("/projects/p1/features?status=shipped");
    clickElement(backLink);
    await flush();

    expect(listFeatures).toHaveBeenCalledTimes(3);
    expect(router.state.location.pathname).toBe("/projects/p1/features");
    expect(router.state.location.search).toBe("?status=shipped");
    const shippedPill = findPill(host, "Shipped");
    expect(shippedPill).toBeDefined();
    expect(shippedPill?.getAttribute("aria-pressed")).toBe("true");
    expect(shippedPill?.textContent).toContain("0");
    expect(host.textContent).toContain("No shipped features.");
  });

  it("falls back to /projects/:projectId/features on direct FeaturePage visits or invalid state", async () => {
    const shipped = makeFeature({ id: "f2", title: "Dark mode", status: "shipped" });
    vi.spyOn(api, "getFeature").mockResolvedValue(makeDetail(shipped));
    vi.spyOn(api, "listFeatures").mockResolvedValue([shipped]);

    const direct = mountApp(["/projects/p1/features/f2"]);
    await flush();

    const directBack = [...direct.host.querySelectorAll<HTMLAnchorElement>("a")].find((a) =>
      a.textContent?.includes("Features"),
    );
    expect(directBack?.getAttribute("href")).toBe("/projects/p1/features");

    const crossProject = mountApp([
      { pathname: "/projects/p1/features/f2", state: { back: "/projects/p2/features?status=shipped" } },
    ]);
    await flush();

    const crossBack = [...crossProject.host.querySelectorAll<HTMLAnchorElement>("a")].find((a) =>
      a.textContent?.includes("Features"),
    );
    expect(crossBack?.getAttribute("href")).toBe("/projects/p1/features");
  });

  it("preserves the filtered return URL across delete and merge redirects", async () => {
    const shipped1 = makeFeature({ id: "f1", title: "Dark mode", status: "shipped" });
    const shipped2 = makeFeature({ id: "f2", title: "High contrast", status: "shipped" });
    vi.spyOn(api, "listFeatures").mockResolvedValue([shipped1, shipped2]);
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [], next: null, total: 0 });
    vi.spyOn(api, "getFeature").mockImplementation(async (id) =>
      id === "f1" ? makeDetail(shipped1) : makeDetail(shipped2),
    );
    vi.spyOn(api, "mergeFeature").mockResolvedValue(shipped2);
    vi.spyOn(api, "deleteFeature").mockResolvedValue({ ok: true });

    const { host, router } = mountApp([
      { pathname: "/projects/p1/features/f1", state: { back: "/projects/p1/features?status=shipped" } },
    ]);
    await flush();

    // Merge f1 into f2 via the hidden native select inside the merge form
    const mergeForm = host.querySelector("form");
    const nativeSelect = mergeForm?.querySelector<HTMLSelectElement>("select");
    expect(nativeSelect).not.toBeNull();
    act(() => {
      if (nativeSelect) {
        nativeSelect.value = "f2";
        nativeSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }
    });
    await act(async () => {
      mergeForm?.requestSubmit();
    });
    const confirmMergeBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Merge feature",
    );
    clickElement(confirmMergeBtn);
    await flush();

    expect(router.state.location.pathname).toBe("/projects/p1/features/f2");
    const backAfterMerge = [...host.querySelectorAll<HTMLAnchorElement>("a")].find((a) =>
      a.textContent?.includes("Features"),
    );
    expect(backAfterMerge?.getAttribute("href")).toBe("/projects/p1/features?status=shipped");

    // Delete f2 and verify it redirects back to the filtered board URL
    const deleteBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Delete",
    );
    clickElement(deleteBtn);
    const confirmDeleteBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Delete feature",
    );
    clickElement(confirmDeleteBtn);
    await flush();

    expect(router.state.location.pathname).toBe("/projects/p1/features");
    expect(router.state.location.search).toBe("?status=shipped");
    expect(findPill(host, "Shipped")?.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("Features and the public portal", () => {
  it("lets admins stage public features and links to Settings while the portal is off, with no live portal link", async () => {
    const update = vi.spyOn(api, "updateFeature").mockResolvedValue({ ...FEATURE, isPublic: true });
    const host = await board({ ...PROJECT, portalSlug: "web-app" });
    expect(host.textContent).toContain("Dark mode");
    expect(host.querySelector('a[href^="/p/"]')).toBeNull();
    expect(host.querySelector('a[href="/projects/p1/settings"]')?.textContent).toContain("Portal settings");

    const toggle = host.querySelector<HTMLButtonElement>('button[aria-label="Private: publish Dark mode on portal"]');
    expect(toggle?.textContent).toBe("Private");
    await act(async () => toggle?.click());
    expect(update).toHaveBeenCalledWith("f1", { isPublic: true });
    expect(
      host.querySelector('button[aria-label="Public (portal off): hide Dark mode from portal"]')?.textContent,
    ).toBe("Public (portal off)");
  });

  it("links to the portal and publishes a feature from its row while it is on", async () => {
    const update = vi.spyOn(api, "updateFeature").mockResolvedValue({ ...FEATURE, isPublic: true });
    const host = await board({ ...PROJECT, portalEnabled: true, portalSlug: "web-app" });
    expect(host.querySelector('a[href="/p/web-app/features"]')).not.toBeNull();
    const toggle = host.querySelector<HTMLButtonElement>('button[aria-label="Private: publish Dark mode on portal"]');
    expect(toggle?.textContent?.trim()).toBe("Private");
    expect(toggle?.getAttribute("aria-label")?.startsWith(toggle.textContent?.trim() ?? "")).toBe(true);
    await act(async () => toggle?.click());
    expect(update).toHaveBeenCalledWith("f1", { isPublic: true });
    // the row says so from the answer, without reading the board again
    const publicToggle = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Public: hide Dark mode from portal"]',
    );
    expect(publicToggle?.textContent?.trim()).toBe("Public");
    expect(publicToggle?.getAttribute("aria-label")?.startsWith(publicToggle.textContent?.trim() ?? "")).toBe(true);
    expect(api.listFeatures).toHaveBeenCalledTimes(1);
    expect(api.listIssuesPage).toHaveBeenCalledTimes(1);
  });

  it("offers publishing toggles to admins and owners only, and shows read-only Public status to members", async () => {
    for (const role of ["owner", "admin", "member"] as const) {
      const project = {
        ...PROJECT,
        portalEnabled: true,
        portalSlug: "web-app",
        team: { ...PROJECT.team, role },
      };
      for (const path of ["/projects/p1/features", "/projects/p1/features/f1"]) {
        for (const isPublic of [true, false]) {
          const host = await board(project, { feature: { ...FEATURE, isPublic }, path });
          expect(host.querySelector("h1")).not.toBeNull();
          const toggles = [...host.querySelectorAll("button")].filter((b) => /^(Public|Private)/.test(b.textContent));
          expect(toggles, `${role} ${path}`).toHaveLength(role === "member" ? 0 : 1);
          if (role === "member" && isPublic) {
            expect(host.textContent).toContain("Public");
          }
          unmount();
          host.remove();
        }
      }
    }
  });

  it("hides the Portal settings link from non-admin members when the portal is off", async () => {
    const memberProject = { ...PROJECT, team: { ...PROJECT.team, role: "member" as const } };
    const host = await board(memberProject, { feature: { ...FEATURE, isPublic: false } });
    expect(host.querySelector('a[href="/projects/p1/settings"]')).toBeNull();
  });
});

describe("Features CSV export", () => {
  it("downloads feature requests CSV and shows a completion toast when Export all requests is clicked", async () => {
    const blob = new Blob(["\uFEFFid,title\r\nf1,Dark mode\r\n"], { type: "text/csv" });
    const exportSpy = vi.spyOn(api, "exportIssuesCsv").mockResolvedValue({
      blob,
      filename: "web-app-issues-2026-07-04.csv",
    });
    const downloadSpy = vi.spyOn(csvDownload, "triggerCsvDownload").mockImplementation(() => {});
    const toastSpy = vi.spyOn(toast, "error").mockImplementation(() => "");

    const host = await board(PROJECT);

    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Export all requests"));
    expect(btn).toBeTruthy();
    expect(btn?.getAttribute("title")).toContain("all statuses");

    await act(async () => {
      btn?.click();
      await Promise.resolve();
    });

    expect(exportSpy).toHaveBeenCalledWith(PROJECT.id, { kind: "feature" });
    expect(downloadSpy).toHaveBeenCalledWith(blob, "web-app-issues-2026-07-04.csv");
    expect(toastSpy).not.toHaveBeenCalled();
  });

  it("reports export errors via toast.error instead of an inline StatusBanner", async () => {
    vi.spyOn(api, "exportIssuesCsv").mockRejectedValue(new Error("Export timed out"));
    const toastErrorSpy = vi.spyOn(toast, "error").mockImplementation(() => "");

    const host = await board(PROJECT);

    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Export all requests"));
    await act(async () => {
      btn?.click();
      await Promise.resolve();
    });

    expect(toastErrorSpy).toHaveBeenCalledWith("Couldn't export", { description: "Export timed out" });
    expect(host.textContent).not.toContain("Export timed out");
  });

  it("skips download when the backend returns no matching requests", async () => {
    vi.spyOn(api, "exportIssuesCsv").mockResolvedValue(null);
    const downloadSpy = vi.spyOn(csvDownload, "triggerCsvDownload").mockImplementation(() => {});

    const host = await board(PROJECT);

    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Export all requests"));
    await act(async () => {
      btn?.click();
      await Promise.resolve();
    });

    expect(downloadSpy).not.toHaveBeenCalled();
  });

  it("hides the export button while loading, on load error, and when the board has zero requests", async () => {
    // 1. Loading state
    vi.spyOn(api, "listFeatures").mockReturnValue(new Promise(() => {}));
    vi.spyOn(api, "listIssuesPage").mockReturnValue(new Promise(() => {}));
    const loadingHost = document.body.appendChild(document.createElement("div"));
    const loadingRoot = createRoot(loadingHost);
    roots.push(loadingRoot);
    act(() => {
      loadingRoot.render(
        <ModulesContext value={TEST_MODULES}>
          <MemoryRouter initialEntries={["/projects/p1/features"]}>
            <Routes>
              <Route element={<ProjectOutletProvider project={PROJECT} />}>
                <Route path="/projects/:id/features" element={<Features />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </ModulesContext>,
      );
    });
    expect([...loadingHost.querySelectorAll("button")].find((b) => b.textContent?.includes("Export"))).toBeUndefined();

    // 2. Load error state
    vi.restoreAllMocks();
    vi.spyOn(api, "listFeatures").mockRejectedValue(new Error("Board offline"));
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [], next: null, total: 0 });
    const errorHost = document.body.appendChild(document.createElement("div"));
    const errorRoot = createRoot(errorHost);
    roots.push(errorRoot);
    await act(async () => {
      errorRoot.render(
        <ModulesContext value={TEST_MODULES}>
          <MemoryRouter initialEntries={["/projects/p1/features"]}>
            <Routes>
              <Route element={<ProjectOutletProvider project={PROJECT} />}>
                <Route path="/projects/:id/features" element={<Features />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </ModulesContext>,
      );
      await Promise.resolve();
    });
    expect([...errorHost.querySelectorAll("button")].find((b) => b.textContent?.includes("Export"))).toBeUndefined();

    // 3. Empty board
    vi.restoreAllMocks();
    vi.spyOn(api, "listFeatures").mockResolvedValue([]);
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [], next: null, total: 0 });
    const emptyHost = document.body.appendChild(document.createElement("div"));
    const emptyRoot = createRoot(emptyHost);
    roots.push(emptyRoot);
    await act(async () => {
      emptyRoot.render(
        <ModulesContext value={TEST_MODULES}>
          <MemoryRouter initialEntries={["/projects/p1/features"]}>
            <Routes>
              <Route element={<ProjectOutletProvider project={PROJECT} />}>
                <Route path="/projects/:id/features" element={<Features />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </ModulesContext>,
      );
      await Promise.resolve();
    });
    expect([...emptyHost.querySelectorAll("button")].find((b) => b.textContent?.includes("Export"))).toBeUndefined();

    // 4. Features exist, but every feature has requestCount === 0 and no waiting requests
    vi.restoreAllMocks();
    vi.spyOn(api, "listFeatures").mockResolvedValue([makeFeature({ id: "f1", title: "Idea", requestCount: 0 })]);
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [], next: null, total: 0 });
    const zeroReqHost = document.body.appendChild(document.createElement("div"));
    const zeroReqRoot = createRoot(zeroReqHost);
    roots.push(zeroReqRoot);
    await act(async () => {
      zeroReqRoot.render(
        <ModulesContext value={TEST_MODULES}>
          <MemoryRouter initialEntries={["/projects/p1/features"]}>
            <Routes>
              <Route element={<ProjectOutletProvider project={PROJECT} />}>
                <Route path="/projects/:id/features" element={<Features />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </ModulesContext>,
      );
      await Promise.resolve();
    });
    expect([...zeroReqHost.querySelectorAll("button")].find((b) => b.textContent?.includes("Export"))).toBeUndefined();
  });
});

describe("Features empty filtered state", () => {
  it("renders a reset button when the active status filter matches no features and resets to all", async () => {
    const shipped = makeFeature({ id: "f1", title: "Dark mode", status: "shipped" });
    vi.spyOn(api, "listFeatures").mockResolvedValue([shipped]);
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [], next: null, total: 0 });

    const { host, router } = mountApp(["/projects/p1/features"]);
    await flush();

    expect(findPill(host, "Open")?.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).toContain("No open features.");
    expect(host.textContent).not.toContain("Dark mode");

    const resetBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Show all features",
    );
    expect(resetBtn).toBeDefined();

    clickElement(resetBtn);

    expect(router.state.location.search).toBe("?status=all");
    expect(findPill(host, "All")?.getAttribute("aria-pressed")).toBe("true");
    expect(host.textContent).toContain("Dark mode");
  });
});

describe("Features inline New feature form", () => {
  function headerNewFeatureButton(host: HTMLElement): HTMLButtonElement | undefined {
    return [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === "New feature");
  }

  function setInputValue(input: HTMLInputElement, value: string) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setter?.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }

  it("toggles aria-expanded, dismisses on Cancel click, and returns focus to the header button", async () => {
    const host = await board(PROJECT);
    const trigger = headerNewFeatureButton(host);
    expect(trigger).toBeDefined();
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("form")).toBeNull();

    clickElement(trigger);
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    const form = host.querySelector("form");
    expect(form).not.toBeNull();
    const input = form?.querySelector<HTMLInputElement>("input");
    expect(input).not.toBeNull();
    expect(document.activeElement).toBe(input);

    const cancelBtn = [...(form?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (b) => b.textContent?.trim() === "Cancel",
    );
    expect(cancelBtn).toBeDefined();
    expect(cancelBtn?.type).toBe("button");

    clickElement(cancelBtn);
    expect(host.querySelector("form")).toBeNull();
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("dismisses on Escape key press and returns focus to the header button", async () => {
    const host = await board(PROJECT);
    const trigger = headerNewFeatureButton(host);
    clickElement(trigger);

    const input = host.querySelector<HTMLInputElement>("form input");
    expect(input).not.toBeNull();

    const ev = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => {
      input?.dispatchEvent(ev);
    });

    expect(ev.defaultPrevented).toBe(true);
    expect(host.querySelector("form")).toBeNull();
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("ignores Escape during IME composition (isComposing and keyCode 229)", async () => {
    const host = await board(PROJECT);
    const trigger = headerNewFeatureButton(host);
    clickElement(trigger);

    const input = host.querySelector<HTMLInputElement>("form input");
    expect(input).not.toBeNull();

    const composingEvent = new KeyboardEvent("keydown", {
      key: "Escape",
      isComposing: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      input?.dispatchEvent(composingEvent);
    });
    expect(composingEvent.defaultPrevented).toBe(false);
    expect(host.querySelector("form")).not.toBeNull();
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");

    const safariImeEvent = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(safariImeEvent, "keyCode", { value: 229 });
    act(() => {
      input?.dispatchEvent(safariImeEvent);
    });
    expect(safariImeEvent.defaultPrevented).toBe(false);
    expect(host.querySelector("form")).not.toBeNull();
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
  });

  it("blocks Escape and Cancel dismissal while a create request is in flight and keeps errors visible", async () => {
    let rejectCreate!: (error: Error) => void;
    vi.spyOn(api, "createFeature").mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectCreate = reject;
        }),
    );

    const host = await board(PROJECT);
    const trigger = headerNewFeatureButton(host);
    clickElement(trigger);

    const form = host.querySelector("form");
    const input = form?.querySelector<HTMLInputElement>("input");
    expect(input).not.toBeNull();
    if (input) setInputValue(input, "Invoice export");

    // A browser drops the focus of a field as it is disabled; jsdom keeps it,
    // and won't blur a disabled one, so it goes just before.
    act(() => input?.blur());
    expect(document.activeElement).toBe(document.body);
    await act(async () => {
      form?.requestSubmit();
    });

    const cancelBtn = [...(form?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(
      (b) => b.textContent?.trim() === "Cancel",
    );
    expect(cancelBtn?.disabled).toBe(true);
    expect(trigger?.disabled).toBe(true);

    // Attempt Escape and Cancel while busy
    act(() => {
      form?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      cancelBtn?.click();
    });
    expect(host.querySelector("form")).not.toBeNull();
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");

    // When the request fails, the error stays visible in the open form
    await act(async () => {
      rejectCreate(new Error("Title already taken"));
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Title already taken");
    expect(cancelBtn?.disabled).toBe(false);
    // and the field has the focus again, so Escape reaches the form
    expect(document.activeElement).toBe(input);

    // Now Cancel clears the error, closes the form, and returns focus
    clickElement(cancelBtn);
    expect(host.querySelector("form")).toBeNull();
    expect(host.textContent).not.toContain("Title already taken");
    expect(document.activeElement).toBe(trigger);
  });
});
