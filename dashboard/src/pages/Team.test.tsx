import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project, TeamInvite, TeamMember } from "@tellfix/shared";

const listMembersMock = vi.fn();
const listInvitesMock = vi.fn();
const revokeInviteMock = vi.fn();

vi.mock("@hono/auth-js/react", () => ({
  useSession: () => ({ data: { user: { email: "owner@acme.test" } } }),
}));

vi.mock("../lib/api", () => ({
  api: {
    listMembers: (...args: unknown[]) => listMembersMock(...args),
    listInvites: (...args: unknown[]) => listInvitesMock(...args),
    revokeInvite: (...args: unknown[]) => revokeInviteMock(...args),
  },
  isAuthRedirect: () => false,
}));

import type { ProjectOutletContext } from "../lib/useProject";
import { Team } from "./Team";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
  team: { id: "team_1", name: "Acme Team", role: "owner" },
  createdAt: "2026-07-01T00:00:00.000Z",
};

const MEMBERS: TeamMember[] = [
  {
    userId: "u_1",
    email: "owner@acme.test",
    name: "Owner",
    image: null,
    role: "owner",
    joinedAt: "2026-07-01T00:00:00.000Z",
  },
];

const INVITE: TeamInvite = {
  id: "inv_1",
  email: "newbie@acme.test",
  role: "member",
  url: "https://app.tellfix.test/invites/tok_1",
  createdAt: "2026-07-01T00:00:00.000Z",
  expiresAt: new Date(Date.now() + 7 * 86400_000).toISOString(),
};

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function findButton(host: HTMLElement, label: string): HTMLButtonElement | undefined {
  return [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
}

async function mountTeam() {
  listMembersMock.mockResolvedValue(MEMBERS);
  listInvitesMock.mockResolvedValue([INVITE]);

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
  return host;
}

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  listMembersMock.mockReset();
  listInvitesMock.mockReset();
  revokeInviteMock.mockReset();
});

describe("Team pending invite revoke confirmation", () => {
  it("opens ConfirmDeleteDialog naming invitee email, cancels on Cancel or Escape without revoking, and restores focus", async () => {
    const host = await mountTeam();
    const revokeBtn = findButton(host, "Revoke");
    expect(revokeBtn).toBeDefined();
    revokeBtn?.focus();

    await act(async () => revokeBtn?.click());
    expect(revokeInviteMock).not.toHaveBeenCalled();

    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("newbie@acme.test");
    expect(dialog?.textContent).toContain("stop working immediately");

    const cancelBtn = findButton(host, "Cancel");
    expect(document.activeElement).toBe(cancelBtn);

    await act(async () => cancelBtn?.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(revokeInviteMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(revokeBtn);

    // Re-open and dismiss with Escape
    await act(async () => revokeBtn?.click());
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(revokeInviteMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(revokeBtn);
  });

  it("shows busy state, stays open on error for retry, and revokes invite on confirm", async () => {
    const host = await mountTeam();
    await act(async () => findButton(host, "Revoke")?.click());

    let rejectFirst: ((err: Error) => void) | null = null;
    revokeInviteMock.mockImplementationOnce(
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
    revokeInviteMock.mockResolvedValueOnce({ revoked: true });
    listInvitesMock.mockResolvedValueOnce([]);
    await act(async () => confirmBtn?.click());
    await flush();

    expect(revokeInviteMock).toHaveBeenLastCalledWith("team_1", "inv_1");
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(host.textContent).not.toContain("newbie@acme.test");
  });
});
