import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Link, MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReceivedInviteLink } from "@tellfix/shared";

import { ApiError, api } from "../lib/api";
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
        <Link to="/join/tfi_b">Another link</Link>
        <Link to="/elsewhere">Elsewhere</Link>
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

const LINK: ReceivedInviteLink = {
  teamId: "team-1",
  teamName: "Acme",
  role: "member",
  alreadyMember: false,
  expiresAt: null,
};

const button = (host: HTMLElement, label: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);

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
        portalAllowSubmissions: false,
        portalAllowComments: false,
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
    vi.spyOn(api, "getInviteLink").mockRejectedValue(
      new ApiError("This invite link has been revoked", 410, { error: "This invite link has been revoked" }),
    );

    const host = await renderJoin("tfi_revoked");
    expect(host.textContent).toContain("This invite link can't be used");
    expect(host.textContent).toContain("This invite link has been revoked");
    expect(button(host, "Try again")).toBeUndefined();
  });

  it("offers Try again when the link could not be read", async () => {
    vi.spyOn(api, "getInviteLink")
      .mockRejectedValueOnce(new ApiError("HTTP 502", 502, { error: "HTTP 502" }))
      .mockResolvedValueOnce(LINK);
    const host = await renderJoin();
    expect(host.textContent).toContain("Couldn't load this invite link");
    expect(host.textContent).not.toContain("Ask an admin for a new link");
    await act(async () => button(host, "Try again")?.click());
    expect(host.textContent).toContain("Join Acme");
  });

  it("drops one link's Join button when another link is opened", async () => {
    vi.spyOn(api, "getInviteLink")
      .mockResolvedValueOnce(LINK)
      .mockReturnValueOnce(new Promise(() => {}));
    const host = await renderJoin("tfi_a");
    expect(button(host, "Join Acme")).toBeDefined();
    await act(async () => host.querySelector<HTMLAnchorElement>('a[href="/join/tfi_b"]')?.click());
    expect(button(host, "Join Acme")).toBeUndefined();
  });

  it("says a link is over when joining finds it revoked, and keeps Join for a passing failure", async () => {
    vi.spyOn(api, "getInviteLink").mockResolvedValue(LINK);
    vi.spyOn(api, "acceptInviteLink")
      .mockRejectedValueOnce(new ApiError("HTTP 503", 503, { error: "HTTP 503" }))
      .mockRejectedValueOnce(
        new ApiError("This invite link was revoked", 404, { error: "This invite link was revoked" }),
      );
    const host = await renderJoin();
    await act(async () => button(host, "Join Acme")?.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("HTTP 503");
    await act(async () => button(host, "Join Acme")?.click());
    expect(host.textContent).toContain("This invite link can't be used");
    expect(button(host, "Join Acme")).toBeUndefined();
  });

  it("doesn't pull the user back when a join is answered after they left", async () => {
    vi.spyOn(api, "getInviteLink").mockResolvedValue(LINK);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    let joined!: (answer: { teamId: string; alreadyMember: boolean }) => void;
    vi.spyOn(api, "acceptInviteLink").mockReturnValue(new Promise((resolve) => (joined = resolve)));
    const host = await renderJoin();
    await act(async () => button(host, "Join Acme")?.click());
    await act(async () => host.querySelector<HTMLAnchorElement>('a[href="/elsewhere"]')?.click());
    await act(async () => {
      joined({ teamId: "team-1", alreadyMember: false });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(host.querySelector('[data-testid="loc"]')?.textContent).toBe("/elsewhere");
  });
});
