import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@tellfix/shared";

import { api } from "../lib/api";
import * as csvDownload from "../lib/csv-download";
import type { ProjectOutletContext } from "../lib/useProject";
import { Features } from "./Features";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
    team: { id: "t1", name: "Team", role: "owner" },
    createdAt: "2026-07-01T00:00:00.000Z",
  };
}

function renderFeatures(project: Project) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const ctx: ProjectOutletContext = {
    project,
    projects: [project],
    setProject: () => {},
    removeProject: () => {},
    setTeamName: () => {},
  };
  act(() => {
    root.render(
      <MemoryRouter initialEntries={[`/projects/${project.id}/features`]}>
        <Routes>
          <Route element={<Outlet context={ctx} />}>
            <Route path="/projects/:id/features" element={<Features />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
  });
  return container;
}

describe("Features CSV export", () => {
  it("downloads feature requests CSV when Export CSV is clicked", async () => {
    const project = makeProject();
    vi.spyOn(api, "listFeatures").mockResolvedValue([]);
    vi.spyOn(api, "listIssues").mockResolvedValue([]);
    const blob = new Blob(["\uFEFFid,title\r\nf1,Dark mode\r\n"], { type: "text/csv" });
    const exportSpy = vi.spyOn(api, "exportIssuesCsv").mockResolvedValue({
      blob,
      filename: "acme-app-issues-2026-07-04.csv",
    });
    const downloadSpy = vi.spyOn(csvDownload, "triggerCsvDownload").mockImplementation(() => {});

    const container = renderFeatures(project);
    await act(async () => {
      await Promise.resolve();
    });

    const btn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Export CSV"));
    expect(btn).toBeTruthy();

    await act(async () => {
      btn?.click();
      await Promise.resolve();
    });

    expect(exportSpy).toHaveBeenCalledWith(project.id, { kind: "feature" });
    expect(downloadSpy).toHaveBeenCalledWith(blob, "acme-app-issues-2026-07-04.csv");
  });

  it("shows an inline error banner without navigating away when export fails", async () => {
    const project = makeProject();
    vi.spyOn(api, "listFeatures").mockResolvedValue([]);
    vi.spyOn(api, "listIssues").mockResolvedValue([]);
    vi.spyOn(api, "exportIssuesCsv").mockRejectedValue(new Error("Export timed out"));

    const container = renderFeatures(project);
    await act(async () => {
      await Promise.resolve();
    });

    const btn = [...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Export CSV"));
    await act(async () => {
      btn?.click();
      await Promise.resolve();
    });

    expect(container.textContent).toContain("Export timed out");
  });
});
