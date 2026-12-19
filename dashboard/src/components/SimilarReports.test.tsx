import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BackendModule, Issue, SimilarIssue } from "@tellfix/shared";

import { api } from "../lib/api";
import { ALL_MODULES, ModulesContext } from "../lib/modules";
import { TooltipProvider } from "./ui/tooltip";
import { IssueDetailPane } from "./IssueDetailPane";
import { SimilarReports } from "./SimilarReports";

const DEFAULT_MODULES: ReadonlySet<BackendModule> = new Set(ALL_MODULES);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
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

  it("shows inline error state with Retry when fetching similar or merged reports fails", async () => {
    const parent = makeIssue({ id: "parent" });
    const simSpy = vi
      .spyOn(api, "getSimilarIssues")
      .mockRejectedValueOnce(new Error("Network offline"))
      .mockResolvedValueOnce([{ issue: makeIssue({ id: "sim-1", text: "Recovered match" }), score: 0.9, reasons: ["same_page"] }]);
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

    expect(host.textContent).toContain("Network offline");
    const retryBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Retry");
    expect(retryBtn).toBeDefined();

    await act(async () => {
      retryBtn?.click();
      await Promise.resolve();
    });
    await flush();

    expect(simSpy).toHaveBeenCalledTimes(2);
    expect(host.textContent).not.toContain("Network offline");
    expect(host.textContent).toContain("Recovered match");
  });
});

describe("IssueDetailPane duplicate grouping", () => {
  async function mountPane(issue: Issue, opts: { modules?: ReadonlySet<BackendModule>; similar?: SimilarIssue[] } = {}) {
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
    vi.spyOn(api, "listMergedIssues").mockResolvedValue([]);
    vi.spyOn(api, "listFeatures").mockResolvedValue([]);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    const modules = opts.modules ?? DEFAULT_MODULES;

    await act(async () => {
      root.render(
        <ModulesContext.Provider value={modules}>
          <TooltipProvider>
            <MemoryRouter initialEntries={[`/projects/${issue.projectId}/issues/${issue.id}`]}>
              <Routes>
                <Route
                  path="/projects/:projectId/issues/:issueId"
                  element={<IssueDetailPane issueId={issue.id} projectId={issue.projectId} />}
                />
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ModulesContext.Provider>,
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
    const reopened: Issue = { ...mergedIssue, status: "open", closeReason: undefined, duplicateOf: undefined, duplicateTarget: undefined };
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
      { issue: makeIssue({ id: "feat-2", kind: "feature", text: "Dark theme please" }), score: 0.9, reasons: ["similar_text"] },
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
});
