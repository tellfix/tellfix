import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  CreatedTeamInviteLink,
  Project,
  Team as TeamRecord,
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

const TEAM: TeamRecord = {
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
  expiresAt: "2026-12-30T00:00:00.000Z",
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

function setNativeValue(el: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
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

describe("Team page bulk invites and shareable links", () => {
  it("submits multiple emails in one batch request, shows summary and fallback links, and preserves single resend", async () => {
    vi.spyOn(api, "listTeams").mockResolvedValue([TEAM]);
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
    // The new link is listed first. Revoked, it is no longer offered to copy.
    expect(revokeLink).toHaveBeenCalledWith("team-1", "link-new");
    await act(async () => {
      await Promise.resolve();
    });
    expect(host.textContent).not.toContain("https://app.tellfix.test/join/tfi_secret");
    expect(host.textContent).toContain("Revoked");
  });

  it("keeps the members on the page when the links fail to load", async () => {
    vi.spyOn(api, "listTeams").mockResolvedValue([TEAM]);
    vi.spyOn(api, "listMembers").mockResolvedValue(MEMBERS);
    vi.spyOn(api, "listInvites").mockResolvedValue([]);
    vi.spyOn(api, "listTeamInviteLinks").mockRejectedValue(new Error("Links are unavailable"));
    const host = await renderTeam();
    expect(host.textContent).toContain("Alex Rivera");
    expect(host.textContent).toContain("Links are unavailable");
  });
});

describe("Team pending invite revoke confirmation", () => {
  it("opens ConfirmDeleteDialog naming invitee email, cancels on Cancel or Escape without revoking, and restores focus", async () => {
    const { host, revokeInvite } = await mountProjectTeam();
    const revokeBtn = findButton(host, "Revoke");
    expect(revokeBtn).toBeDefined();
    revokeBtn?.focus();

    await act(async () => revokeBtn?.click());
    expect(revokeInvite).not.toHaveBeenCalled();

    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("newbie@acme.test");
    expect(dialog?.textContent).toContain("stop working immediately");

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
