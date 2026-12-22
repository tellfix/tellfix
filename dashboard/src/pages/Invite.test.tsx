import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "../lib/api";
import { JoinTeam } from "./Invite";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@hono/auth-js/react", () => ({
  authConfigManager: { setConfig: () => {} },
  signOut: vi.fn(),
  useSession: () => ({
    data: { user: { name: "Sam Lee", email: "sam@acme.io" } },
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

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="loc">{loc.pathname}</div>;
}

async function renderJoin(token = "tfi_abc") {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[`/join/${token}`]}>
        <Routes>
          <Route path="/join/:token" element={<JoinTeam />} />
          <Route path="*" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return host;
}

describe("JoinTeam (/join/:token)", () => {
  it("shows team name and role, accepts on click, and navigates to the team's landing route", async () => {
    vi.spyOn(api, "getInviteLink").mockResolvedValue({
      teamId: "team-1",
      teamName: "Acme",
      role: "member",
      alreadyMember: false,
      expiresAt: null,
    });
    const accept = vi.spyOn(api, "acceptInviteLink").mockResolvedValue({
      teamId: "team-1",
      alreadyMember: false,
    });
    vi.spyOn(api, "listProjects").mockResolvedValue([
      {
        id: "proj-1",
        name: "Web",
        key: "pk_web",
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
        team: { id: "team-1", name: "Acme", role: "member" },
        createdAt: "2026-07-01T00:00:00.000Z",
      },
    ]);

    const host = await renderJoin("tfi_valid");
    expect(host.textContent).toContain("Join Acme");
    expect(host.textContent).toContain("as member");

    const btn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Join Acme");
    expect(btn).toBeDefined();
    await act(async () => {
      btn?.click();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(accept).toHaveBeenCalledWith("tfi_valid");
    expect(host.querySelector('[data-testid="loc"]')?.textContent).toBe("/projects/proj-1");
  });

  it("redirects existing members cleanly without prompting to accept", async () => {
    vi.spyOn(api, "getInviteLink").mockResolvedValue({
      teamId: "team-1",
      teamName: "Acme",
      role: "member",
      alreadyMember: true,
      expiresAt: null,
    });
    vi.spyOn(api, "listProjects").mockResolvedValue([]);

    const host = await renderJoin("tfi_existing");
    expect(host.querySelector('[data-testid="loc"]')?.textContent).toBe("/teams/team-1");
  });

  it("shows an error message for revoked or expired links", async () => {
    vi.spyOn(api, "getInviteLink").mockRejectedValue(new Error("This invite link has been revoked"));

    const host = await renderJoin("tfi_revoked");
    expect(host.textContent).toContain("This invite link can't be used");
    expect(host.textContent).toContain("This invite link has been revoked");
  });
});
