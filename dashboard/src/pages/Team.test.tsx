import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project, Team as TeamSummary } from "@tellfix/shared";

vi.mock("@hono/auth-js/react", () => ({
  authConfigManager: { setConfig: vi.fn() },
  useSession: () => ({ data: { user: { email: "admin@acme.test", name: "Admin" } }, status: "authenticated" }),
}));

import { api } from "../lib/api";
import type { ProjectOutletContext } from "../lib/useProject";
import { StandaloneTeam, Team } from "./Team";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Acme Store",
    key: "pk_1",
    allowedOrigins: ["https://acme.test"],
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
    team: { id: "t1", name: "Acme Corp", role: "owner" },
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function LocationEcho() {
  const loc = useLocation();
  return <div data-testid="location">{loc.pathname}</div>;
}

function OutletHost({ context }: { context: ProjectOutletContext }) {
  return <Outlet context={context} />;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("Team settings Projects section", () => {
  it("lists the team's projects and lets an admin create a new project scoped to the team", async () => {
    const project = makeProject();
    const created = makeProject({
      id: "p2",
      name: "Acme Docs",
      allowedOrigins: ["https://docs.acme.test", "http://localhost:*"],
    });
    vi.spyOn(api, "listMembers").mockResolvedValue([
      {
        userId: "u1",
        email: "admin@acme.test",
        name: "Admin",
        image: null,
        role: "owner",
        joinedAt: "2026-01-01T00:00:00Z",
      },
    ]);
    vi.spyOn(api, "listInvites").mockResolvedValue([]);
    const createSpy = vi.spyOn(api, "createProject").mockResolvedValue(created);
    const addProject = vi.fn();

    const context: ProjectOutletContext = {
      project,
      projects: [project],
      addProject,
      setProject: vi.fn(),
      removeProject: vi.fn(),
      setTeamName: vi.fn(),
    };

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/projects/p1/team"]}>
          <Routes>
            <Route element={<OutletHost context={context} />}>
              <Route path="/projects/:projectId/team" element={<Team />} />
            </Route>
            <Route path="/projects/:projectId" element={<LocationEcho />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    await flush();

    const projectLink = host.querySelector<HTMLAnchorElement>('a[href="/projects/p1"]');
    expect(projectLink?.textContent).toBe("Acme Store");

    const nameInput = host.querySelector<HTMLInputElement>('input[placeholder="Project name - e.g. Acme Store"]');
    const domainInput = host.querySelector<HTMLInputElement>('input[placeholder="myapp.com or *.myapp.com"]');
    expect(nameInput).not.toBeNull();
    expect(domainInput).not.toBeNull();

    await act(async () => {
      if (nameInput) setInputValue(nameInput, "Acme Docs");
      if (domainInput) setInputValue(domainInput, "docs.acme.test");
    });

    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox).not.toBeNull();
    await act(async () => {
      checkbox?.click();
    });

    const form = nameInput?.closest("form");
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(createSpy).toHaveBeenCalledWith({
      name: "Acme Docs",
      teamId: "t1",
      allowedOrigins: ["https://docs.acme.test", "http://localhost:*"],
    });
    expect(addProject).toHaveBeenCalledWith(created);
    expect(host.querySelector('[data-testid="location"]')?.textContent).toBe("/projects/p2");
  });

  it("shows empty state and inline creation on StandaloneTeam for an invited admin", async () => {
    const emptyTeam: TeamSummary = {
      id: "t2",
      name: "Design Studio",
      role: "admin",
      createdAt: "2026-01-01T00:00:00Z",
    };
    const created = makeProject({
      id: "p-new",
      name: "Marketing Site",
      team: { id: "t2", name: "Design Studio", role: "admin" },
    });
    vi.spyOn(api, "listTeams").mockResolvedValue([emptyTeam]);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue([]);
    vi.spyOn(api, "listInvites").mockResolvedValue([]);
    const createSpy = vi.spyOn(api, "createProject").mockResolvedValue(created);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/teams/t2"]}>
          <Routes>
            <Route path="/teams/:teamId" element={<StandaloneTeam />} />
            <Route path="/projects/:projectId" element={<LocationEcho />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    await flush();

    expect(host.textContent).toContain("No projects yet.");

    const nameInput = host.querySelector<HTMLInputElement>('input[placeholder="Project name - e.g. Acme Store"]');
    expect(nameInput).not.toBeNull();
    await act(async () => {
      if (nameInput) setInputValue(nameInput, "Marketing Site");
    });
    await act(async () => {
      nameInput?.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(createSpy).toHaveBeenCalledWith({ name: "Marketing Site", teamId: "t2" });
    expect(host.querySelector('[data-testid="location"]')?.textContent).toBe("/projects/p-new");
  });

  it("hides the project creation form for member-only users", async () => {
    const emptyTeam: TeamSummary = {
      id: "t2",
      name: "Design Studio",
      role: "member",
      createdAt: "2026-01-01T00:00:00Z",
    };
    vi.spyOn(api, "listTeams").mockResolvedValue([emptyTeam]);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue([]);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/teams/t2"]}>
          <Routes>
            <Route path="/teams/:teamId" element={<StandaloneTeam />} />
          </Routes>
        </MemoryRouter>,
      );
    });
    await flush();

    expect(host.textContent).toContain("No projects yet.");
    expect(host.querySelector('input[placeholder="Project name - e.g. Acme Store"]')).toBeNull();
  });
});
