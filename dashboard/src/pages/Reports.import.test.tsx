import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, Outlet } from "react-router";
import { RouterProvider } from "react-router/dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@tellfix/shared";

import { TooltipProvider } from "../components/ui/tooltip";
import { api } from "../lib/api";
import { ALL_MODULES, ModulesContext } from "../lib/modules";
import type { ProjectOutletContext } from "../lib/useProject";
import { Reports } from "./Reports";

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
  portalAllowSubmissions: false,
  portalAllowComments: false,
  team: { id: "t1", name: "Core", role: "owner" },
  createdAt: "2026-07-01T00:00:00.000Z",
  issueCount: 0,
  featureRequestCount: 0,
};

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

/** Waits for what `find` looks for: the wizard's code loads on demand, in its own time. */
async function until<T>(find: () => T | null | undefined | false, what: string): Promise<T> {
  for (let tries = 0; tries < 300; tries++) {
    const found = find();
    if (found) return found;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error(`never appeared: ${what}`);
}

describe("importing a CSV into an empty project", () => {
  it("keeps the result on screen, counts the new reports, and lists them on the way out", async () => {
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({ allowedOrigins: [], lastOk: null, lastBlocked: null });
    vi.spyOn(api, "issueCounts").mockResolvedValue({
      byStatus: { new: 0, open: 0, in_progress: 0, resolved: 0, closed: 0 },
      total: 0,
    });
    const list = vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [], next: null, total: 0 });
    vi.spyOn(api, "importIssues").mockResolvedValue({
      created: 2,
      skipped: 0,
      failed: 1,
      results: [
        { index: 0, source: "bugherd", originalId: "1", status: "created", id: "a" },
        { index: 1, source: "bugherd", originalId: "2", status: "created", id: "b" },
        { index: 2, source: "bugherd", originalId: "3", status: "failed", error: "pageUrl: must be an http(s) link" },
      ],
    });

    let shown = PROJECT;
    function Layout() {
      const [project, setProject] = useState(PROJECT);
      const context: ProjectOutletContext = {
        project,
        projects: [project],
        setProject: (next) => {
          shown = { ...shown, ...next };
          setProject(shown);
        },
        removeProject: vi.fn(),
        setTeamName: vi.fn(),
      };
      return <Outlet context={context} />;
    }
    const router = createMemoryRouter(
      [{ element: <Layout />, children: [{ path: "/projects/:projectId", element: <Reports /> }] }],
      { initialEntries: ["/projects/p1"] },
    );
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    await act(async () =>
      root?.render(
        <ModulesContext value={new Set(ALL_MODULES)}>
          <TooltipProvider>
            <RouterProvider router={router} />
          </TooltipProvider>
        </ModulesContext>,
      ),
    );
    const click = async (text: string) => {
      const button = await until(
        () => [...host.querySelectorAll("button")].find((b) => !b.disabled && b.textContent?.includes(text)),
        text,
      );
      await act(async () => button.click());
    };
    const shows = (text: string) => until(() => host.textContent?.includes(text), text);

    await click("Import from CSV");
    const input = await until(() => host.querySelector<HTMLInputElement>('input[type="file"]'), "the file field");
    const bytes = new TextEncoder().encode(
      "Local Task ID,Description,Status,Type\n1,Logo is blurry,To Do,Bug\n2,Dark mode,To Do,Feature\n3,Broken link,To Do,Bug\n",
    );
    const file = new File([bytes], "bugherd.csv");
    Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    await click("Map columns");
    await click("Preview import");
    await click("Import 3 reports");

    await shows("Import complete");
    expect(host.textContent).toContain("3: pageUrl: must be an http(s) link");
    expect(shown.issueCount).toBe(2);
    expect(shown.featureRequestCount).toBe(1);

    const before = list.mock.calls.length;
    await click("View reports");
    expect(host.textContent).not.toContain("Import complete");
    await until(() => list.mock.calls.length > before, "the reports, asked for again");
    // All, not the Inbox or Open that an empty project opens on
    expect(list.mock.lastCall?.[1]?.status).toBeUndefined();
  });
});
