import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, Project, ProjectInstallStatus } from "@tellfix/shared";

import { api } from "../lib/api";
import { ConfirmProvider } from "./ConfirmProvider";
import { LiveAnnouncerProvider } from "./ui/live-announcer";
import { VerifyInstallPanel } from "./VerifyInstallPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Acme Store",
    key: "pk_acme",
    allowedOrigins: ["https://prod.acmestore.com"],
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
    team: { id: "t1", name: "Acme", role: "owner" },
    createdAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

async function renderPanel(project: Project, onProjectChange = vi.fn()) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <ConfirmProvider>
          <VerifyInstallPanel project={project} onProjectChange={onProjectChange} showSettingsLink pollIntervalMs={0} />
        </ConfirmProvider>
      </MemoryRouter>,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  return { host, root, onProjectChange };
}

const recent = (msAgo: number) => new Date(Date.now() - msAgo).toISOString();

describe("VerifyInstallPanel", () => {
  it("shows verified origin and timestamp from the latest ping let in", async () => {
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({
      allowedOrigins: ["https://staging.acmestore.com"],
      lastOk: { origin: "https://staging.acmestore.com", seenAt: recent(0) },
      lastBlocked: null,
    });

    const { host } = await renderPanel(makeProject({ allowedOrigins: ["https://staging.acmestore.com"] }));
    expect(host.textContent).toContain("Verified on https://staging.acmestore.com");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector("a")?.getAttribute("href")).toBe("/projects/p1/settings?tab=general");
  });

  it("waits for the first ping", async () => {
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({ allowedOrigins: [], lastOk: null, lastBlocked: null });
    const { host } = await renderPanel(makeProject());
    expect(host.textContent).toContain("Waiting for the widget to load");
  });

  it("ignores a page turned away before the latest one let in", async () => {
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({
      allowedOrigins: ["https://prod.acmestore.com"],
      lastOk: { origin: "https://prod.acmestore.com", seenAt: recent(1_000) },
      lastBlocked: { origin: "https://acme-store.translate.goog", seenAt: recent(60_000) },
    });
    const { host } = await renderPanel(makeProject());
    expect(host.textContent).toContain("Verified on https://prod.acmestore.com");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect([...host.querySelectorAll("button")].some((b) => b.textContent === "Add origin")).toBe(false);
  });

  it("shows Origin not allowed with Add origin for admins, which asks before adding", async () => {
    const project = makeProject();
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({
      allowedOrigins: project.allowedOrigins,
      lastOk: null,
      lastBlocked: { origin: "http://localhost:3000", seenAt: recent(0) },
    });
    const updateSpy = vi.spyOn(api, "updateProject").mockResolvedValue({
      ...project,
      allowedOrigins: [...project.allowedOrigins, "http://localhost:3000"],
    });

    const { host, onProjectChange } = await renderPanel(project);
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Origin not allowed: http://localhost:3000");

    const addBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Add origin");
    expect(addBtn).toBeTruthy();

    // Anyone can send any Origin: nothing is added until the admin confirms in the dialog.
    act(() => addBtn?.click());
    const dialog = host.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("http://localhost:3000");
    const cancelBtn = [...dialog!.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Cancel",
    )!;
    act(() => cancelBtn.click());
    expect(updateSpy).not.toHaveBeenCalled();

    act(() => addBtn?.click());
    const confirmBtn = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent === "Add origin",
    )!;
    expect(confirmBtn.className).toContain("bg-brand");
    await act(async () => {
      confirmBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(updateSpy).toHaveBeenCalledWith("p1", {
      allowedOrigins: ["https://prod.acmestore.com", "http://localhost:3000"],
    });
    expect(onProjectChange).toHaveBeenCalledTimes(1);
  });

  it("hides Add origin button for non-admin members", async () => {
    const project = makeProject({ team: { id: "t1", name: "Acme", role: "member" } });
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({
      allowedOrigins: project.allowedOrigins,
      lastOk: null,
      lastBlocked: { origin: "http://localhost:3000", seenAt: recent(0) },
    });

    const { host } = await renderPanel(project);
    expect(host.textContent).toContain("Origin not allowed: http://localhost:3000");
    const addBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Add origin");
    expect(addBtn).toBeUndefined();
  });

  it("creates a sample without verifying the install and clears success on a failed retry", async () => {
    const project = makeProject();
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({ allowedOrigins: [], lastOk: null, lastBlocked: null });
    const sampleIssue: Issue = {
      id: "iss-sample-1",
      projectId: project.id,
      kind: "bug",
      status: "new",
      priority: "none",
      text: "Sample report: Apply promo code button throws a console error on the checkout page.",
      metadata: {
        url: "https://prod.acmestore.com/checkout",
        title: "Checkout",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "Chrome",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
      },
      createdAt: "2026-07-01T00:00:00.000Z",
    };
    const sampleSpy = vi.spyOn(api, "createSampleReport").mockResolvedValue(sampleIssue);

    const { host } = await renderPanel(project);
    const sendBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Create sample report"));
    expect(sendBtn).toBeDefined();

    await act(async () => {
      sendBtn?.click();
      await Promise.resolve();
    });

    expect(sampleSpy).toHaveBeenCalledWith("p1");
    expect(host.textContent).toContain("Sample report created.");
    const link = [...host.querySelectorAll("a")].find((a) => a.textContent?.includes("View sample report"));
    expect(link?.getAttribute("href")).toBe("/projects/p1/issues/iss-sample-1");
    expect(host.textContent).toContain("Waiting for the widget to load");
    expect(host.textContent).not.toContain("Verified");
    sampleSpy.mockRejectedValueOnce(new Error("Could not create sample"));
    await act(async () => sendBtn?.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Could not create sample");
    expect(host.textContent).not.toContain("Sample report created.");
    expect(host.querySelector('a[href*="/issues/"]')).toBeNull();
  });

  it("ignores a sample that arrives after switching projects", async () => {
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({ allowedOrigins: [], lastOk: null, lastBlocked: null });
    let finish!: (issue: Issue) => void;
    const pending = new Promise<Issue>((resolve) => {
      finish = resolve;
    });
    const create = vi.spyOn(api, "createSampleReport").mockReturnValueOnce(pending);
    const { host, root } = await renderPanel(makeProject());
    const sampleButton = () =>
      [...host.querySelectorAll("button")].find((b) => b.textContent === "Create sample report");
    act(() => sampleButton()?.click());
    expect(create).toHaveBeenCalledWith("p1");
    await act(async () => {
      root.render(
        <MemoryRouter>
          <VerifyInstallPanel project={makeProject({ id: "p2" })} pollIntervalMs={0} />
        </MemoryRouter>,
      );
    });
    expect(sampleButton()?.disabled).toBe(false);
    await act(async () => {
      finish({ id: "old-sample", projectId: "p1" } as Issue);
      await pending;
    });
    expect(host.querySelector('a[href*="/issues/"]')).toBeNull();
    expect(host.textContent).not.toContain("Sample report created.");
  });

  it("says nothing about an install verified before, whichever of its sites loads next", async () => {
    vi.useFakeTimers();
    try {
      const ok = (origin: string) => ({
        allowedOrigins: [],
        lastOk: { origin, seenAt: "2026-07-01T00:00:00.000Z" },
        lastBlocked: null,
      });
      const getStatus = vi
        .spyOn(api, "getInstallStatus")
        .mockResolvedValueOnce(ok("https://www.acmestore.com"))
        .mockResolvedValue(ok("https://app.acmestore.com"));
      const host = document.body.appendChild(document.createElement("div"));
      const root = createRoot(host);
      roots.push(root);
      await act(async () => {
        root.render(
          <MemoryRouter>
            <LiveAnnouncerProvider>
              <VerifyInstallPanel project={makeProject()} pollIntervalMs={5000} />
            </LiveAnnouncerProvider>
          </MemoryRouter>,
        );
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(getStatus).toHaveBeenCalledTimes(2);
      expect(host.textContent).toContain("Verified on https://app.acmestore.com");
      expect(host.querySelector('[data-live-announcer="polite"]')?.textContent?.trim()).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  it("announces waiting, verified transition once across polling ticks, added origin, and sample report via polite live regions", async () => {
    vi.useFakeTimers();
    try {
      const project = makeProject();
      const getStatus = vi
        .spyOn(api, "getInstallStatus")
        .mockResolvedValueOnce({ allowedOrigins: [], lastOk: null, lastBlocked: null })
        .mockResolvedValueOnce({
          allowedOrigins: project.allowedOrigins,
          lastOk: { origin: "https://prod.acmestore.com", seenAt: "2026-07-01T00:00:00.000Z" },
          lastBlocked: null,
        })
        .mockResolvedValueOnce({
          allowedOrigins: project.allowedOrigins,
          lastOk: { origin: "https://prod.acmestore.com", seenAt: "2026-07-01T00:00:05.000Z" },
          lastBlocked: null,
        });

      const host = document.body.appendChild(document.createElement("div"));
      const root = createRoot(host);
      roots.push(root);

      await act(async () => {
        root.render(
          <MemoryRouter>
            <LiveAnnouncerProvider>
              <VerifyInstallPanel project={project} pollIntervalMs={5000} />
            </LiveAnnouncerProvider>
          </MemoryRouter>,
        );
        await Promise.resolve();
      });

      const waitingStatus = host.querySelector('div[role="status"]:not([data-live-announcer])');
      expect(waitingStatus?.getAttribute("aria-live")).toBe("polite");
      expect(waitingStatus?.textContent).toContain("Waiting for the widget to load");

      // First 5000ms poll transitions from waiting -> verified: announces once.
      await act(async () => {
        vi.advanceTimersByTime(5000);
        await Promise.resolve();
        await Promise.resolve();
      });

      const polite = host.querySelector('[data-live-announcer="polite"]');
      const firstAnnouncement = polite?.textContent;
      expect(firstAnnouncement?.trim()).toBe("Verified on https://prod.acmestore.com.");
      // The live timeAgo row itself must not be role="status" so ticks do not re-announce.
      expect(host.querySelector('div[role="status"]:not([data-live-announcer])')).toBeNull();

      // Second 5000ms poll stays verified with a newer seenAt: must NOT re-announce
      // (LiveAnnouncerProvider toggles a trailing NBSP on every announce() call).
      await act(async () => {
        vi.advanceTimersByTime(5000);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(getStatus).toHaveBeenCalledTimes(3);
      expect(polite?.textContent).toBe(firstAnnouncement);

      // Creating a sample report renders a polite role="status" banner.
      vi.spyOn(api, "createSampleReport").mockResolvedValueOnce({
        id: "iss-sample-2",
        projectId: project.id,
      } as Issue);
      const sendBtn = [...host.querySelectorAll("button")].find((b) =>
        b.textContent?.includes("Create sample report"),
      )!;
      await act(async () => {
        sendBtn.focus();
        sendBtn.click();
        await Promise.resolve();
      });
      const sampleStatus = host.querySelector('div[role="status"]:not([data-live-announcer])');
      expect(sampleStatus?.getAttribute("aria-live")).toBe("polite");
      expect(sampleStatus?.textContent).toContain("Sample report created.");
      expect(document.activeElement).toBe(sendBtn);
    } finally {
      vi.useRealTimers();
    }
  });

  it("renders added-origin confirmation inside a polite role=status banner", async () => {
    const project = makeProject({ allowedOrigins: ["https://prod.acmestore.com", "http://localhost:3000"] });
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({
      allowedOrigins: project.allowedOrigins,
      lastOk: null,
      lastBlocked: { origin: "http://localhost:3000", seenAt: recent(0) },
    });

    const { host } = await renderPanel(project);
    const status = host.querySelector('div[role="status"]');
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.textContent).toContain("Added http://localhost:3000");
  });

  it("shows initial loading state while getInstallStatus is pending and transitions to verified", async () => {
    let resolveStatus!: (value: ProjectInstallStatus) => void;
    const pending = new Promise<ProjectInstallStatus>((resolve) => {
      resolveStatus = resolve;
    });
    vi.spyOn(api, "getInstallStatus").mockReturnValueOnce(pending);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ConfirmProvider>
            <VerifyInstallPanel project={makeProject()} pollIntervalMs={0} />
          </ConfirmProvider>
        </MemoryRouter>,
      );
    });

    const loading = host.querySelector('[data-slot="loading"][role="status"]');
    expect(loading?.textContent).toBe("Checking install status...");
    const checkBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Checking..."),
    );
    expect(checkBtn).toBeDefined();
    expect(checkBtn?.disabled).toBe(true);

    await act(async () => {
      resolveStatus({
        allowedOrigins: ["https://prod.acmestore.com"],
        lastOk: { origin: "https://prod.acmestore.com", seenAt: recent(0) },
        lastBlocked: null,
      });
      await pending;
    });

    expect(host.querySelector('[data-slot="loading"]')).toBeNull();
    expect(host.textContent).toContain("Verified on https://prod.acmestore.com");
    const enabledCheckBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Check again"),
    );
    expect(enabledCheckBtn).toBeDefined();
    expect(enabledCheckBtn?.disabled).toBe(false);
  });

  it("exits initial loading state and re-enables Check again when the initial check fails", async () => {
    let rejectStatus!: (reason: Error) => void;
    const pending = new Promise<ProjectInstallStatus>((_resolve, reject) => {
      rejectStatus = reject;
    });
    vi.spyOn(api, "getInstallStatus").mockReturnValueOnce(pending);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    await act(async () => {
      root.render(
        <MemoryRouter>
          <ConfirmProvider>
            <VerifyInstallPanel project={makeProject()} pollIntervalMs={0} />
          </ConfirmProvider>
        </MemoryRouter>,
      );
    });

    expect(host.querySelector('[data-slot="loading"]')?.textContent).toBe("Checking install status...");

    await act(async () => {
      rejectStatus(new Error("Could not reach server"));
      await pending.catch(() => {});
    });

    expect(host.querySelector('[data-slot="loading"]')).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Could not reach server");
    const checkBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Check again"),
    );
    expect(checkBtn).toBeDefined();
    expect(checkBtn?.disabled).toBe(false);
  });

  it("does not re-show initial loading or disable Check again during background polls", async () => {
    vi.useFakeTimers();
    try {
      let resolvePoll!: (value: ProjectInstallStatus) => void;
      const pendingPoll = new Promise<ProjectInstallStatus>((resolve) => {
        resolvePoll = resolve;
      });
      const getStatus = vi
        .spyOn(api, "getInstallStatus")
        .mockResolvedValueOnce({
          allowedOrigins: ["https://prod.acmestore.com"],
          lastOk: { origin: "https://prod.acmestore.com", seenAt: "2026-07-01T00:00:00.000Z" },
          lastBlocked: null,
        })
        .mockReturnValueOnce(pendingPoll);

      const host = document.body.appendChild(document.createElement("div"));
      const root = createRoot(host);
      roots.push(root);
      await act(async () => {
        root.render(
          <MemoryRouter>
            <ConfirmProvider>
              <VerifyInstallPanel project={makeProject()} pollIntervalMs={5000} />
            </ConfirmProvider>
          </MemoryRouter>,
        );
        await Promise.resolve();
      });

      expect(host.querySelector('[data-slot="loading"]')).toBeNull();
      expect(host.textContent).toContain("Verified on https://prod.acmestore.com");

      // Trigger background poll and keep it in flight.
      await act(async () => {
        vi.advanceTimersByTime(5000);
        await Promise.resolve();
      });

      expect(getStatus).toHaveBeenCalledTimes(2);
      expect(host.querySelector('[data-slot="loading"]')).toBeNull();
      expect(host.textContent).not.toContain("Checking install status...");
      expect(host.textContent).toContain("Verified on https://prod.acmestore.com");
      const checkBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes("Check again"),
      );
      expect(checkBtn).toBeDefined();
      expect(checkBtn?.disabled).toBe(false);

      await act(async () => {
        resolvePoll({
          allowedOrigins: ["https://prod.acmestore.com"],
          lastOk: { origin: "https://prod.acmestore.com", seenAt: "2026-07-01T00:00:05.000Z" },
          lastBlocked: null,
        });
        await pendingPoll;
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows initial loading state again when switching projects", async () => {
    let resolveSecond!: (value: ProjectInstallStatus) => void;
    const pendingSecond = new Promise<ProjectInstallStatus>((resolve) => {
      resolveSecond = resolve;
    });
    vi.spyOn(api, "getInstallStatus")
      .mockResolvedValueOnce({
        allowedOrigins: ["https://prod.acmestore.com"],
        lastOk: { origin: "https://prod.acmestore.com", seenAt: recent(0) },
        lastBlocked: null,
      })
      .mockReturnValueOnce(pendingSecond);

    const { host, root } = await renderPanel(makeProject({ id: "p1" }));
    expect(host.textContent).toContain("Verified on https://prod.acmestore.com");

    await act(async () => {
      root.render(
        <MemoryRouter>
          <ConfirmProvider>
            <VerifyInstallPanel project={makeProject({ id: "p2" })} pollIntervalMs={0} />
          </ConfirmProvider>
        </MemoryRouter>,
      );
    });

    expect(host.querySelector('[data-slot="loading"]')?.textContent).toBe("Checking install status...");
    const checkBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Checking..."),
    );
    expect(checkBtn?.disabled).toBe(true);

    await act(async () => {
      resolveSecond({ allowedOrigins: [], lastOk: null, lastBlocked: null });
      await pendingSecond;
    });

    expect(host.querySelector('[data-slot="loading"]')).toBeNull();
    expect(host.textContent).toContain("Waiting for the widget to load");
  });
});
