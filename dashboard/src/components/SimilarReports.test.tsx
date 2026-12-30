import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes, useLocation, useParams } from "react-router";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendModule, Issue, Project, SimilarIssue } from "@tellfix/shared";

import { api } from "../lib/api";
import { forgetIssueLists } from "../lib/boot-cache";
import { ALL_MODULES, ModulesContext } from "../lib/modules";
import type { ProjectOutletContext } from "../lib/useProject";
import { TooltipProvider } from "./ui/tooltip";
import { IssueDetailPane } from "./IssueDetailPane";
import { SimilarReports } from "./SimilarReports";

const DEFAULT_MODULES: ReadonlySet<BackendModule> = new Set(ALL_MODULES);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@hono/auth-js/react", () => ({
  authConfigManager: { setConfig: () => {} },
  useSession: () => ({ data: { user: { id: "u1", name: "Ada" } }, status: "authenticated" }),
}));
vi.mock("@tellfix/replay", () => ({ SessionReplay: () => null }));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
vi.mock("../lib/boot-cache", async (load) => ({
  ...(await load<typeof import("../lib/boot-cache")>()),
  forgetIssueLists: vi.fn(),
}));

/** Presses Undo on the newest toast that has one. */
async function pressUndo() {
  const calls = vi.mocked(toast).mock.calls;
  const options = calls.at(-1)?.[1] as { action?: { label: string; onClick: () => void } } | undefined;
  expect(options?.action?.label).toBe("Undo");
  await act(async () => {
    options?.action?.onClick();
    await Promise.resolve();
  });
  await flush();
}

const PROJECT: Project = {
  id: "p1",
  name: "Acme App",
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
  team: { id: "t1", name: "Team", role: "owner" },
  createdAt: "2026-07-01T00:00:00.000Z",
};

const OUTLET: ProjectOutletContext = {
  project: PROJECT,
  projects: [PROJECT],
  setProject: () => {},
  removeProject: () => {},
  setTeamName: () => {},
};

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  vi.mocked(toast).mockClear();
  vi.mocked(forgetIssueLists).mockClear();
  document.body.innerHTML = "";
});

function makeIssue(overrides: Partial<Issue> & { id: string }): Issue {
  return {
    projectId: "p1",
    createdAt: "2026-12-16T14:14:00.000Z",
    status: "open",
    priority: "high",
    kind: "bug",
    text: `Report ${overrides.id}`,
    metadata: {
      url: "https://app.acme.dev/checkout",
      title: "Checkout",
      viewport: { width: 1440, height: 900 },
      devicePixelRatio: 2,
      userAgent: "Chrome",
      language: "en",
      timezone: "UTC",
      consoleErrors: [],
    },
    ...overrides,
  };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

const button = (host: HTMLElement, label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === label);

describe("SimilarReports", () => {
  it("supports Merge here with Undo toast, inline Unmerge in Merged here, and refreshes activity", async () => {
    const parent = makeIssue({ id: "parent", text: "Checkout button stays disabled" });
    const lookalike = makeIssue({ id: "sim-1", text: "Coupon apply button stops responding", status: "new" });
    const similarList: SimilarIssue[] = [{ issue: lookalike, score: 0.88, reasons: ["same_page", "same_error"] }];
    const mergedSaved: Issue = { ...lookalike, status: "closed", closeReason: "duplicate", duplicateOf: parent.id };

    vi.spyOn(api, "getSimilarIssues").mockResolvedValue(similarList);
    vi.spyOn(api, "listMergedIssues").mockResolvedValue([]);
    const triageSpy = vi.spyOn(api, "triageIssue").mockResolvedValueOnce(mergedSaved).mockResolvedValueOnce(lookalike);
    const onActivityChange = vi.fn();

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <SimilarReports
            issue={parent}
            canMerge
            busy={false}
            onMergeInto={vi.fn()}
            onActivityChange={onActivityChange}
          />
        </MemoryRouter>,
      );
    });
    await flush();

    expect(host.textContent).toContain("1 similar report");
    expect(host.textContent).toContain("Coupon apply button stops responding");

    const mergeHereBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Merge here");
    expect(mergeHereBtn).toBeDefined();

    await act(async () => {
      mergeHereBtn?.click();
      await Promise.resolve();
    });
    await flush();

    expect(triageSpy).toHaveBeenCalledWith("sim-1", { duplicateOf: "parent" });
    expect(onActivityChange).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Merged here · 1");
    expect(host.textContent).toContain("Unmerge");

    // Click inline Unmerge in Merged here
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue(similarList);
    const unmergeBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Unmerge");
    expect(unmergeBtn).toBeDefined();
    await act(async () => {
      unmergeBtn?.click();
      await Promise.resolve();
    });
    await flush();

    expect(triageSpy).toHaveBeenCalledWith("sim-1", { status: "open" });
    expect(onActivityChange).toHaveBeenCalledTimes(2);
    expect(host.textContent).not.toContain("Merged here");
    expect(host.textContent).toContain("1 similar report");
  });

  function mount(node: React.ReactNode) {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(<MemoryRouter>{node}</MemoryRouter>);
    });
    return host;
  }

  it("undoes Merge here back to the look-alike's own state and drops cached lists", async () => {
    const parent = makeIssue({ id: "parent" });
    const lookalike = makeIssue({ id: "sim-1", status: "new", text: "Coupon apply button stops responding" });
    const mergedSaved: Issue = { ...lookalike, status: "closed", closeReason: "duplicate", duplicateOf: parent.id };
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([{ issue: lookalike, score: 0.9, reasons: ["same_page"] }]);
    vi.spyOn(api, "listMergedIssues").mockResolvedValue([]);
    const triageSpy = vi.spyOn(api, "triageIssue").mockResolvedValueOnce(mergedSaved).mockResolvedValueOnce(lookalike);

    const host = mount(<SimilarReports issue={parent} canMerge busy={false} onMergeInto={vi.fn()} />);
    await flush();
    await act(async () => {
      button(host, "Merge here")?.click();
      await Promise.resolve();
    });
    await flush();
    expect(host.textContent).toContain("Merged here · 1");
    vi.mocked(forgetIssueLists).mockClear();

    await pressUndo();
    expect(triageSpy).toHaveBeenLastCalledWith("sim-1", { status: "new", closeReason: undefined, duplicateOf: null });
    expect(forgetIssueLists).toHaveBeenCalled();
    expect(host.textContent).not.toContain("Merged here");
    expect(host.textContent).toContain("1 similar report");
  });

  it("offers no Merge here on a report that is itself merged", async () => {
    const merged = makeIssue({ id: "a", status: "closed", closeReason: "duplicate", duplicateOf: "b" });
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([
      { issue: makeIssue({ id: "c" }), score: 0.9, reasons: ["same_page"] },
    ]);
    vi.spyOn(api, "listMergedIssues").mockResolvedValue([]);

    const host = mount(<SimilarReports issue={merged} canMerge busy={false} onMergeInto={vi.fn()} />);
    await flush();
    expect(host.textContent).toContain("1 similar report");
    expect(button(host, "Merge here")).toBeUndefined();
    expect(button(host, "Merge into it")).toBeUndefined();
  });

  it("lists a look-alike under Merged here only when the server merged it into this report", async () => {
    const parent = makeIssue({ id: "parent" });
    const lookalike = makeIssue({ id: "sim-1" });
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([{ issue: lookalike, score: 0.9, reasons: ["same_page"] }]);
    vi.spyOn(api, "listMergedIssues").mockResolvedValue([]);
    // merged meanwhile elsewhere, the server follows the chain to its end
    vi.spyOn(api, "triageIssue").mockResolvedValue({
      ...lookalike,
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: "elsewhere",
    });

    const host = mount(<SimilarReports issue={parent} canMerge busy={false} onMergeInto={vi.fn()} />);
    await flush();
    await act(async () => {
      button(host, "Merge here")?.click();
      await Promise.resolve();
    });
    await flush();
    expect(host.textContent).not.toContain("Merged here");
    expect(vi.mocked(toast).mock.calls.at(-1)?.[0]).toBe("Merged");
  });

  it("with suggest off, reads no look-alikes but still lists and unmerges what was merged here", async () => {
    const parent = makeIssue({ id: "parent", kind: "feature" });
    const child = makeIssue({
      id: "child",
      kind: "feature",
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: "parent",
    });
    const similar = vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "listMergedIssues").mockResolvedValue([child]);
    const triageSpy = vi
      .spyOn(api, "triageIssue")
      .mockResolvedValue({ ...child, status: "open", duplicateOf: undefined });

    const host = mount(<SimilarReports issue={parent} suggest={false} canMerge busy={false} onMergeInto={vi.fn()} />);
    await flush();
    expect(similar).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Merged here · 1");
    await act(async () => {
      button(host, "Unmerge")?.click();
      await Promise.resolve();
    });
    await flush();
    expect(triageSpy).toHaveBeenCalledWith("child", { status: "open" });
    expect(similar).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain("Merged here");
  });

  it("shows inline error state with Retry when fetching similar or merged reports fails", async () => {
    const parent = makeIssue({ id: "parent" });
    const simSpy = vi
      .spyOn(api, "getSimilarIssues")
      .mockRejectedValueOnce(new Error("Network offline"))
      .mockResolvedValueOnce([
        { issue: makeIssue({ id: "sim-1", text: "Recovered match" }), score: 0.9, reasons: ["same_page"] },
      ]);
    vi.spyOn(api, "listMergedIssues").mockResolvedValue([]);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <SimilarReports issue={parent} canMerge busy={false} onMergeInto={vi.fn()} />
        </MemoryRouter>,
      );
    });
    await flush();

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Network offline");
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    const retryBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Retry");
    expect(retryBtn).toBeDefined();

    await act(async () => {
      retryBtn?.click();
      await Promise.resolve();
    });
    await flush();

    expect(simSpy).toHaveBeenCalledTimes(2);
    expect(host.textContent).not.toContain("Network offline");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Recovered match");
  });
});

describe("IssueDetailPane duplicate grouping", () => {
  async function mountPane(
    issue: Issue,
    opts: { modules?: ReadonlySet<BackendModule>; similar?: SimilarIssue[]; merged?: Issue[] } = {},
  ) {
    vi.spyOn(api, "getIssue").mockResolvedValue(issue);
    vi.spyOn(api, "getIssueActivity").mockResolvedValue([
      {
        id: "ev-1",
        issueId: issue.id,
        kind: "duplicate_of",
        from: null,
        to: "parent-1",
        targetTitle: "Checkout form freezes on invalid coupon",
        actor: { id: "u1", name: "Ada" },
        createdAt: "2026-12-16T14:20:00.000Z",
      },
    ]);
    vi.spyOn(api, "getSimilarIssues").mockResolvedValue(opts.similar ?? []);
    vi.spyOn(api, "listMergedIssues").mockResolvedValue(opts.merged ?? []);
    vi.spyOn(api, "listFeatures").mockResolvedValue([]);
    vi.spyOn(api, "listIssueComments").mockResolvedValue([]);
    vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue([]);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    const modules = opts.modules ?? DEFAULT_MODULES;

    await act(async () => {
      root.render(
        <ModulesContext value={modules}>
          <TooltipProvider>
            <MemoryRouter initialEntries={[`/projects/${issue.projectId}/issues/${issue.id}`]}>
              <Routes>
                <Route element={<Outlet context={OUTLET} />}>
                  <Route
                    path="/projects/:projectId/issues/:issueId"
                    element={<IssueDetailPane issueId={issue.id} projectId={issue.projectId} />}
                  />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ModulesContext>,
      );
    });
    await flush();
    return host;
  }

  it("shows enriched merged banner in header, places SimilarReports in aside, and supports Unmerge", async () => {
    const mergedIssue = makeIssue({
      id: "iss-merged",
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: "parent-1",
      duplicateTarget: { id: "parent-1", title: "Checkout form freezes on invalid coupon", status: "open" },
    });
    const similar: SimilarIssue[] = [
      { issue: makeIssue({ id: "sim-1", text: "Promo error disables Pay" }), score: 0.85, reasons: ["same_page"] },
    ];
    const reopened: Issue = {
      ...mergedIssue,
      status: "open",
      closeReason: undefined,
      duplicateOf: undefined,
      duplicateTarget: undefined,
    };
    const triageSpy = vi.spyOn(api, "triageIssue").mockResolvedValue(reopened);

    const host = await mountPane(mergedIssue, { similar });

    const header = host.querySelector("header");
    const aside = host.querySelector("aside");
    expect(header?.textContent).toContain("Merged into");
    expect(header?.textContent).toContain("Checkout form freezes on invalid coupon");
    expect(header?.textContent).toContain("Open");
    expect(header?.querySelector('[aria-label="Similar reports"]')).toBeNull();
    expect(aside?.querySelector('[aria-label="Similar reports"]')).not.toBeNull();
    expect(aside?.textContent).toContain("Ada merged it into Checkout form freezes on invalid coupon");

    const unmergeBtn = [...(header?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Unmerge");
    expect(unmergeBtn).toBeDefined();
    await act(async () => {
      unmergeBtn?.click();
      await Promise.resolve();
    });
    await flush();

    expect(triageSpy).toHaveBeenCalledWith("iss-merged", { status: "open" });
    expect(header?.querySelector('[aria-label="Merged report"]')).toBeNull();
  });

  it("hides SimilarReports on feature requests when features module is active unless already merged", async () => {
    const featureReq = makeIssue({ id: "feat-1", kind: "feature", text: "Add dark mode" });
    const similar: SimilarIssue[] = [
      {
        issue: makeIssue({ id: "feat-2", kind: "feature", text: "Dark theme please" }),
        score: 0.9,
        reasons: ["similar_text"],
      },
    ];

    const host = await mountPane(featureReq, { similar });
    expect(host.querySelector('[aria-label="Similar reports"]')).toBeNull();
    expect(api.getSimilarIssues).not.toHaveBeenCalled();

    // When duplicateOf is already set on a feature request, SimilarReports is shown
    const mergedFeature = makeIssue({
      id: "feat-3",
      kind: "feature",
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: "feat-2",
      duplicateTarget: { id: "feat-2", title: "Dark theme please", status: "open" },
    });
    const hostMerged = await mountPane(mergedFeature, { similar });
    expect(hostMerged.querySelector('[aria-label="Merged report"]')).not.toBeNull();
    expect(hostMerged.querySelector('[aria-label="Similar reports"]')).not.toBeNull();
  });

  it("still lists what was merged into a feature request, without look-alikes", async () => {
    const featureReq = makeIssue({ id: "feat-p", kind: "feature", text: "Add dark mode" });
    const child = makeIssue({
      id: "feat-c",
      kind: "feature",
      text: "Dark theme please",
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: "feat-p",
    });
    const host = await mountPane(featureReq, {
      similar: [{ issue: makeIssue({ id: "feat-x", kind: "feature" }), score: 0.9, reasons: ["similar_text"] }],
      merged: [child],
    });
    const section = host.querySelector('[aria-label="Similar reports"]');
    expect(api.getSimilarIssues).not.toHaveBeenCalled();
    expect(section?.textContent).toContain("Merged here · 1");
    expect(section?.textContent).toContain("Dark theme please");
    expect([...(section?.querySelectorAll("button") ?? [])].some((b) => b.textContent === "Unmerge")).toBe(true);
  });

  it("undoes an in-place merge from the report as it is then, keeping the merge when the undo fails", async () => {
    const current = makeIssue({ id: "iss-cur", text: "Checkout button disabled after promo error" });
    const target = makeIssue({ id: "iss-target", text: "Checkout form freezes on invalid coupon" });
    const saved: Issue = {
      ...current,
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: target.id,
      duplicateTarget: { id: target.id, title: "Checkout form freezes on invalid coupon", status: "open" },
    };
    const triageSpy = vi
      .spyOn(api, "triageIssue")
      .mockResolvedValueOnce(saved)
      .mockRejectedValueOnce(new Error("Network down"))
      .mockResolvedValueOnce(current);

    const host = await mountPane(current, { similar: [{ issue: target, score: 0.9, reasons: ["same_page"] }] });
    await act(async () => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === "Merge into it")?.click();
      await Promise.resolve();
    });
    await flush();
    const header = () => host.querySelector("header");
    expect(header()?.querySelector('[aria-label="Merged report"]')).not.toBeNull();

    // the server still has it merged, so the screen must too
    await pressUndo();
    expect(triageSpy).toHaveBeenLastCalledWith("iss-cur", {
      status: "open",
      closeReason: undefined,
      duplicateOf: null,
    });
    expect(header()?.querySelector('[aria-label="Merged report"]')).not.toBeNull();
    expect(header()?.textContent).toContain("Network down");

    vi.mocked(forgetIssueLists).mockClear();
    await pressUndo();
    expect(header()?.querySelector('[aria-label="Merged report"]')).toBeNull();
    expect(header()?.textContent).not.toContain("Network down");
    expect(forgetIssueLists).toHaveBeenCalled();
  });

  it("merges current report into a similar report via Merge into it and updates the header banner", async () => {
    const current = makeIssue({ id: "iss-cur", text: "Checkout button disabled after promo error" });
    const target = makeIssue({ id: "iss-target", text: "Checkout form freezes on invalid coupon", status: "open" });
    const similar: SimilarIssue[] = [{ issue: target, score: 0.91, reasons: ["same_page", "same_error"] }];
    const saved: Issue = {
      ...current,
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: target.id,
      duplicateTarget: { id: target.id, title: "Checkout form freezes on invalid coupon", status: target.status },
    };
    const triageSpy = vi.spyOn(api, "triageIssue").mockResolvedValue(saved);

    const host = await mountPane(current, { similar });
    const mergeIntoBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Merge into it");
    expect(mergeIntoBtn).toBeDefined();

    await act(async () => {
      mergeIntoBtn?.click();
      await Promise.resolve();
    });
    await flush();

    expect(triageSpy).toHaveBeenCalledWith("iss-cur", { duplicateOf: "iss-target" });
    const header = host.querySelector("header");
    expect(header?.textContent).toContain("Merged into");
    expect(header?.textContent).toContain("Checkout form freezes on invalid coupon");
  });

  it("renders a Merge into another report button in the right rail when similar and merged lists are empty", async () => {
    const current = makeIssue({ id: "iss-zero", text: "Checkout button freezes after coupon apply" });
    const olderTarget = makeIssue({
      id: "iss-old",
      text: "Coupon code input locks checkout form on Safari",
      status: "open",
      mergedCount: 3,
    });
    const saved: Issue = {
      ...current,
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: olderTarget.id,
      duplicateTarget: {
        id: olderTarget.id,
        title: "Coupon code input locks checkout form on Safari",
        status: olderTarget.status,
      },
    };

    vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [current, olderTarget], next: null, total: 2 });
    const triageSpy = vi.spyOn(api, "triageIssue").mockResolvedValue(saved);

    const host = await mountPane(current, { similar: [], merged: [] });
    const aside = host.querySelector("aside");
    const mergeBtn = [...(aside?.querySelectorAll("button") ?? [])].find(
      (b) => b.textContent === "Merge into another report",
    );
    expect(mergeBtn).toBeDefined();

    await act(async () => {
      mergeBtn?.click();
      await Promise.resolve();
    });
    await flush();

    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const targetRow = [...(dialog?.querySelectorAll<HTMLButtonElement>("ul button") ?? [])].find((b) =>
      b.textContent?.includes("Coupon code input locks checkout form on Safari"),
    );
    expect(targetRow).toBeDefined();

    act(() => targetRow?.click());
    const confirmBtn = [...(dialog?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Merge report");
    await act(async () => {
      confirmBtn?.click();
      await Promise.resolve();
    });
    await flush();

    expect(triageSpy).toHaveBeenCalledWith("iss-zero", { duplicateOf: "iss-old" });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    const header = host.querySelector("header");
    expect(header?.textContent).toContain("Merged into");
    expect(header?.textContent).toContain("Coupon code input locks checkout form on Safari");
  });

  it("opens MergeReportDialog from StatusMenu Close as Duplicate and supports Close without linking", async () => {
    const current = makeIssue({ id: "iss-status", text: "Checkout submit hangs" });
    const closedUnlinked: Issue = {
      ...current,
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: undefined,
    };

    vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [current], next: null, total: 1 });
    const triageSpy = vi.spyOn(api, "triageIssue").mockResolvedValue(closedUnlinked);

    const host = await mountPane(current, { similar: [], merged: [] });
    const statusTrigger = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Open"));
    expect(statusTrigger).toBeDefined();

    act(() => {
      statusTrigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await act(async () => {
      [...document.querySelectorAll('[role^="menuitem"]')]
        .find((item) => item.textContent?.includes("Duplicate"))
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      // the dialog opens once the menu has closed, a timer later
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await flush();

    // Selecting Duplicate opened the modal instead of closing immediately
    expect(triageSpy).not.toHaveBeenCalled();
    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();

    const closeWithoutLinkingBtn = [...(dialog?.querySelectorAll("button") ?? [])].find(
      (b) => b.textContent === "Close without linking",
    );
    expect(closeWithoutLinkingBtn).toBeDefined();
    await act(async () => {
      closeWithoutLinkingBtn?.click();
      await Promise.resolve();
    });
    await flush();

    expect(triageSpy).toHaveBeenCalledWith("iss-status", { status: "closed", closeReason: "duplicate" });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.querySelector("header")?.querySelector('[aria-label="Merged report"]')).toBeNull();
  });

  describe("merging a report opened from a list", () => {
    const current = makeIssue({ id: "iss-cur", text: "Checkout button disabled after promo error", status: "new" });
    const next = makeIssue({ id: "iss-next", text: "Chart labels overlap", status: "new" });
    const target = makeIssue({ id: "iss-target", text: "Checkout form freezes on invalid coupon" });
    const saved: Issue = { ...current, status: "closed", closeReason: "duplicate", duplicateOf: target.id };

    function Pane() {
      const { projectId = "", issueId = "" } = useParams();
      return <IssueDetailPane key={issueId} issueId={issueId} projectId={projectId} />;
    }
    function Where() {
      return <output>{useLocation().pathname}</output>;
    }

    /** Opens `current` from an Inbox holding `items`. */
    async function openFromInbox(items: Issue[]) {
      vi.spyOn(api, "getIssue").mockImplementation((id) => Promise.resolve(id === next.id ? next : current));
      vi.spyOn(api, "getIssueActivity").mockResolvedValue([]);
      vi.spyOn(api, "getSimilarIssues").mockResolvedValue([{ issue: target, score: 0.9, reasons: ["same_page"] }]);
      vi.spyOn(api, "listMergedIssues").mockResolvedValue([]);
      vi.spyOn(api, "listFeatures").mockResolvedValue([]);
      vi.spyOn(api, "listIssueComments").mockResolvedValue([]);
      vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
      vi.spyOn(api, "listMembers").mockResolvedValue([]);
      const queue = {
        items: items.map(({ id, projectId }) => ({ id, projectId })),
        back: "/projects/p1",
        tab: "inbox",
      };
      const host = document.body.appendChild(document.createElement("div"));
      const root = createRoot(host);
      roots.push(root);
      await act(async () => {
        root.render(
          <ModulesContext value={DEFAULT_MODULES}>
            <TooltipProvider>
              <MemoryRouter initialEntries={[{ pathname: "/projects/p1/issues/iss-cur", state: { queue } }]}>
                <Where />
                <Routes>
                  <Route path="/projects/:projectId" element={<Outlet context={OUTLET} />}>
                    <Route index element={<p>The list</p>} />
                    <Route path="issues/:issueId" element={<Pane />} />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ModulesContext>,
        );
      });
      await flush();
      await act(async () => {
        button(host, "Merge into it")?.click();
        await Promise.resolve();
      });
      await flush();
      return { host, at: () => host.querySelector("output")?.textContent };
    }

    it("moves on to the next report, and Undo puts the merge back and returns to it", async () => {
      const triageSpy = vi.spyOn(api, "triageIssue").mockResolvedValueOnce(saved).mockResolvedValueOnce(current);
      const { at } = await openFromInbox([current, next]);
      expect(triageSpy).toHaveBeenCalledWith("iss-cur", { duplicateOf: "iss-target" });
      expect(at()).toBe("/projects/p1/issues/iss-next");
      expect(vi.mocked(toast).mock.calls.at(-1)?.[0]).toBe("Merged into report");

      vi.mocked(forgetIssueLists).mockClear();
      await pressUndo();
      expect(triageSpy).toHaveBeenLastCalledWith("iss-cur", {
        status: "new",
        closeReason: undefined,
        duplicateOf: null,
      });
      expect(at()).toBe("/projects/p1/issues/iss-cur");
      // the report merged into changed too, and so did the lists both are on
      expect(forgetIssueLists).toHaveBeenCalled();
    });

    it("offers a way back when the merge is refused after moving on", async () => {
      vi.spyOn(api, "triageIssue").mockRejectedValue(new Error("Network down"));
      const { at } = await openFromInbox([current, next]);
      expect(at()).toBe("/projects/p1/issues/iss-next");
      const [title, options] = vi.mocked(toast.error).mock.calls.at(-1) ?? [];
      expect(title).toBe("Couldn't merge report");
      expect(options?.description).toBe("Checkout form freezes on invalid coupon. Network down");
      expect(options?.action).toMatchObject({ label: "Open" });
    });

    it("goes back to the list once the last report's merge has landed", async () => {
      vi.spyOn(api, "triageIssue").mockResolvedValue(saved);
      const { at } = await openFromInbox([current]);
      expect(at()).toBe("/projects/p1");
    });

    it("stays on the last report, unmerged, when its merge is refused", async () => {
      let refuse: (e: Error) => void = () => {};
      vi.spyOn(api, "triageIssue").mockReturnValue(new Promise((_, reject) => (refuse = reject)));
      const { host, at } = await openFromInbox([current]);
      const banner = () => host.querySelector('[aria-label="Merged report"]');
      // while it saves, the banner already names the report it went into
      expect(banner()?.textContent).toContain("Checkout form freezes on invalid coupon");

      await act(async () => {
        refuse(new Error("Network down"));
        await Promise.resolve();
      });
      await flush();
      expect(at()).toBe("/projects/p1/issues/iss-cur");
      expect(banner()).toBeNull();
      expect(host.querySelector("header")?.textContent).toContain("Network down");
    });
  });

  it("renders similar reports and Merged here labels as h2 headings even when similar is empty", async () => {
    const parent = makeIssue({ id: "parent", text: "Checkout button stays disabled" });
    const lookalike = makeIssue({ id: "sim-1", text: "Coupon apply button stops responding", status: "new" });
    const child = makeIssue({
      id: "child-1",
      text: "Submit does nothing on checkout",
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: "parent",
    });

    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([{ issue: lookalike, score: 0.78, reasons: ["same_page"] }]);
    vi.spyOn(api, "listMergedIssues").mockResolvedValue([child]);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <SimilarReports issue={parent} canMerge busy={false} onMergeInto={vi.fn()} onActivityChange={vi.fn()} />
        </MemoryRouter>,
      );
    });
    await flush();
    expect([...host.querySelectorAll("h2")].map((el) => el.textContent?.trim())).toEqual([
      "1 similar report",
      "Merged here · 1",
    ]);

    vi.spyOn(api, "getSimilarIssues").mockResolvedValue([]);
    vi.spyOn(api, "listMergedIssues").mockResolvedValue([child]);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <SimilarReports
            issue={makeIssue({ id: "parent-2", text: "Another issue" })}
            canMerge
            busy={false}
            onMergeInto={vi.fn()}
            onActivityChange={vi.fn()}
          />
        </MemoryRouter>,
      );
    });
    await flush();
    expect([...host.querySelectorAll("h2")].map((el) => el.textContent?.trim())).toEqual(["Merged here · 1"]);
  });
});
