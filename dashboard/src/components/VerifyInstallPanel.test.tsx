import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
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
        <VerifyInstallPanel
          project={project}
          onProjectChange={onProjectChange}
          showSettingsLink
          pollIntervalMs={0}
        />
      </MemoryRouter>,
    );
  });
  await act(async () => {
    await Promise.resolve();
  });
  return { host, onProjectChange };
}

describe("VerifyInstallPanel", () => {
  it("shows verified origin and timestamp when lastSignal is ok", async () => {
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({
      allowedOrigins: ["https://staging.acmestore.com"],
      lastSignal: {
        origin: "https://staging.acmestore.com",
        seenAt: new Date().toISOString(),
        outcome: "ok",
      },
    });

    const { host } = await renderPanel(makeProject({ allowedOrigins: ["https://staging.acmestore.com"] }));
    expect(host.textContent).toContain("Verified on https://staging.acmestore.com");
    expect(host.textContent).toContain("Manage allowed domains in Settings");
  });

  it("shows red Origin not allowed error and one-click Add origin for admins", async () => {
    const project = makeProject();
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({
      allowedOrigins: project.allowedOrigins,
      lastSignal: {
        origin: "http://localhost:3000",
        seenAt: new Date().toISOString(),
        outcome: "origin_blocked",
      },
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
      lastSignal: {
        origin: "http://localhost:3000",
        seenAt: new Date().toISOString(),
        outcome: "origin_blocked",
      },
    });

    const { host } = await renderPanel(project);
    expect(host.textContent).toContain("Origin not allowed: http://localhost:3000");
    const addBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Add origin");
    expect(addBtn).toBeUndefined();
  });
});
