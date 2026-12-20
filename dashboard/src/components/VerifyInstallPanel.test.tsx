import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@tellfix/shared";

import { api } from "../lib/api";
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
        <VerifyInstallPanel project={project} onProjectChange={onProjectChange} showSettingsLink pollIntervalMs={0} />
      </MemoryRouter>,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  return { host, onProjectChange };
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
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);

    const { host, onProjectChange } = await renderPanel(project);
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Origin not allowed: http://localhost:3000");

    const addBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Add origin");
    expect(addBtn).toBeTruthy();

    // Anyone can send any Origin: nothing is added until the admin says so.
    await act(async () => {
      addBtn?.click();
      await Promise.resolve();
    });
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("http://localhost:3000"));
    expect(updateSpy).not.toHaveBeenCalled();

    await act(async () => {
      addBtn?.click();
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
});
