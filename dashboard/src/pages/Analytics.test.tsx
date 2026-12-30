import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackendModule, Project, ProjectAnalytics } from "@tellfix/shared";

import { Analytics } from "./Analytics";
import { TooltipProvider } from "../components/ui/tooltip";
import { niceMax } from "../lib/chart-axis";
import { EVERY_MODULE, ModulesContext } from "../lib/modules";
import type { ProjectOutletContext } from "../lib/useProject";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

const PROJECT: Project = {
  id: "p1",
  name: "Acme Web App",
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
  issueCount: 184,
  featureRequestCount: 28,
  team: { id: "t1", name: "Acme", role: "owner" },
  createdAt: "2026-01-01T00:00:00.000Z",
};

function sampleAnalytics(overrides: Partial<ProjectAnalytics> = {}): ProjectAnalytics {
  return {
    range: "30d",
    kind: null,
    granularity: "day",
    windowStart: "2026-05-17T00:00:00.000Z",
    windowEnd: "2026-06-15T12:00:00.000Z",
    clampedByRetention: false,
    retentionSince: null,
    kpis: {
      totalFeedback: { value: 184, previous: 164, deltaPct: 12 },
      requiringAction: { value: 37, previous: 39, deltaPct: -5 },
      medianResolutionMs: { value: 14.2 * 3_600_000, previous: 17.3 * 3_600_000, deltaPct: -18 },
      resolutionRate: { value: 79, previous: 75, deltaPct: 5 },
    },
    series: [
      { bucketStart: "2026-06-13T00:00:00.000Z", label: "Jun 13", created: 8, resolved: 6 },
      { bucketStart: "2026-06-14T00:00:00.000Z", label: "Jun 14", created: 12, resolved: 9 },
      { bucketStart: "2026-06-15T00:00:00.000Z", label: "Jun 15", created: 15, resolved: 11 },
    ],
    breakdowns: {
      byStatus: [
        { status: "new", count: 12 },
        { status: "open", count: 16 },
        { status: "in_progress", count: 9 },
        { status: "resolved", count: 118 },
        { status: "closed", count: 29 },
      ],
      byPriority: [
        { priority: "urgent", count: 14 },
        { priority: "high", count: 42 },
        { priority: "medium", count: 68 },
        { priority: "low", count: 39 },
        { priority: "none", count: 21 },
      ],
      byKind: [
        { kind: "bug", count: 156 },
        { kind: "feature", count: 28 },
      ],
      byAssignee: [
        { assigneeId: "u1", name: "Ada Lovelace", email: "ada@acme.test", count: 90 },
        { assigneeId: null, name: null, email: null, count: 94 },
      ],
      byTag: [
        { tagId: "tag-checkout", name: "Checkout", slug: "checkout", count: 41 },
        { tagId: "tag-auth", name: "Auth", slug: "auth", count: 29 },
      ],
      byPlatform: [
        { platform: "web", source: "widget", count: 140 },
        { platform: "ios", source: "widget", count: 44 },
      ],
      topPages: [
        { path: "https://app.acme.test/checkout", count: 46 },
        { path: "https://app.acme.test/settings/billing", count: 31 },
      ],
    },
    ...overrides,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

async function flush(ticks = 6) {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
  }
}

function makeOutletContext(): ProjectOutletContext {
  return {
    project: PROJECT,
    projects: [PROJECT],
    teams: [],
    addProject: vi.fn(),
    setProject: vi.fn(),
    removeProject: vi.fn(),
    setTeamName: vi.fn(),
  };
}

async function renderAnalytics(modules: ReadonlySet<BackendModule> = new Set(EVERY_MODULE)) {
  const outletContext = makeOutletContext();
  const { Outlet } = await import("react-router");
  function Wrapper() {
    return <Outlet context={outletContext} />;
  }
  const router = createMemoryRouter(
    [
      {
        path: "/projects/:projectId",
        element: <Wrapper />,
        children: [{ path: "analytics", element: <Analytics /> }],
      },
    ],
    { initialEntries: ["/projects/p1/analytics"] },
  );
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(
      <ModulesContext value={modules}>
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </ModulesContext>,
    );
  });
  await flush();
  return { host, router };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("Analytics page", () => {
  it("renders KPIs, SVG chart, and drill-down breakdown links", async () => {
    const requested: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input), "http://localhost");
        requested.push(`${url.pathname}${url.search}`);
        return jsonResponse(sampleAnalytics());
      }),
    );

    const { host } = await renderAnalytics();
    expect(requested).toEqual(["/api/projects/p1/analytics?range=30d"]);
    expect(host.textContent).toContain("184");
    expect(host.textContent).toContain("+12%");
    expect(host.textContent).toContain("14.2h");
    expect(host.textContent).toContain("79%");
    expect(host.querySelector('svg[role="img"]')).not.toBeNull();

    // Verify drill-down links to Reports with matching filters
    expect(host.querySelector('a[href="/projects/p1?tab=all&priority=urgent"]')).not.toBeNull();
    expect(host.querySelector('a[href="/projects/p1?tab=inbox"]')).not.toBeNull();
    expect(host.querySelector('a[href="/projects/p1?tab=all&tag=tag-checkout"]')).not.toBeNull();
    expect(host.querySelector('a[href="/projects/p1?tab=all&assignee=u1"]')).not.toBeNull();
    expect(host.querySelector('a[href="/projects/p1?tab=all&assignee=unassigned"]')).not.toBeNull();
  });

  it("refetches when switching time range and kind filters", async () => {
    const requested: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input), "http://localhost");
        requested.push(`${url.pathname}${url.search}`);
        return jsonResponse(sampleAnalytics({ range: (url.searchParams.get("range") as "7d") ?? "30d" }));
      }),
    );

    const { host } = await renderAnalytics();
    const tab7d = [...host.querySelectorAll('[role="tab"]')].find((el) => el.textContent === "7D");
    expect(tab7d).toBeDefined();
    await act(async () => {
      tab7d!.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true, cancelable: true }));
    });
    await flush();

    const bugsBtn = [...host.querySelectorAll("button")].find((el) => el.textContent === "Bugs");
    expect(bugsBtn).toBeDefined();
    await act(async () => {
      bugsBtn!.click();
    });
    await flush();

    expect(requested).toContain("/api/projects/p1/analytics?range=7d");
    expect(requested).toContain("/api/projects/p1/analytics?range=7d&kind=bug");
  });

  it("links the feature numbers to Reports only when Reports lists features", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(sampleAnalytics())),
    );
    const showFeatures = async (host: HTMLElement) => {
      await act(async () => {
        [...host.querySelectorAll("button")].find((el) => el.textContent === "Features")!.click();
      });
      await flush();
    };

    const board = await renderAnalytics();
    await showFeatures(board.host);
    expect(board.host.textContent).toContain("Urgent");
    expect(board.host.querySelector('a[href^="/projects/p1?"]')).toBeNull();

    const noBoard = await renderAnalytics(new Set(EVERY_MODULE.filter((m) => m !== "features")));
    await showFeatures(noBoard.host);
    expect(noBoard.host.querySelector('a[href="/projects/p1?tab=all&priority=urgent"]')).not.toBeNull();
  });

  it("keeps the axis at or above the highest count, in whole thirds", () => {
    for (let n = 0; n <= 2000; n++) {
      expect(niceMax(n)).toBeGreaterThanOrEqual(n);
      expect(niceMax(n) % 3).toBe(0);
    }
  });

  it("shows a retention note when clampedByRetention is true", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          sampleAnalytics({
            range: "12m",
            clampedByRetention: true,
            windowStart: "2026-03-01T00:00:00.000Z",
            retentionSince: "2026-03-01T00:00:00.000Z",
          }),
        ),
      ),
    );

    const { host } = await renderAnalytics();
    expect(host.textContent).toContain("retention window");
  });

  it("renders a clean empty state for projects with zero feedback", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse(
          sampleAnalytics({
            kpis: {
              totalFeedback: { value: 0, previous: 0, deltaPct: null },
              requiringAction: { value: 0, previous: 0, deltaPct: null },
              medianResolutionMs: { value: null, previous: null, deltaPct: null },
              resolutionRate: { value: null, previous: null, deltaPct: null },
            },
            series: [{ bucketStart: "2026-06-15T00:00:00.000Z", label: "Jun 15", created: 0, resolved: 0 }],
            breakdowns: {
              byStatus: [],
              byPriority: [],
              byKind: [],
              byAssignee: [],
              byTag: [],
              byPlatform: [],
              topPages: [],
            },
          }),
        ),
      ),
    );

    const { host } = await renderAnalytics();
    expect(host.textContent).toContain("No feedback in this period");
    expect(host.textContent).not.toContain("NaN");
  });
});
