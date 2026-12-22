import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, Outlet, RouterProvider } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Feature, FeatureDetail, Project } from "@tellfix/shared";

import { api } from "../lib/api";
import { ALL_MODULES, ModulesContext } from "../lib/modules";
import type { ProjectOutletContext } from "../lib/useProject";
import { FeaturePage } from "./Feature";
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
    team: { id: "t1", name: "Core", role: "owner" },
    createdAt: "2026-07-01T00:00:00.000Z",
  };
}

function makeFeature(over: Partial<Feature> & { id: string; title: string }): Feature {
  return {
    projectId: "p1",
    status: "planned",
    requestCount: 3,
    createdAt: "2026-07-01T00:00:00.000Z",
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
    vi.spyOn(api, "listIssues").mockResolvedValue([]);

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
    vi.spyOn(api, "listIssues").mockResolvedValue([]);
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

  it("restores the filtered board URL via the in-app Features back link and keeps a zero-count selected pill visible", async () => {
    const planned = makeFeature({ id: "f1", title: "Export CSV", status: "planned" });
    const shipped = makeFeature({ id: "f2", title: "Dark mode", status: "shipped" });
    const listFeatures = vi
      .spyOn(api, "listFeatures")
      .mockResolvedValueOnce([planned, shipped])
      .mockResolvedValueOnce([planned, shipped])
      // After navigating back, imagine Dark mode was moved to planned so 0 shipped remain
      .mockResolvedValueOnce([planned, { ...shipped, status: "planned" }]);
    vi.spyOn(api, "listIssues").mockResolvedValue([]);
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
    vi.spyOn(api, "listIssues").mockResolvedValue([]);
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
