import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApiToken, Team, TeamMember } from "@tellfix/shared";

vi.mock("@hono/auth-js/react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hono/auth-js/react")>()),
  useSession: () => ({
    data: { user: { id: "u1", email: "owner@acme.test", name: "Owner" } },
    status: "authenticated",
  }),
  signOut: vi.fn(),
}));

import { ConfirmProvider } from "../components/ConfirmProvider";
import { api } from "../lib/api";
import { StandaloneTeam } from "./Team";
import { Tokens } from "./Tokens";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("Team and Tokens confirmation dialogs", () => {
  it("confirms before removing a team member or leaving a team", async () => {
    const team: Team = { id: "t1", name: "Acme", role: "owner", createdAt: "2026-06-01T00:00:00Z" };
    const members: TeamMember[] = [
      {
        userId: "u1",
        email: "owner@acme.test",
        name: "Owner",
        image: null,
        role: "owner",
        joinedAt: "2026-06-01T00:00:00Z",
      },
      {
        userId: "u2",
        email: "second@acme.test",
        name: "Second",
        image: null,
        role: "owner",
        joinedAt: "2026-06-01T00:00:00Z",
      },
      {
        userId: "u3",
        email: "member@acme.test",
        name: "Member",
        image: null,
        role: "member",
        joinedAt: "2026-06-01T00:00:00Z",
      },
    ];
    vi.spyOn(api, "listTeams").mockResolvedValue([team]);
    vi.spyOn(api, "listMembers").mockResolvedValue(members);
    vi.spyOn(api, "listInvites").mockResolvedValue([]);
    const removeSpy = vi.spyOn(api, "removeMember").mockResolvedValue({ ok: true });

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <MemoryRouter initialEntries={["/teams/t1"]}>
          <ConfirmProvider>
            <Routes>
              <Route path="/teams/:teamId" element={<StandaloneTeam />} />
            </Routes>
          </ConfirmProvider>
        </MemoryRouter>,
      );
    });
    await flush();

    // Remove member opens dialog
    const memberRow = Array.from(host.querySelectorAll("li")).find((li) =>
      li.textContent?.includes("member@acme.test"),
    )!;
    const removeBtn = Array.from(memberRow.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "Remove",
    )!;
    act(() => removeBtn.click());
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Remove member@acme.test?");
    expect(removeSpy).not.toHaveBeenCalled();

    const confirmRemove = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(
      (b) => b.textContent === "Remove member",
    )!;
    await act(async () => {
      confirmRemove.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(removeSpy).toHaveBeenCalledWith("t1", "u3");

    // Leave team opens dialog and does not call API on cancel
    const leaveBtn = Array.from(host.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "Leave",
    )!;
    act(() => leaveBtn.click());
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Leave Acme?");
    const cancelBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(
      (b) => b.textContent === "Cancel",
    )!;
    act(() => cancelBtn.click());
    expect(removeSpy).toHaveBeenCalledTimes(1);
  });

  it("confirms before revoking an API token or logging out a CLI session", async () => {
    const tokens: ApiToken[] = [
      { id: "tok1", name: "GitHub Actions", kind: "personal", createdAt: "2026-06-01T00:00:00Z" },
      { id: "tok2", name: "MacBook Pro", kind: "cli", createdAt: "2026-06-01T00:00:00Z" },
    ];
    vi.spyOn(api, "listTokens").mockResolvedValue(tokens);
    const revokeSpy = vi.spyOn(api, "revokeToken").mockResolvedValue({ ok: true });

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <MemoryRouter>
          <ConfirmProvider>
            <Tokens />
          </ConfirmProvider>
        </MemoryRouter>,
      );
    });
    await flush();

    // API token revoke
    const revokeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Revoke GitHub Actions"]')!;
    act(() => revokeBtn.click());
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Revoke GitHub Actions?");
    expect(revokeSpy).not.toHaveBeenCalled();

    const confirmRevoke = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(
      (b) => b.textContent === "Revoke token",
    )!;
    await act(async () => {
      confirmRevoke.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(revokeSpy).toHaveBeenCalledWith("tok1");

    // CLI logout
    const logoutBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Log out MacBook Pro"]')!;
    act(() => logoutBtn.click());
    expect(host.querySelector('[role="dialog"]')?.textContent).toContain("Log out MacBook Pro?");
    const confirmLogout = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(
      (b) => b.textContent === "Log out",
    )!;
    await act(async () => {
      confirmLogout.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(revokeSpy).toHaveBeenCalledWith("tok2");
  });
});
