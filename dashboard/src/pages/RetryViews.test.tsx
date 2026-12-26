import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, Link, MemoryRouter, Outlet, Route, RouterProvider, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ApiToken,
  FeatureDetail,
  Issue,
  McpConnectRequest,
  Project,
  ReceivedInvite,
  TeamMember,
} from "@tellfix/shared";

import { ProjectLayout } from "../components/ProjectLayout";
import { ApiError, api } from "../lib/api";
import { ALL_MODULES, ModulesContext } from "../lib/modules";
import type { ProjectOutletContext } from "../lib/useProject";
import { Connect } from "./Connect";
import { FeaturePage } from "./Feature";
import { Features } from "./Features";
import { Home } from "./Home";
import { Invite } from "./Invite";
import { LegacyIssue } from "./LegacyIssue";
import { StandaloneTeam, Team } from "./Team";
import { Tokens } from "./Tokens";
import { clearBootCache } from "../lib/boot-cache";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@hono/auth-js/react", () => ({
  authConfigManager: { setConfig: () => {} },
  signOut: vi.fn(),
  useSession: () => ({
    data: { user: { name: "Alex Rivera", email: "alex@acme.io" } },
    status: "authenticated",
  }),
}));

const TEST_MODULES = new Set(ALL_MODULES);
const roots: Root[] = [];

afterEach(() => {
  // ProjectLayout keeps the project list it loaded for a few seconds
  clearBootCache();
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function makeProject(id = "p1", name = "Web App"): Project {
  return {
    id,
    name,
    key: `pk_${id}`,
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
    team: { id: "t1", name: "Core", role: "owner" },
    createdAt: "2026-07-01T00:00:00.000Z",
  };
}

function ProjectOutletProvider({ project }: { project: Project }) {
  const ctx: ProjectOutletContext = {
    project,
    projects: [project],
    setProject: vi.fn(),
    removeProject: vi.fn(),
    setTeamName: vi.fn(),
  };
  return <Outlet context={ctx} />;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function mount(node: React.ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(<ModulesContext value={TEST_MODULES}>{node}</ModulesContext>);
  });
  return host;
}

function clickRetry(host: HTMLElement) {
  const btn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Try again");
  expect(btn).toBeDefined();
  return act(async () => {
    btn?.click();
  });
}

describe("inline LoadError and Try again across dashboard views", () => {
  it("Home retries project loading on Try again", async () => {
    vi.spyOn(api, "myInvites").mockResolvedValue([]);
    vi.spyOn(api, "listTeams").mockResolvedValue([]);
    const listProjects = vi
      .spyOn(api, "listProjects")
      .mockRejectedValueOnce(new Error("Projects offline"))
      .mockResolvedValueOnce([]);

    const host = mount(
      <MemoryRouter initialEntries={["/"]}>
        <Home />
      </MemoryRouter>,
    );
    await flush();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Projects offline");
    await clickRetry(host);
    await flush();

    expect(listProjects).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("ProjectLayout retries listProjects on Try again", async () => {
    const project = makeProject();
    const listProjects = vi
      .spyOn(api, "listProjects")
      .mockRejectedValueOnce(new Error("Layout load failed"))
      .mockResolvedValueOnce([project]);

    const host = mount(
      <MemoryRouter initialEntries={["/projects/p1"]}>
        <Routes>
          <Route path="/projects/:projectId" element={<ProjectLayout />}>
            <Route index element={<p>Inside layout</p>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    await flush();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Layout load failed");
    await clickRetry(host);
    await flush();

    expect(listProjects).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Inside layout");
  });

  it("Features retries loading features and requests on Try again", async () => {
    const project = makeProject();
    const listFeatures = vi
      .spyOn(api, "listFeatures")
      .mockRejectedValueOnce(new Error("Features unreachable"))
      .mockResolvedValueOnce([]);
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [], next: null, total: 0 });

    const host = mount(
      <MemoryRouter initialEntries={["/projects/p1/features"]}>
        <Routes>
          <Route element={<ProjectOutletProvider project={project} />}>
            <Route path="/projects/:projectId/features" element={<Features />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    await flush();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Features unreachable");
    await clickRetry(host);
    await flush();

    expect(listFeatures).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("Features shows a failed create without a Try again that would only reload the board", async () => {
    const project = makeProject();
    vi.spyOn(api, "listFeatures").mockResolvedValue([]);
    vi.spyOn(api, "listIssuesPage").mockResolvedValue({ issues: [], next: null, total: 0 });
    const createFeature = vi.spyOn(api, "createFeature").mockRejectedValue(new Error("500 Internal Server Error"));

    const host = mount(
      <MemoryRouter initialEntries={["/projects/p1/features"]}>
        <Routes>
          <Route element={<ProjectOutletProvider project={project} />}>
            <Route path="/projects/:projectId/features" element={<Features />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    await flush();

    const newFeature = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("New feature"));
    act(() => newFeature?.click());
    const input = host.querySelector<HTMLInputElement>("form input");
    act(() => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setValue?.call(input, "Export invoices");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      host.querySelector("form")?.requestSubmit();
    });
    await flush();

    expect(createFeature).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("500 Internal Server Error");
    expect([...host.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Try again")).toBe(false);
  });

  it("Feature retries loading feature detail on Try again", async () => {
    const project = makeProject();
    const detail: FeatureDetail = {
      id: "f1",
      projectId: "p1",
      title: "Export CSV",
      status: "planned",
      isPublic: false,
      requestCount: 1,
      voteCount: 0,
      createdAt: "2026-07-01T00:00:00.000Z",
      updatedAt: "2026-07-01T00:00:00.000Z",
      requests: [],
    };
    const getFeature = vi
      .spyOn(api, "getFeature")
      .mockRejectedValueOnce(new Error("Feature failed"))
      .mockResolvedValueOnce(detail);
    vi.spyOn(api, "listFeatures").mockResolvedValue([]);

    const router = createMemoryRouter(
      [
        {
          element: <ProjectOutletProvider project={project} />,
          children: [{ path: "/projects/:projectId/features/:featureId", element: <FeaturePage /> }],
        },
      ],
      { initialEntries: ["/projects/p1/features/f1"] },
    );
    const host = mount(<RouterProvider router={router} />);
    await flush();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Feature failed");
    await clickRetry(host);
    await flush();

    expect(getFeature).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("Team retries loading members on Try again", async () => {
    const project = makeProject();
    const members: TeamMember[] = [
      {
        userId: "u1",
        email: "alex@acme.io",
        name: "Alex Rivera",
        image: null,
        role: "owner",
        joinedAt: "2026-07-01T00:00:00.000Z",
      },
    ];
    const listMembers = vi
      .spyOn(api, "listMembers")
      .mockRejectedValueOnce(new Error("Members unavailable"))
      .mockResolvedValueOnce(members);
    vi.spyOn(api, "listInvites").mockResolvedValue([]);
    vi.spyOn(api, "listTeamInviteLinks").mockResolvedValue([]);

    const host = mount(
      <MemoryRouter initialEntries={["/projects/p1/team"]}>
        <Routes>
          <Route element={<ProjectOutletProvider project={project} />}>
            <Route path="/projects/:projectId/team" element={<Team />} />
          </Route>
        </Routes>
      </MemoryRouter>,
    );
    await flush();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Members unavailable");
    await clickRetry(host);
    await flush();

    expect(listMembers).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Alex Rivera");
  });

  it("StandaloneTeam retries listTeams on Try again", async () => {
    const listTeams = vi
      .spyOn(api, "listTeams")
      .mockRejectedValueOnce(new Error("Teams offline"))
      .mockResolvedValueOnce([{ id: "t1", name: "Core", role: "owner", createdAt: "2026-07-01T00:00:00.000Z" }]);
    vi.spyOn(api, "listMembers").mockResolvedValue([]);
    vi.spyOn(api, "listInvites").mockResolvedValue([]);
    vi.spyOn(api, "listProjects").mockResolvedValue([]);
    vi.spyOn(api, "listTeamInviteLinks").mockResolvedValue([]);

    const host = mount(
      <MemoryRouter initialEntries={["/teams/t1"]}>
        <Routes>
          <Route path="/teams/:teamId" element={<StandaloneTeam />} />
        </Routes>
      </MemoryRouter>,
    );
    await flush();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Teams offline");
    await clickRetry(host);
    await flush();

    expect(listTeams).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("Tokens retries listTokens on Try again", async () => {
    const token: ApiToken = {
      id: "tok1",
      name: "CI runner",
      kind: "personal",
      createdAt: "2026-07-01T00:00:00.000Z",
    };
    const listTokens = vi
      .spyOn(api, "listTokens")
      .mockRejectedValueOnce(new Error("Tokens failed"))
      .mockResolvedValueOnce([token]);

    const host = mount(
      <MemoryRouter initialEntries={["/account/tokens"]}>
        <Tokens />
      </MemoryRouter>,
    );
    await flush();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Tokens failed");
    await clickRetry(host);
    await flush();

    expect(listTokens).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("CI runner");
  });

  it("Connect retries getMcpConnect on Try again", async () => {
    const req: McpConnectRequest = {
      clientName: "Cursor",
      redirectTarget: "cursor://callback",
      expiresAt: "2026-07-01T00:10:00.000Z",
    };
    const getMcpConnect = vi
      .spyOn(api, "getMcpConnect")
      .mockRejectedValueOnce(new Error("Connect lookup failed"))
      .mockResolvedValueOnce(req);

    const host = mount(
      <MemoryRouter initialEntries={["/connect?request=req_123"]}>
        <Connect />
      </MemoryRouter>,
    );
    await flush();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Connect lookup failed");
    await clickRetry(host);
    await flush();

    expect(getMcpConnect).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Connect Cursor to Tellfix?");
  });

  it("LegacyIssue retries getIssue on Try again and links back to projects", async () => {
    const issue = { id: "iss_1", projectId: "p1" } as Issue;
    const getIssue = vi
      .spyOn(api, "getIssue")
      .mockRejectedValueOnce(new Error("Issue lookup failed"))
      .mockResolvedValueOnce(issue);

    const host = mount(
      <MemoryRouter initialEntries={["/issues/iss_1"]}>
        <Routes>
          <Route path="/issues/:id" element={<LegacyIssue />} />
          <Route path="/projects/:projectId/issues/:issueId" element={<p>Resolved issue route</p>} />
        </Routes>
      </MemoryRouter>,
    );
    await flush();

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Issue lookup failed");
    const backLink = host.querySelector("a");
    expect(backLink?.getAttribute("href")).toBe("/");
    expect(backLink?.textContent).toBe("Back to projects");

    await clickRetry(host);
    await flush();

    expect(getIssue).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Resolved issue route");
  });

  it("Invite retries getInvite on Try again after a transient load failure", async () => {
    const invite: ReceivedInvite = {
      id: "inv_1",
      teamId: "t1",
      teamName: "Core",
      email: "alex@acme.io",
      role: "member",
      invitedBy: "Sam",
      expiresAt: "2099-07-01T00:00:00.000Z",
    };
    const getInvite = vi
      .spyOn(api, "getInvite")
      .mockRejectedValueOnce(new ApiError("Service unavailable", 503, { error: "Service unavailable" }))
      .mockResolvedValueOnce(invite);

    const host = mount(
      <MemoryRouter initialEntries={["/invite/inv_1"]}>
        <Routes>
          <Route path="/invite/:inviteId" element={<Invite />} />
        </Routes>
      </MemoryRouter>,
    );
    await flush();

    expect(host.textContent).toContain("Couldn't load this invite");
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Service unavailable.");
    const backLink = alert?.querySelector("a");
    expect(backLink?.getAttribute("href")).toBe("/");
    expect(backLink?.textContent).toBe("Go to your projects");

    await clickRetry(host);
    await flush();

    expect(getInvite).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Join Core");
  });

  it("Invite shows readable fallback text when getInvite rejects with an empty or non-Error value", async () => {
    const emptyError = new Error("placeholder");
    emptyError.message = "";
    const getInvite = vi.spyOn(api, "getInvite").mockRejectedValueOnce(null).mockRejectedValueOnce(emptyError);

    const host = mount(
      <MemoryRouter initialEntries={["/invite/inv_empty"]}>
        <Routes>
          <Route path="/invite/:inviteId" element={<Invite />} />
        </Routes>
      </MemoryRouter>,
    );
    await flush();

    expect(host.textContent).toContain("Couldn't load this invite");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Something went wrong.");

    await clickRetry(host);
    await flush();

    expect(getInvite).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Something went wrong.");
  });

  it("Invite renders gone state without Try again on HTTP 404", async () => {
    vi.spyOn(api, "getInvite").mockRejectedValueOnce(
      new ApiError("This invite was used, revoked or replaced", 404, {
        error: "This invite was used, revoked or replaced",
      }),
    );

    const host = mount(
      <MemoryRouter initialEntries={["/invite/inv_404"]}>
        <Routes>
          <Route path="/invite/:inviteId" element={<Invite />} />
        </Routes>
      </MemoryRouter>,
    );
    await flush();

    expect(host.textContent).toContain("This invite can't be used");
    expect(host.textContent).toContain("This invite was used, revoked or replaced");
    expect([...host.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Try again")).toBe(false);
  });

  it("Invite says the invite is over when joining finds it revoked", async () => {
    vi.spyOn(api, "getInvite").mockResolvedValue({
      id: "inv_1",
      teamId: "t1",
      teamName: "Core",
      email: "alex@acme.io",
      role: "member",
      invitedBy: "Sam",
      expiresAt: "2099-07-01T00:00:00.000Z",
    });
    vi.spyOn(api, "acceptInvite").mockRejectedValue(
      new ApiError("This invite was used, revoked or replaced", 404, {
        error: "This invite was used, revoked or replaced",
      }),
    );
    const host = mount(
      <MemoryRouter initialEntries={["/invite/inv_1"]}>
        <Routes>
          <Route path="/invite/:inviteId" element={<Invite />} />
        </Routes>
      </MemoryRouter>,
    );
    await flush();
    const join = () => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Join Core");
    await act(async () => join()?.click());
    await flush();
    expect(join()).toBeUndefined();
    expect(host.textContent).toContain("This invite can't be used");
    expect(host.textContent).toContain("go to your projects");
  });

  it("Invite renders wrong_account prompt on HTTP 403 wrong_account", async () => {
    vi.spyOn(api, "getInvite").mockRejectedValueOnce(
      new ApiError("This invite is for another address", 403, {
        error: "This invite is for another address",
        code: "wrong_account",
        email: "teammate@acme.io",
      }),
    );

    const host = mount(
      <MemoryRouter initialEntries={["/invite/inv_403"]}>
        <Routes>
          <Route path="/invite/:inviteId" element={<Invite />} />
        </Routes>
      </MemoryRouter>,
    );
    await flush();

    expect(host.textContent).toContain("This invite is for another address");
    expect(host.textContent).toContain("teammate@acme.io");
    expect([...host.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Sign out")).toBe(true);
    expect([...host.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Try again")).toBe(false);
  });

  it("Invite resets failed state when navigating to a different inviteId", async () => {
    const invite: ReceivedInvite = {
      id: "inv_2",
      teamId: "t2",
      teamName: "Design",
      email: "alex@acme.io",
      role: "member",
      invitedBy: "Sam",
      expiresAt: "2099-07-01T00:00:00.000Z",
    };
    const getInvite = vi
      .spyOn(api, "getInvite")
      .mockRejectedValueOnce(new Error("Temporary outage"))
      .mockResolvedValueOnce(invite);

    const host = mount(
      <MemoryRouter initialEntries={["/invite/inv_1"]}>
        <Link to="/invite/inv_2">Switch invite</Link>
        <Routes>
          <Route path="/invite/:inviteId" element={<Invite />} />
        </Routes>
      </MemoryRouter>,
    );
    await flush();

    expect(host.textContent).toContain("Couldn't load this invite");

    const switchLink = [...host.querySelectorAll("a")].find((a) => a.textContent === "Switch invite");
    expect(switchLink).toBeDefined();
    await act(async () => {
      switchLink?.click();
    });
    await flush();

    expect(getInvite).toHaveBeenNthCalledWith(1, "inv_1");
    expect(getInvite).toHaveBeenNthCalledWith(2, "inv_2");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Join Design");
  });
});
