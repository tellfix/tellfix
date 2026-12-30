import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CreatedTeamInviteLink,
  Project,
  Team as TeamSummary,
  TeamInvite,
  TeamInviteLink,
  TeamMember,
} from "@tellfix/shared";

import { api } from "../lib/api";
import type { ProjectOutletContext } from "../lib/useProject";
import { StandaloneTeam, Team } from "./Team";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@hono/auth-js/react", () => ({
  authConfigManager: { setConfig: () => {} },
  signOut: vi.fn(),
  useSession: () => ({
    data: { user: { name: "Alex Rivera", email: "alex@acme.io" } },
    status: "authenticated",
  }),
}));

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const TEAM: TeamSummary = {
  id: "team-1",
  name: "Acme",
  role: "admin",
  createdAt: "2026-07-01T00:00:00.000Z",
};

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
  team: { id: "team_1", name: "Acme Team", role: "owner" },
  createdAt: "2026-07-01T00:00:00.000Z",
};

const MEMBERS: TeamMember[] = [
  {
    userId: "u-1",
    email: "alex@acme.io",
    name: "Alex Rivera",
    image: null,
    role: "admin",
    joinedAt: "2026-07-01T00:00:00.000Z",
  },
];

const OWNER_MEMBERS: TeamMember[] = [
  {
    userId: "u_1",
    email: "alex@acme.io",
    name: "Owner",
    image: null,
    role: "owner",
    joinedAt: "2026-07-01T00:00:00.000Z",
  },
];

const EXISTING_INVITE: TeamInvite = {
  id: "inv-existing",
  email: "pending@acme.io",
  role: "member",
  url: "https://app.tellfix.test/invite/inv-existing",
  expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  createdAt: "2026-12-19T00:00:00.000Z",
};

const INVITE: TeamInvite = {
  id: "inv_1",
  email: "newbie@acme.test",
  role: "member",
  url: "https://app.tellfix.test/invites/tok_1",
  createdAt: "2026-07-01T00:00:00.000Z",
  expiresAt: new Date(Date.now() + 7 * 86400_000).toISOString(),
};

const EXISTING_LINK: TeamInviteLink = {
  id: "link-1",
  role: "member",
  expiresAt: "2026-12-27T00:00:00.000Z",
  maxUses: 10,
  useCount: 2,
  revokedAt: null,
  createdAt: "2026-12-19T00:00:00.000Z",
};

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
    portalEnabled: false,
    portalSlug: null,
    portalShowDeclined: false,
    portalAllowSubmissions: false,
    portalAllowComments: false,
    team: { id: "t1", name: "Acme Corp", role: "owner" },
    createdAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function setNativeValue(el: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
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

function findButton(host: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
}

/** The form is behind a button, so the page isn't mostly form. */
const openProjectForm = (host: HTMLElement) =>
  act(() => [...host.querySelectorAll("button")].find((b) => b.textContent === "New project")?.click());

async function renderTeam() {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={["/teams/team-1"]}>
        <Routes>
          <Route path="/teams/:teamId" element={<StandaloneTeam />} />
        </Routes>
      </MemoryRouter>,
    );
  });
  await flush();
  return host;
}

async function mountProjectTeam() {
  vi.spyOn(api, "listMembers").mockResolvedValue(OWNER_MEMBERS);
  const listInvites = vi.spyOn(api, "listInvites").mockResolvedValue([INVITE]);
  vi.spyOn(api, "listTeamInviteLinks").mockResolvedValue([]);
  const revokeInvite = vi.spyOn(api, "revokeInvite");

  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);

  const context: ProjectOutletContext = {
    project: PROJECT,
    projects: [PROJECT],
    addProject: vi.fn(),
    setProject: vi.fn(),
    removeProject: vi.fn(),
    setTeamName: vi.fn(),
  };

  act(() => {
    root.render(
      <MemoryRouter initialEntries={["/projects/proj_1/team"]}>
        <Routes>
          <Route path="/projects/:projectId" element={<Outlet context={context} />}>
            <Route path="team" element={<Team />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
  });
  await flush();
  return { host, listInvites, revokeInvite };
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
        email: "alex@acme.io",
        name: "Alex Rivera",
        image: null,
        role: "owner",
        joinedAt: "2026-01-01T00:00:00Z",
      },
    ]);
    vi.spyOn(api, "listInvites").mockResolvedValue([]);
    vi.spyOn(api, "listTeamInviteLinks").mockResolvedValue([]);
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

    expect(host.querySelector('input[placeholder="Project name - e.g. Acme Store"]')).toBeNull();
    openProjectForm(host);
    const nameInput = host.querySelector<HTMLInputElement>('input[placeholder="Project name - e.g. Acme Store"]');
    const domainInput = host.querySelector<HTMLInputElement>('input[placeholder="myapp.com or *.myapp.com"]');
    expect(nameInput).not.toBeNull();
    expect(domainInput).not.toBeNull();

    await act(async () => {
      if (nameInput) setNativeValue(nameInput, "Acme Docs");
      if (domainInput) setNativeValue(domainInput, "docs.acme.test");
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
    vi.spyOn(api, "listTeamInviteLinks").mockResolvedValue([]);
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

    expect(host.querySelector('input[placeholder="Project name - e.g. Acme Store"]')).toBeNull();
    openProjectForm(host);
    const nameInput = host.querySelector<HTMLInputElement>('input[placeholder="Project name - e.g. Acme Store"]');
    expect(nameInput).not.toBeNull();
    await act(async () => {
      if (nameInput) setNativeValue(nameInput, "Marketing Site");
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
    expect([...host.querySelectorAll("button")].some((b) => b.textContent === "New project")).toBe(false);
  });
});

describe("Team page bulk invites and shareable links", () => {
  it("submits multiple emails in one batch request, shows summary and fallback links, and preserves single resend", async () => {
    vi.spyOn(api, "listTeams").mockResolvedValue([TEAM]);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue(MEMBERS);
    vi.spyOn(api, "listInvites").mockResolvedValue([EXISTING_INVITE]);
    vi.spyOn(api, "listTeamInviteLinks").mockResolvedValue([EXISTING_LINK]);
    const createInvitesBatch = vi.spyOn(api, "createInvitesBatch").mockResolvedValue({
      results: [
        {
          email: "sam@acme.io",
          status: "invited",
          emailed: false,
          invite: {
            id: "inv-sam",
            email: "sam@acme.io",
            role: "member",
            url: "https://app.tellfix.test/invite/inv-sam",
            expiresAt: "2026-12-27T00:00:00.000Z",
            createdAt: "2026-12-20T00:00:00.000Z",
          },
        },
        { email: "alex@acme.io", status: "already_member" },
        { email: "bad-email", status: "invalid", error: "Invalid email address" },
      ],
    });
    const createInvite = vi.spyOn(api, "createInvite").mockResolvedValue({
      invite: EXISTING_INVITE,
      emailed: true,
    });

    const host = await renderTeam();

    const textarea = host.querySelector("textarea");
    expect(textarea).not.toBeNull();
    await act(async () => {
      if (textarea) setNativeValue(textarea, "sam@acme.io, alex@acme.io\nbad-email");
    });

    const submit = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Invite (3)"));
    expect(submit).toBeDefined();
    await act(async () => {
      submit?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(createInvitesBatch).toHaveBeenCalledWith("team-1", ["sam@acme.io", "alex@acme.io", "bad-email"], "member");
    expect(host.textContent).toContain("1 invite created, not emailed");
    // The one that failed stays, to correct.
    expect(host.querySelector("textarea")?.value).toBe("bad-email");
    expect(host.textContent).toContain("1 already in team");
    expect(host.textContent).toContain("1 failed");
    expect(host.textContent).toContain("https://app.tellfix.test/invite/inv-sam");

    // Existing single-invite resend button still calls api.createInvite.
    const resend = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Resend");
    expect(resend).toBeDefined();
    await act(async () => {
      resend?.click();
    });
    expect(createInvite).toHaveBeenCalledWith("team-1", "pending@acme.io", "member");
  });

  it("creates, displays once, and revokes shareable team invite links", async () => {
    vi.spyOn(api, "listTeams").mockResolvedValue([TEAM]);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue(MEMBERS);
    vi.spyOn(api, "listInvites").mockResolvedValue([]);
    let links = [EXISTING_LINK];
    vi.spyOn(api, "listTeamInviteLinks").mockImplementation(async () => links);
    const created: CreatedTeamInviteLink = {
      id: "link-new",
      role: "member",
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      maxUses: null,
      useCount: 0,
      revokedAt: null,
      createdAt: "2026-12-20T00:00:00.000Z",
      token: "tfi_secret",
      url: "https://app.tellfix.test/join/tfi_secret",
    };
    const createLink = vi.spyOn(api, "createTeamInviteLink").mockImplementation(async () => {
      links = [created, ...links];
      return created;
    });
    const revokeLink = vi.spyOn(api, "revokeTeamInviteLink").mockImplementation(async (_, id) => {
      links = links.map((l) => (l.id === id ? { ...l, revokedAt: "2026-12-20T00:00:00.000Z" } : l));
      return { ...EXISTING_LINK, id };
    });

    const host = await renderTeam();

    const createBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Create link");
    expect(createBtn).toBeDefined();
    await act(async () => {
      createBtn?.click();
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(createLink).toHaveBeenCalledWith("team-1", { expiresInDays: 7, maxUses: null });
    expect(host.textContent).toContain("https://app.tellfix.test/join/tfi_secret");
    expect(host.textContent).toContain("2 / 10 uses");

    const revokeBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Revoke");
    expect(revokeBtn).toBeDefined();
    await act(async () => {
      revokeBtn?.click();
    });
    expect(revokeLink).not.toHaveBeenCalled();

    const confirmBtn = findButton(host, "Revoke link");
    expect(confirmBtn).toBeDefined();
    await act(async () => {
      confirmBtn?.click();
    });
    // The new link is listed first. Revoked, it is no longer offered to copy.
    expect(revokeLink).toHaveBeenCalledWith("team-1", "link-new");
    await flush();
    expect(host.textContent).not.toContain("https://app.tellfix.test/join/tfi_secret");
    expect(host.textContent).toContain("Revoked");
  });

  it("renders Revoke only on active shareable invite links", async () => {
    vi.spyOn(api, "listTeams").mockResolvedValue([TEAM]);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue(MEMBERS);
    vi.spyOn(api, "listInvites").mockResolvedValue([]);
    const activeLink: TeamInviteLink = {
      id: "link-active",
      role: "member",
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      maxUses: 5,
      useCount: 1,
      revokedAt: null,
      createdAt: "2026-12-20T00:00:00.000Z",
    };
    const expiredLink: TeamInviteLink = {
      id: "link-expired",
      role: "member",
      expiresAt: "2020-01-01T00:00:00.000Z",
      maxUses: null,
      useCount: 2,
      revokedAt: null,
      createdAt: "2019-12-20T00:00:00.000Z",
    };
    const exhaustedLink: TeamInviteLink = {
      id: "link-exhausted",
      role: "member",
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      maxUses: 5,
      useCount: 5,
      revokedAt: null,
      createdAt: "2026-12-20T00:00:00.000Z",
    };
    const revokedLink: TeamInviteLink = {
      id: "link-revoked",
      role: "member",
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      maxUses: null,
      useCount: 0,
      revokedAt: "2026-12-21T00:00:00.000Z",
      createdAt: "2026-12-20T00:00:00.000Z",
    };
    vi.spyOn(api, "listTeamInviteLinks").mockResolvedValue([activeLink, expiredLink, exhaustedLink, revokedLink]);

    const host = await renderTeam();
    const linksSection = [...host.querySelectorAll("section")].find(
      (s) => s.querySelector("h2")?.textContent === "Shareable invite links",
    );
    expect(linksSection).toBeDefined();

    const rows = [...(linksSection?.querySelectorAll("li") ?? [])];
    expect(rows).toHaveLength(4);
    expect(rows[0]?.textContent).toContain("Active");
    expect(rows[0]?.textContent).toContain("Revoke");
    expect(rows[1]?.textContent).toContain("Expired");
    expect(rows[1]?.querySelector("button")).toBeNull();
    expect(rows[2]?.textContent).toContain("Limit reached");
    expect(rows[2]?.querySelector("button")).toBeNull();
    expect(rows[3]?.textContent).toContain("Revoked");
    expect(rows[3]?.querySelector("button")).toBeNull();
  });

  it("confirms active shareable link revocation, keeps dialog open on error for retry, and scopes errors to the links section", async () => {
    vi.spyOn(api, "listTeams").mockResolvedValue([TEAM]);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue(MEMBERS);
    vi.spyOn(api, "listInvites").mockResolvedValue([]);
    const activeLink: TeamInviteLink = {
      id: "link-active",
      role: "member",
      expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      maxUses: 5,
      useCount: 1,
      revokedAt: null,
      createdAt: "2026-12-20T00:00:00.000Z",
    };
    vi.spyOn(api, "listTeamInviteLinks").mockResolvedValue([activeLink]);
    const revokeLink = vi.spyOn(api, "revokeTeamInviteLink");

    const host = await renderTeam();
    const linksSection = [...host.querySelectorAll("section")].find(
      (s) => s.querySelector("h2")?.textContent === "Shareable invite links",
    );
    const membersSection = [...host.querySelectorAll("section")].find(
      (s) => s.querySelector("h2")?.textContent === "Members",
    );
    expect(linksSection).toBeDefined();
    expect(membersSection).toBeDefined();

    const revokeBtn = linksSection ? findButton(linksSection, "Revoke") : undefined;
    expect(revokeBtn).toBeDefined();
    revokeBtn?.focus();

    // Open dialog: does not revoke yet, focuses Cancel, shows link summary
    await act(async () => revokeBtn?.click());
    expect(revokeLink).not.toHaveBeenCalled();

    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Revoke shareable link?");
    expect(dialog?.textContent).toContain("Member link");
    expect(dialog?.textContent).toContain("1 / 5 uses");
    expect(dialog?.textContent).toContain("Acme");

    const cancelBtn = findButton(host, "Cancel");
    expect(document.activeElement).toBe(cancelBtn);

    // Cancel closes dialog without revoking and restores focus
    await act(async () => cancelBtn?.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(revokeLink).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(revokeBtn);

    // Re-open and dismiss with Escape
    await act(async () => revokeBtn?.click());
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(revokeLink).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(revokeBtn);

    // Re-open and confirm with a failing request
    await act(async () => revokeBtn?.click());
    let rejectFirst: ((err: Error) => void) | null = null;
    revokeLink.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );

    const confirmBtn = findButton(host, "Revoke link");
    const modalCancelBtn = findButton(host, "Cancel");
    expect(confirmBtn).toBeDefined();

    await act(async () => confirmBtn?.click());
    expect(confirmBtn?.textContent?.trim()).toBe("Revoking…");
    expect(confirmBtn?.disabled).toBe(true);
    expect(modalCancelBtn?.disabled).toBe(true);

    await act(async () => {
      rejectFirst?.(new Error("Could not revoke invite link"));
    });
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Could not revoke invite link");
    expect(confirmBtn?.disabled).toBe(false);
    expect(modalCancelBtn?.disabled).toBe(false);
    expect(membersSection?.textContent).not.toContain("Could not revoke invite link");

    // Dismissing after failure moves the error banner beneath the Shareable invite links card
    await act(async () => modalCancelBtn?.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(linksSection?.textContent).toContain("Could not revoke invite link");
    expect(membersSection?.textContent).not.toContain("Could not revoke invite link");
  });

  it("renders Pending invites resend errors beneath the Pending invites card and leaves Members error-free", async () => {
    vi.spyOn(api, "listTeams").mockResolvedValue([TEAM]);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue(MEMBERS);
    vi.spyOn(api, "listInvites").mockResolvedValue([EXISTING_INVITE]);
    vi.spyOn(api, "listTeamInviteLinks").mockResolvedValue([]);
    vi.spyOn(api, "createInvite").mockRejectedValue(new Error("Could not resend invite"));

    const host = await renderTeam();
    const invitesSection = [...host.querySelectorAll("section")].find(
      (s) => s.querySelector("h2")?.textContent === "Pending invites",
    );
    const membersSection = [...host.querySelectorAll("section")].find(
      (s) => s.querySelector("h2")?.textContent === "Members",
    );
    expect(invitesSection).toBeDefined();
    expect(membersSection).toBeDefined();

    const resendBtn = invitesSection ? findButton(invitesSection, "Resend") : undefined;
    expect(resendBtn).toBeDefined();
    await act(async () => {
      resendBtn?.click();
    });
    await flush();

    expect(invitesSection?.textContent).toContain("Could not resend invite");
    expect(membersSection?.textContent).not.toContain("Could not resend invite");
  });

  it("clears a failed resend's error once an invite is revoked", async () => {
    const other: TeamInvite = { ...EXISTING_INVITE, id: "invite-other", email: "other@example.com" };
    vi.spyOn(api, "listTeams").mockResolvedValue([TEAM]);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue(MEMBERS);
    vi.spyOn(api, "listInvites").mockResolvedValueOnce([EXISTING_INVITE, other]).mockResolvedValue([other]);
    vi.spyOn(api, "listTeamInviteLinks").mockResolvedValue([]);
    vi.spyOn(api, "createInvite").mockRejectedValue(new Error("Could not resend invite"));
    const revokeInvite = vi.spyOn(api, "revokeInvite").mockResolvedValue({ ok: true });

    const host = await renderTeam();
    const invitesSection = () =>
      [...host.querySelectorAll("section")].find((s) => s.querySelector("h2")?.textContent === "Pending invites");
    const click = async (within: HTMLElement | undefined, label: string) => {
      const button = within ? findButton(within, label) : undefined;
      expect(button).toBeDefined();
      await act(async () => button?.click());
      await flush();
    };

    await click(invitesSection(), "Resend");
    expect(invitesSection()?.textContent).toContain("Could not resend invite");

    await click(invitesSection(), "Revoke");
    await click(host, "Revoke invite");
    expect(revokeInvite).toHaveBeenCalledWith("team-1", EXISTING_INVITE.id);
    expect(invitesSection()?.textContent).toContain("other@example.com");
    expect(invitesSection()?.textContent).not.toContain("Could not resend invite");
  });

  it("keeps the members on the page when the links fail to load", async () => {
    vi.spyOn(api, "listTeams").mockResolvedValue([TEAM]);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listMembers").mockResolvedValue(MEMBERS);
    vi.spyOn(api, "listInvites").mockResolvedValue([]);
    vi.spyOn(api, "listTeamInviteLinks").mockRejectedValue(new Error("Links are unavailable"));
    const host = await renderTeam();
    expect(host.textContent).toContain("Alex Rivera");
    expect(host.textContent).toContain("Links are unavailable");
  });
});

describe("Team pending invite revoke confirmation", () => {
  it("opens ConfirmDialog naming invitee email, cancels on Cancel or Escape without revoking, and restores focus", async () => {
    const { host, revokeInvite } = await mountProjectTeam();
    const revokeBtn = findButton(host, "Revoke");
    expect(revokeBtn).toBeDefined();
    revokeBtn?.focus();

    await act(async () => revokeBtn?.click());
    expect(revokeInvite).not.toHaveBeenCalled();

    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("newbie@acme.test");
    expect(dialog?.textContent).toContain("will no longer work");

    const cancelBtn = findButton(host, "Cancel");
    expect(document.activeElement).toBe(cancelBtn);

    await act(async () => cancelBtn?.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(revokeInvite).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(revokeBtn);

    // Re-open and dismiss with Escape
    await act(async () => revokeBtn?.click());
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(revokeInvite).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(revokeBtn);
  });

  it("shows busy state, stays open on error for retry, and revokes invite on confirm", async () => {
    const { host, listInvites, revokeInvite } = await mountProjectTeam();
    await act(async () => findButton(host, "Revoke")?.click());

    let rejectFirst: ((err: Error) => void) | null = null;
    revokeInvite.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );

    const confirmBtn = findButton(host, "Revoke invite");
    const cancelBtn = findButton(host, "Cancel");
    expect(confirmBtn).toBeDefined();

    await act(async () => confirmBtn?.click());
    expect(confirmBtn?.textContent?.trim()).toBe("Revoking…");
    expect(confirmBtn?.disabled).toBe(true);
    expect(cancelBtn?.disabled).toBe(true);

    // Failure keeps dialog open with error and re-enabled controls
    await act(async () => {
      rejectFirst?.(new Error("Could not revoke invite"));
    });
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Could not revoke invite");
    expect(confirmBtn?.disabled).toBe(false);
    expect(cancelBtn?.disabled).toBe(false);

    // Retry succeeds and reloads invites
    revokeInvite.mockResolvedValueOnce({ ok: true });
    listInvites.mockResolvedValueOnce([]);
    await act(async () => confirmBtn?.click());
    await flush();

    expect(revokeInvite).toHaveBeenLastCalledWith("team_1", "inv_1");
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).not.toContain("newbie@acme.test");
  });
});
