import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Team } from "@tellfix/shared";

vi.mock("@hono/auth-js/react", () => ({
  authConfigManager: { setConfig: vi.fn() },
  signOut: vi.fn(),
  useSession: () => ({ data: { user: { email: "member@acme.test", name: "Member" } }, status: "authenticated" }),
}));

import { api } from "../lib/api";
import { clearBootCache } from "../lib/boot-cache";
import { Home } from "./Home";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  clearBootCache();
  vi.restoreAllMocks();
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

function renderHome() {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(
      <MemoryRouter>
        <Home />
      </MemoryRouter>,
    );
  });
  return host;
}

describe("Home member empty state", () => {
  it("shows a member empty state with team link and personal opt-in for member-only users", async () => {
    const memberTeam: Team = { id: "t1", name: "Acme Corp", role: "member", createdAt: "2026-01-01T00:00:00Z" };
    vi.spyOn(api, "getMe").mockResolvedValue({ modules: ["teams"] });
    vi.spyOn(api, "myInvites").mockResolvedValue([]);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listTeams").mockResolvedValue([memberTeam]);

    const host = renderHome();
    await flush();

    expect(host.querySelector("h1")?.textContent).toBe("No projects in Acme Corp yet");
    expect(host.textContent).toContain("Ask a team admin to create the first project.");
    expect(host.querySelector('a[href="/teams/t1"]')?.textContent).toBe("View team");
    expect(host.querySelector('input[placeholder*="Project name"]')).toBeNull();

    const optIn = [...host.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Create a project of your own instead"),
    );
    expect(optIn).toBeDefined();
    await act(async () => {
      optIn?.click();
    });

    expect(host.querySelector("h1")?.textContent).toBe("Create your project");
    expect(host.textContent).toContain("It goes in a new team of your own, on your own plan or trial.");
    expect(host.querySelector('input[placeholder*="Project name"]')).not.toBeNull();
  });

  it("doesn't call a team empty when its plan has ended, nor put a project in it", async () => {
    const ended: Team = {
      id: "t1",
      name: "Acme Corp",
      role: "admin",
      createdAt: "2026-01-01T00:00:00Z",
      planEnded: true,
    };
    vi.spyOn(api, "getMe").mockResolvedValue({ modules: ["teams"] });
    vi.spyOn(api, "myInvites").mockResolvedValue([]);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listTeams").mockResolvedValue([ended]);

    const host = renderHome();
    await flush();

    expect(host.querySelector("h1")?.textContent).toBe("Create your project");
    expect(host.textContent).not.toContain("No projects in");
  });

  it("shows the team project form directly for admins of an empty team", async () => {
    const adminTeam: Team = { id: "t2", name: "Design Studio", role: "admin", createdAt: "2026-01-01T00:00:00Z" };
    vi.spyOn(api, "getMe").mockResolvedValue({ modules: ["teams"] });
    vi.spyOn(api, "myInvites").mockResolvedValue([]);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listTeams").mockResolvedValue([adminTeam]);

    const host = renderHome();
    await flush();

    expect(host.querySelector("h1")?.textContent).toBe("Create a project in Design Studio");
    expect(host.querySelector('input[placeholder*="Project name"]')).not.toBeNull();
  });
});
