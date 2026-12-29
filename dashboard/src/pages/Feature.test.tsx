import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Feature, FeatureDetail, FeatureRequest, Project } from "@tellfix/shared";

const getFeatureMock = vi.fn();
const listFeaturesMock = vi.fn();
const updateFeatureMock = vi.fn();
const setIssueFeatureMock = vi.fn();
const mergeFeatureMock = vi.fn();
const deleteFeatureMock = vi.fn();
const listFeatureCommentsMock = vi.fn();
const createFeatureCommentMock = vi.fn();
const deleteFeatureCommentMock = vi.fn();

vi.mock("../lib/api", () => ({
  api: {
    getFeature: (...args: unknown[]) => getFeatureMock(...args),
    listFeatures: (...args: unknown[]) => listFeaturesMock(...args),
    updateFeature: (...args: unknown[]) => updateFeatureMock(...args),
    setIssueFeature: (...args: unknown[]) => setIssueFeatureMock(...args),
    mergeFeature: (...args: unknown[]) => mergeFeatureMock(...args),
    deleteFeature: (...args: unknown[]) => deleteFeatureMock(...args),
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

async function mountFeature(
  detail: FeatureDetail = SOURCE_FEATURE,
  project: Project = PROJECT,
  allFeatures: Feature[] = [detail, TARGET_FEATURE],
) {
  getFeatureMock.mockResolvedValue(detail);
  listFeaturesMock.mockResolvedValue(allFeatures);
  listFeatureCommentsMock.mockResolvedValue([]);

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  let pathname = "";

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
        path: "/projects/:projectId",
        element: (
          <>
            <PathProbe onPath={(p) => (pathname = p)} />
            <Outlet context={context} />
          </>
        ),
        children: [
          { path: "features", element: <div>Features list</div> },
          { path: "features/:featureId", element: <FeaturePage /> },
          { path: "issues/:issueId", element: <div>Issue detail</div> },
          { path: "settings", element: <div>Project settings</div> },
        ],
      },
    ],
    { initialEntries: [`/projects/${project.id}/features/${detail.id}`] },
  );

  act(() => {
    root.render(<RouterProvider router={router} />);
  });
  await flush();

  return { host, pathname: () => pathname, router };
}

async function editDescription(host: HTMLElement, value: string) {
  const textarea = host.querySelector<HTMLTextAreaElement>("textarea");
  expect(textarea).not.toBeNull();
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  await act(async () => {
    setter?.call(textarea, value);
    textarea?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return textarea!;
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
  updateFeatureMock.mockReset();
  setIssueFeatureMock.mockReset();
  mergeFeatureMock.mockReset();
  deleteFeatureMock.mockReset();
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
    const memberRouter = createMemoryRouter(
      [
        {
          path: "/projects/:projectId",
          element: <Outlet context={ctx} />,
          children: [{ path: "features/:featureId", element: <FeaturePage /> }],
        },
      ],
      { initialEntries: ["/projects/proj_1/features/feat_source"] },
    );
    act(() => {
      root.render(<RouterProvider router={memberRouter} />);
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
    const adminRouter = createMemoryRouter(
      [
        {
          path: "/projects/:projectId",
          element: <Outlet context={adminCtx} />,
          children: [{ path: "features/:featureId", element: <FeaturePage /> }],
        },
      ],
      { initialEntries: ["/projects/proj_1/features/feat_source"] },
    );
    act(() => {
      adminRoot.render(<RouterProvider router={adminRouter} />);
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

describe("Feature portal visibility and staging", () => {
  it("lets admins stage a feature as Public (portal off) while the portal is disabled", async () => {
    const staged: FeatureDetail = { ...SOURCE_FEATURE, isPublic: true };
    updateFeatureMock.mockResolvedValueOnce(staged);

    const { host } = await mountFeature({ ...SOURCE_FEATURE, isPublic: false }, { ...PROJECT, portalEnabled: false });

    const toggle = findButton(host, "Private");
    expect(toggle).toBeDefined();

    await act(async () => toggle?.click());
    await flush();

    expect(updateFeatureMock).toHaveBeenCalledWith("feat_source", { isPublic: true });
    expect(findButton(host, "Public (portal off)")).toBeDefined();
    expect(host.textContent).toContain("public portal is currently off");
    expect(host.querySelector('a[href="/projects/proj_1/settings"]')).not.toBeNull();
  });

  it("shows non-admin members a read-only Public indicator and muted live-portal note", async () => {
    const { host } = await mountFeature(
      { ...SOURCE_FEATURE, isPublic: true },
      {
        ...PROJECT,
        portalEnabled: true,
        portalSlug: "acme",
        sendResolutionEmail: true,
        team: { ...PROJECT.team, role: "member" },
      },
    );

    const toggles = [...host.querySelectorAll("button")].filter((b) => /^(Public|Private)/.test(b.textContent ?? ""));
    expect(toggles).toHaveLength(0);
    expect(host.textContent).toContain("Public");
    expect(host.textContent).toContain("Visible on the public portal.");
    expect(host.textContent).toContain("Shipped emails voters");
  });

  it("promises voter emails only when shipping would send them, and not that a hidden declined feature shows", async () => {
    const live: Project = { ...PROJECT, portalEnabled: true, portalSlug: "acme", sendResolutionEmail: true };
    const note = async (status: FeatureDetail["status"], project: Project) => {
      const { host } = await mountFeature({ ...SOURCE_FEATURE, isPublic: true, status }, project);
      return host.textContent;
    };
    expect(await note("planned", { ...live, sendResolutionEmail: false })).not.toContain("emails voters");
    expect(await note("shipped", live)).not.toContain("emails voters");

    const declined = await note("declined", live);
    expect(declined).toContain("the public portal hides declined features");
    expect(declined).not.toContain("Visible on the public portal");
    expect(await note("declined", { ...live, portalShowDeclined: true })).toContain("Visible on the public portal");
  });
});

describe("Feature unsaved description guard", () => {
  it("opens ConfirmDialog on dirty navigation, stays and preserves draft on Keep editing and Escape, and leaves on Discard changes", async () => {
    const { host, pathname } = await mountFeature();
    const textarea = await editDescription(host, "Updated unsaved description");

    const backLink = host.querySelector<HTMLAnchorElement>('a[href="/projects/proj_1/features"]');
    expect(backLink).not.toBeNull();

    await act(async () => backLink?.click());

    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Discard unsaved description?");
    expect(pathname()).toBe("/projects/proj_1/features/feat_source");

    const keepBtn = findButton(host, "Keep editing");
    expect(keepBtn).toBeDefined();
    expect(document.activeElement).toBe(keepBtn);

    await act(async () => keepBtn?.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(pathname()).toBe("/projects/proj_1/features/feat_source");
    expect(textarea.value).toBe("Updated unsaved description");

    // Re-trigger navigation and dismiss with Escape
    await act(async () => backLink?.click());
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(pathname()).toBe("/projects/proj_1/features/feat_source");
    expect(textarea.value).toBe("Updated unsaved description");

    // Re-trigger navigation and confirm discarding changes
    await act(async () => backLink?.click());
    const discardBtn = findButton(host, "Discard changes");
    expect(discardBtn).toBeDefined();
    await act(async () => discardBtn?.click());
    await flush();

    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(pathname()).toBe("/projects/proj_1/features");
  });

  it("allows navigation without prompting after clicking Save description or Cancel", async () => {
    const { host, pathname } = await mountFeature();
    await editDescription(host, "Temporary edit");

    // Cancel clears dirty state
    await act(async () => findButton(host, "Cancel")?.click());
    expect(host.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe(SOURCE_FEATURE.description);

    // Edit again and save
    await editDescription(host, "Saved description");
    updateFeatureMock.mockResolvedValueOnce({ ...SOURCE_FEATURE, description: "Saved description" });

    await act(async () => findButton(host, "Save description")?.click());
    await flush();
    expect(updateFeatureMock).toHaveBeenCalledWith("feat_source", { description: "Saved description" });

    const backLink = host.querySelector<HTMLAnchorElement>('a[href="/projects/proj_1/features"]');
    await act(async () => backLink?.click());
    await flush();

    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(pathname()).toBe("/projects/proj_1/features");
  });

  it("leaves without discarding once a save in flight lands, and stays blocked if it fails", async () => {
    const { host, pathname } = await mountFeature();
    await editDescription(host, "Saved while leaving");
    const backLink = host.querySelector<HTMLAnchorElement>('a[href="/projects/proj_1/features"]');

    let failSave: (e: Error) => void = () => {};
    updateFeatureMock.mockReturnValueOnce(new Promise((_, reject) => (failSave = reject)));
    await act(async () => findButton(host, "Save description")?.click());
    await act(async () => backLink?.click());
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => failSave(new Error("Save failed")));
    await flush();
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    expect(pathname()).toBe("/projects/proj_1/features/feat_source");
    await act(async () => findButton(host, "Keep editing")?.click());

    let finishSave: (f: Feature) => void = () => {};
    updateFeatureMock.mockReturnValueOnce(new Promise((resolve) => (finishSave = resolve)));
    await act(async () => findButton(host, "Save description")?.click());
    await act(async () => backLink?.click());
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => finishSave({ ...SOURCE_FEATURE, description: "Saved while leaving" }));
    await flush();
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(pathname()).toBe("/projects/proj_1/features");
  });

  it("does not block same-location state updates while dirty", async () => {
    const { host, pathname, router } = await mountFeature();
    await editDescription(host, "Dirty draft");

    await act(async () => {
      await router.navigate("/projects/proj_1/features/feat_source", { state: { back: "/projects/proj_1/features" } });
    });

    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(pathname()).toBe("/projects/proj_1/features/feat_source");
  });

  it("bypasses unsaved description prompt when merging or deleting a feature", async () => {
    // Merge bypass
    const first = await mountFeature();
    await editDescription(first.host, "Unsaved before merge");
    await selectMergeTarget(first.host);

    await act(async () => findButton(first.host, "Merge")?.click());
    mergeFeatureMock.mockResolvedValueOnce({ merged: true });
    await act(async () => findButton(first.host, "Merge feature")?.click());
    await flush();

    expect(first.host.querySelector('[role="dialog"]')).toBeNull();
    expect(first.pathname()).toBe("/projects/proj_1/features/feat_target");

    // Delete bypass
    const second = await mountFeature();
    await editDescription(second.host, "Unsaved before delete");
    deleteFeatureMock.mockResolvedValueOnce(undefined);

    await act(async () => findButton(second.host, "Delete")?.click());
    await act(async () => findButton(second.host, "Delete feature")?.click());
    await flush();

    expect(deleteFeatureMock).toHaveBeenCalledWith("feat_source");
    expect(second.host.querySelector('[role="dialog"]')).toBeNull();
    expect(second.pathname()).toBe("/projects/proj_1/features");
  });

  it("prevents beforeunload only while the description is dirty", async () => {
    const { host } = await mountFeature();

    const cleanEvent = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(cleanEvent);
    expect(cleanEvent.defaultPrevented).toBe(false);

    await editDescription(host, "Unsaved draft");
    const dirtyEvent = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirtyEvent);
    expect(dirtyEvent.defaultPrevented).toBe(true);

    await act(async () => findButton(host, "Cancel")?.click());
    const afterCancelEvent = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(afterCancelEvent);
    expect(afterCancelEvent.defaultPrevented).toBe(false);
  });
});

describe("Feature requests projection, pagination, and inline updates", () => {
  it("renders reporter identity, highlight fields, text/transcript fallbacks, Voice note vs No words, total requestCount, and Load more", async () => {
    const page1Requests: FeatureRequest[] = [
      {
        id: "req_1",
        createdAt: "2026-07-02T00:00:00.000Z",
        importance: "critical",
        text: "Please add dark mode",
        audioTranscript: "Ignored because text exists",
        hasAudio: true,
        metadata: {
          identity: { name: "Ada Lovelace", email: "ada@example.com" },
          fields: [{ label: "Plan", value: "Enterprise", highlight: true }],
        },
      },
      {
        id: "req_2",
        createdAt: "2026-07-01T12:00:00.000Z",
        audioTranscript: "Spoken dark mode request",
        videoTranscript: "Ignored because audioTranscript exists",
        hasAudio: true,
        metadata: {
          identity: { email: "grace@example.com" },
        },
      },
      {
        id: "req_3",
        createdAt: "2026-07-01T08:00:00.000Z",
        videoTranscript: "Video transcript fallback",
        hasAudio: false,
        metadata: {},
      },
    ];
    const page2Requests: FeatureRequest[] = [
      {
        id: "req_4",
        createdAt: "2026-07-01T04:00:00.000Z",
        hasAudio: true,
        metadata: {},
      },
      {
        id: "req_5",
        createdAt: "2026-07-01T01:00:00.000Z",
        hasAudio: false,
        metadata: {},
      },
    ];

    const page1: FeatureDetail = {
      ...SOURCE_FEATURE,
      requestCount: 5,
      requests: page1Requests,
      nextCursor: "cursor_page_2",
    };
    const page2: FeatureDetail = {
      ...SOURCE_FEATURE,
      requestCount: 5,
      requests: page2Requests,
    };

    const { host } = await mountFeature(page1);

    expect(host.textContent).toContain("Requests · 5");
    expect(host.textContent).toContain("Ada Lovelace");
    expect(host.textContent).toContain("Enterprise");
    expect(host.textContent).toContain("Please add dark mode");
    expect(host.textContent).not.toContain("Ignored because text exists");
    expect(host.textContent).toContain("grace@example.com");
    expect(host.textContent).toContain("Spoken dark mode request");
    expect(host.textContent).toContain("Anonymous");
    expect(host.textContent).toContain("Video transcript fallback");
    expect(host.textContent).toContain("Showing 3 of 5 requests");

    const loadMoreBtn = findButton(host, "Load more");
    expect(loadMoreBtn).toBeDefined();

    getFeatureMock.mockResolvedValueOnce(page2);
    await act(async () => loadMoreBtn?.click());
    await flush();

    expect(getFeatureMock).toHaveBeenCalledTimes(2);
    expect(getFeatureMock).toHaveBeenLastCalledWith("feat_source", { cursor: "cursor_page_2" });
    expect(host.textContent).toContain("Voice note");
    expect(host.textContent).toContain("No words");
    expect(host.querySelectorAll("ul li")).toHaveLength(5);
    expect(findButton(host, "Load more")).toBeUndefined();
  });

  it("applies inline title, description, status, and visibility edits directly without refetching getFeature", async () => {
    const portalProject: Project = { ...PROJECT, portalEnabled: true };
    const initial: FeatureDetail = {
      ...SOURCE_FEATURE,
      requestCount: 2,
      requests: [
        {
          id: "req_a",
          createdAt: "2026-07-02T00:00:00.000Z",
          text: "Keep me visible",
          hasAudio: false,
          metadata: {},
        },
      ],
      nextCursor: "cursor_next",
    };

    const { host } = await mountFeature(initial, portalProject);
    expect(getFeatureMock).toHaveBeenCalledTimes(1);

    const baseFeature: Feature = {
      id: SOURCE_FEATURE.id,
      projectId: SOURCE_FEATURE.projectId,
      title: SOURCE_FEATURE.title,
      description: SOURCE_FEATURE.description,
      status: SOURCE_FEATURE.status,
      isPublic: SOURCE_FEATURE.isPublic,
      voteCount: SOURCE_FEATURE.voteCount,
      requestCount: SOURCE_FEATURE.requestCount,
      createdAt: SOURCE_FEATURE.createdAt,
      updatedAt: SOURCE_FEATURE.updatedAt,
    };
    // 1. Title edit
    const titleInput = host.querySelector<HTMLInputElement>('input[aria-label="Title"]')!;
    updateFeatureMock.mockResolvedValueOnce({ ...baseFeature, title: "Dark theme" });
    await act(async () => {
      titleInput.focus();
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(titleInput, "Dark theme");
      titleInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      titleInput.blur();
    });
    await flush();
    expect(updateFeatureMock).toHaveBeenCalledWith("feat_source", { title: "Dark theme" });
    expect(titleInput.value).toBe("Dark theme");

    // 2. Description edit
    const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
    updateFeatureMock.mockResolvedValueOnce({
      ...baseFeature,
      title: "Dark theme",
      description: "Updated description",
    });
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "Updated description");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const saveDescBtn = findButton(host, "Save description");
    expect(saveDescBtn).toBeDefined();
    await act(async () => saveDescBtn?.click());
    await flush();
    expect(updateFeatureMock).toHaveBeenCalledWith("feat_source", { description: "Updated description" });
    expect(findButton(host, "Save description")).toBeUndefined();

    // 3. Visibility toggle
    const visibilityBtn = findButton(host, "Private");
    expect(visibilityBtn).toBeDefined();
    updateFeatureMock.mockResolvedValueOnce({
      ...baseFeature,
      title: "Dark theme",
      description: "Updated description",
      isPublic: true,
    });
    await act(async () => visibilityBtn?.click());
    await flush();
    expect(updateFeatureMock).toHaveBeenCalledWith("feat_source", { isPublic: true });
    expect(findButton(host, "Public on portal")).toBeDefined();

    // 4. Status change
    const statusTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="Status"]')!;
    updateFeatureMock.mockResolvedValueOnce({
      ...baseFeature,
      title: "Dark theme",
      description: "Updated description",
      isPublic: true,
      status: "planned",
    });
    await act(async () => {
      statusTrigger.focus();
      statusTrigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const plannedOption = [...document.querySelectorAll('[role="option"]')].find(
      (el) => el.textContent?.trim() === "Planned",
    );
    expect(plannedOption).toBeDefined();
    await act(async () => {
      plannedOption?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await flush();
    expect(updateFeatureMock).toHaveBeenCalledWith("feat_source", { status: "planned" });

    // None of the four inline edits triggered a redundant GET /api/features/:id, and the request list stayed intact
    expect(getFeatureMock).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Keep me visible");
  });

  it("drops the old description once it is cleared and saved", async () => {
    const initial: FeatureDetail = { ...SOURCE_FEATURE, description: "Old words" };
    const { host } = await mountFeature(initial);
    const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(textarea.value).toBe("Old words");

    // As the API answers: a feature without a description has no such key.
    const cleared: Feature = {
      id: initial.id,
      projectId: initial.projectId,
      title: initial.title,
      status: initial.status,
      isPublic: initial.isPublic,
      voteCount: initial.voteCount,
      requestCount: initial.requestCount,
      createdAt: initial.createdAt,
      updatedAt: "2026-07-03T00:00:00.000Z",
    };
    updateFeatureMock.mockResolvedValueOnce(cleared);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(textarea, "");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => findButton(host, "Save description")?.click());
    await flush();

    expect(updateFeatureMock).toHaveBeenCalledWith("feat_source", { description: null });
    expect(textarea.value).toBe("");
    expect(findButton(host, "Save description")).toBeUndefined();
  });

  it("detaches a request locally and decrements requestCount without refetching getFeature", async () => {
    const initial: FeatureDetail = {
      ...SOURCE_FEATURE,
      requestCount: 2,
      requests: [
        {
          id: "req_detach",
          createdAt: "2026-07-02T00:00:00.000Z",
          text: "Wrong feature",
          hasAudio: false,
          metadata: {},
        },
        {
          id: "req_keep",
          createdAt: "2026-07-01T00:00:00.000Z",
          text: "Right feature",
          hasAudio: false,
          metadata: {},
        },
      ],
    };

    const { host } = await mountFeature(initial);
    setIssueFeatureMock.mockResolvedValueOnce({});

    const removeButtons = [...host.querySelectorAll("button")].filter(
      (b) => b.textContent?.trim() === "Not this feature",
    );
    expect(removeButtons).toHaveLength(2);
    await act(async () => removeButtons[0]?.click());
    await flush();

    expect(setIssueFeatureMock).toHaveBeenCalledWith("req_detach", null);
    expect(getFeatureMock).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Requests · 1");
    expect(host.textContent).not.toContain("Wrong feature");
    expect(host.textContent).toContain("Right feature");
  });
});
