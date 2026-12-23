import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Feature, FeatureDetail, Project } from "@tellfix/shared";

const getFeatureMock = vi.fn();
const listFeaturesMock = vi.fn();
const mergeFeatureMock = vi.fn();
const listFeatureCommentsMock = vi.fn();
const createFeatureCommentMock = vi.fn();
const deleteFeatureCommentMock = vi.fn();

vi.mock("../lib/api", () => ({
  api: {
    getFeature: (...args: unknown[]) => getFeatureMock(...args),
    listFeatures: (...args: unknown[]) => listFeaturesMock(...args),
    mergeFeature: (...args: unknown[]) => mergeFeatureMock(...args),
    listFeatureComments: (...args: unknown[]) => listFeatureCommentsMock(...args),
    createFeatureComment: (...args: unknown[]) => createFeatureCommentMock(...args),
    deleteFeatureComment: (...args: unknown[]) => deleteFeatureCommentMock(...args),
  },
  isAuthRedirect: () => false,
}));

import type { ProjectOutletContext } from "../lib/useProject";
import { FeaturePage } from "./Feature";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
if (!HTMLElement.prototype.scrollIntoView) {
  HTMLElement.prototype.scrollIntoView = () => {};
}

const roots: Root[] = [];

const PROJECT: Project = {
  id: "proj_1",
  name: "Acme",
  key: "pk_1",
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
  team: { id: "team_1", name: "Acme", role: "owner" },
  createdAt: "2026-07-01T00:00:00.000Z",
};

const SOURCE_FEATURE: FeatureDetail = {
  id: "feat_source",
  projectId: "proj_1",
  title: "Dark mode toggle",
  description: "Old duplicate description",
  status: "under_review",
  isPublic: false,
  voteCount: 0,
  requestCount: 2,
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-02T00:00:00.000Z",
  requests: [],
};

const TARGET_FEATURE: Feature = {
  id: "feat_target",
  projectId: "proj_1",
  title: "Theme preferences",
  description: "Main theme feature",
  status: "planned",
  isPublic: false,
  voteCount: 0,
  requestCount: 5,
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-02T00:00:00.000Z",
};

function PathProbe({ onPath }: { onPath: (pathname: string) => void }) {
  onPath(useLocation().pathname);
  return null;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function findButton(host: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
}

async function mountFeature(projectOverride: Project = PROJECT) {
  getFeatureMock.mockResolvedValue(SOURCE_FEATURE);
  listFeaturesMock.mockResolvedValue([SOURCE_FEATURE, TARGET_FEATURE]);
  listFeatureCommentsMock.mockResolvedValue([]);

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  let pathname = "";

  const context: ProjectOutletContext = {
    project: projectOverride,
    projects: [projectOverride],
    setProject: vi.fn(),
    removeProject: vi.fn(),
    setTeamName: vi.fn(),
  };

  act(() => {
    root.render(
      <MemoryRouter initialEntries={["/projects/proj_1/features/feat_source"]}>
        <PathProbe onPath={(p) => (pathname = p)} />
        <Routes>
          <Route path="/projects/:projectId" element={<Outlet context={context} />}>
            <Route path="features/:featureId" element={<FeaturePage />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
  });
  await flush();

  return { host, pathname: () => pathname };
}

async function selectMergeTarget(host: HTMLElement) {
  const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Merge into"]');
  expect(trigger).not.toBeNull();
  await act(async () => {
    trigger?.focus();
    trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const option = [...document.querySelectorAll('[role="option"]')].find((el) =>
    el.textContent?.includes("Theme preferences"),
  );
  expect(option).toBeDefined();
  await act(async () => {
    option?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  getFeatureMock.mockReset();
  listFeaturesMock.mockReset();
  mergeFeatureMock.mockReset();
});

describe("Feature merge confirmation", () => {
  it("opens ConfirmDialog naming target feature, cancels without merging, and restores focus", async () => {
    const { host } = await mountFeature();
    await selectMergeTarget(host);

    const mergeBtn = findButton(host, "Merge");
    expect(mergeBtn?.disabled).toBe(false);
    mergeBtn?.focus();

    await act(async () => mergeBtn?.click());
    expect(mergeFeatureMock).not.toHaveBeenCalled();

    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Theme preferences");
    expect(dialog?.textContent).toContain("Dark mode toggle");
    expect(dialog?.textContent).toContain("deleted permanently");

    const cancelBtn = findButton(host, "Cancel");
    expect(document.activeElement).toBe(cancelBtn);

    await act(async () => cancelBtn?.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(mergeFeatureMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(mergeBtn);

    // Re-open and dismiss with Escape
    await act(async () => mergeBtn?.click());
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(mergeFeatureMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(mergeBtn);
  });

  it("shows busy state, stays open on merge error for retry, and navigates to target on success", async () => {
    const { host, pathname } = await mountFeature();
    await selectMergeTarget(host);

    await act(async () => findButton(host, "Merge")?.click());

    let rejectFirst: ((err: Error) => void) | null = null;
    mergeFeatureMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );

    const confirmBtn = findButton(host, "Merge feature");
    const cancelBtn = findButton(host, "Cancel");
    expect(confirmBtn).toBeDefined();

    await act(async () => confirmBtn?.click());
    expect(confirmBtn?.textContent?.trim()).toBe("Merging…");
    expect(confirmBtn?.disabled).toBe(true);
    expect(cancelBtn?.disabled).toBe(true);

    // Failure keeps dialog open with error and re-enabled controls
    await act(async () => {
      rejectFirst?.(new Error("Merge conflict"));
    });
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Merge conflict");
    expect(confirmBtn?.disabled).toBe(false);
    expect(cancelBtn?.disabled).toBe(false);

    // Retry succeeds and navigates to target feature
    mergeFeatureMock.mockResolvedValueOnce({ merged: true });
    await act(async () => confirmBtn?.click());
    await flush();

    expect(mergeFeatureMock).toHaveBeenLastCalledWith("feat_source", "feat_target");
    expect(pathname()).toBe("/projects/proj_1/features/feat_target");
  });

  it("lets team members read and reply to public comments and restricts delete to admins", async () => {
    const guestComment = {
      id: "c1",
      body: "Any ETA on this?",
      authorName: "Maya",
      authorKind: "guest" as const,
      createdAt: "2026-07-02T00:00:00.000Z",
      updatedAt: "2026-07-02T00:00:00.000Z",
    };
    const teamReply = {
      id: "c2",
      parentCommentId: "c1",
      body: "Shipping next sprint!",
      authorName: "Alex",
      authorKind: "team" as const,
      createdAt: "2026-07-03T00:00:00.000Z",
      updatedAt: "2026-07-03T00:00:00.000Z",
    };

    // Non-admin member can read and reply, but sees no Delete button
    const memberProject: Project = {
      ...PROJECT,
      portalAllowComments: true,
      team: { id: "team_1", name: "Acme", role: "member" },
    };
    getFeatureMock.mockResolvedValue(SOURCE_FEATURE);
    listFeaturesMock.mockResolvedValue([SOURCE_FEATURE, TARGET_FEATURE]);
    listFeatureCommentsMock.mockResolvedValueOnce([guestComment]);
    createFeatureCommentMock.mockResolvedValueOnce(teamReply);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    const ctx: ProjectOutletContext = {
      project: memberProject,
      projects: [memberProject],
      setProject: vi.fn(),
      removeProject: vi.fn(),
      setTeamName: vi.fn(),
    };
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/projects/proj_1/features/feat_source"]}>
          <Routes>
            <Route path="/projects/:projectId" element={<Outlet context={ctx} />}>
              <Route path="features/:featureId" element={<FeaturePage />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });
    await flush();

    expect(host.textContent).toContain("Any ETA on this?");
    expect(host.querySelector('button[aria-label="Delete comment by Maya"]')).toBeNull();

    await act(async () => findButton(host, "Reply")?.click());
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Public team reply"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setter?.call(textarea, "Shipping next sprint!");
      textarea?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => findButton(host, "Post reply")?.click());
    await flush();

    expect(createFeatureCommentMock).toHaveBeenCalledWith("feat_source", {
      body: "Shipping next sprint!",
      parentCommentId: "c1",
    });
    expect(host.textContent).toContain("Shipping next sprint!");

    // Admin sees Delete button and can remove a comment
    const adminProject: Project = { ...PROJECT, portalAllowComments: true };
    listFeatureCommentsMock.mockResolvedValueOnce([guestComment]);
    deleteFeatureCommentMock.mockResolvedValueOnce({ ok: true });
    const adminHost = document.body.appendChild(document.createElement("div"));
    const adminRoot = createRoot(adminHost);
    roots.push(adminRoot);
    const adminCtx: ProjectOutletContext = {
      project: adminProject,
      projects: [adminProject],
      setProject: vi.fn(),
      removeProject: vi.fn(),
      setTeamName: vi.fn(),
    };
    act(() => {
      adminRoot.render(
        <MemoryRouter initialEntries={["/projects/proj_1/features/feat_source"]}>
          <Routes>
            <Route path="/projects/:projectId" element={<Outlet context={adminCtx} />}>
              <Route path="features/:featureId" element={<FeaturePage />} />
            </Route>
          </Routes>
        </MemoryRouter>,
      );
    });
    await flush();

    const deleteBtn = adminHost.querySelector<HTMLButtonElement>('button[aria-label="Delete comment by Maya"]');
    expect(deleteBtn).not.toBeNull();
    await act(async () => deleteBtn?.click());
    await flush();
    expect(deleteFeatureCommentMock).toHaveBeenCalledWith("feat_source", "c1");
    expect(adminHost.textContent).not.toContain("Any ETA on this?");
  });
});
