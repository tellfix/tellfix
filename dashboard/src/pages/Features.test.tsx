import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Feature, Project } from "@tellfix/shared";

import { api } from "../lib/api";
import * as csvDownload from "../lib/csv-download";
import type { ProjectOutletContext } from "../lib/useProject";
import { FeaturePage } from "./Feature";
import { Features } from "./Features";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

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
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => {
    root?.render(
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route element={<Outlet context={context} />}>
            <Route path="/projects/:projectId/features" element={<Features />} />
            <Route path="/projects/:projectId/features/:featureId" element={<FeaturePage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
  });
  return host;
}

describe("Features and the public portal", () => {
  it("shows nothing of the portal while it is off, even with a slug saved", async () => {
    const host = await board({ ...PROJECT, portalSlug: "web-app" });
    expect(host.textContent).toContain("Dark mode");
    expect(host.textContent).not.toMatch(/Private|Public/);
    expect(host.querySelector('a[href^="/p/"]')).toBeNull();
  });

  it("links to the portal and publishes a feature from its row while it is on", async () => {
    const update = vi.spyOn(api, "updateFeature").mockResolvedValue({ ...FEATURE, isPublic: true });
    const host = await board({ ...PROJECT, portalEnabled: true, portalSlug: "web-app" });
    expect(host.querySelector('a[href="/p/web-app/features"]')).not.toBeNull();
    const toggle = host.querySelector<HTMLButtonElement>('button[aria-label="Publish Dark mode on portal"]');
    expect(toggle?.textContent).toBe("Private");
    await act(async () => toggle?.click());
    expect(update).toHaveBeenCalledWith("f1", { isPublic: true });
    // the row says so from the answer, without reading the board again
    expect(host.querySelector('button[aria-label="Hide Dark mode from portal"]')?.textContent).toBe("Public");
    expect(api.listFeatures).toHaveBeenCalledTimes(1);
    expect(api.listIssuesPage).toHaveBeenCalledTimes(1);
  });

  it("offers publishing to admins and owners only, on the list and on the feature", async () => {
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
          unmount();
          host.remove();
        }
      }
    }
  });
});

describe("Features CSV export", () => {
  it("downloads feature requests CSV when Export requests is clicked", async () => {
    const blob = new Blob(["\uFEFFid,title\r\nf1,Dark mode\r\n"], { type: "text/csv" });
    const exportSpy = vi.spyOn(api, "exportIssuesCsv").mockResolvedValue({
      blob,
      filename: "web-app-issues-2026-07-04.csv",
    });
    const downloadSpy = vi.spyOn(csvDownload, "triggerCsvDownload").mockImplementation(() => {});

    const host = await board(PROJECT);

    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Export requests"));
    expect(btn).toBeTruthy();

    await act(async () => {
      btn?.click();
      await Promise.resolve();
    });

    expect(exportSpy).toHaveBeenCalledWith(PROJECT.id, { kind: "feature" });
    expect(downloadSpy).toHaveBeenCalledWith(blob, "web-app-issues-2026-07-04.csv");
  });

  it("shows an inline error banner without navigating away when export fails", async () => {
    vi.spyOn(api, "exportIssuesCsv").mockRejectedValue(new Error("Export timed out"));

    const host = await board(PROJECT);

    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Export requests"));
    await act(async () => {
      btn?.click();
      await Promise.resolve();
    });

    expect(host.textContent).toContain("Export timed out");
  });
});
