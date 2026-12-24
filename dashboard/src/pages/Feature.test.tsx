import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, Outlet, RouterProvider, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Feature, FeatureDetail, Project } from "@tellfix/shared";

const getFeatureMock = vi.fn();
const listFeaturesMock = vi.fn();
const mergeFeatureMock = vi.fn();
const updateFeatureMock = vi.fn();
const deleteFeatureMock = vi.fn();

vi.mock("../lib/api", () => ({
  api: {
    getFeature: (...args: unknown[]) => getFeatureMock(...args),
    listFeatures: (...args: unknown[]) => listFeaturesMock(...args),
    mergeFeature: (...args: unknown[]) => mergeFeatureMock(...args),
    updateFeature: (...args: unknown[]) => updateFeatureMock(...args),
    deleteFeature: (...args: unknown[]) => deleteFeatureMock(...args),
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

async function mountFeature() {
  getFeatureMock.mockResolvedValue(SOURCE_FEATURE);
  listFeaturesMock.mockResolvedValue([SOURCE_FEATURE, TARGET_FEATURE]);

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  let pathname = "";

  const context: ProjectOutletContext = {
    project: PROJECT,
    projects: [PROJECT],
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
    { initialEntries: ["/projects/proj_1/features/feat_source"] },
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
  mergeFeatureMock.mockReset();
  updateFeatureMock.mockReset();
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
    getFeatureMock.mockResolvedValueOnce({ ...SOURCE_FEATURE, description: "Saved description" });

    await act(async () => findButton(host, "Save description")?.click());
    await flush();
    expect(updateFeatureMock).toHaveBeenCalledWith("feat_source", { description: "Saved description" });

    const backLink = host.querySelector<HTMLAnchorElement>('a[href="/projects/proj_1/features"]');
    await act(async () => backLink?.click());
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
