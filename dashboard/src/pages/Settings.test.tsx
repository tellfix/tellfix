import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Outlet, Route, Routes, useLocation, useNavigate, type NavigateFunction } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  BackendModule,
  IntegrationConnection,
  IntegrationsState,
  Project,
  ProjectDestination,
} from "@tellfix/shared";

import { destinationEditorLoaders, resetAllDestinationEditors } from "../lib/destination-loaders";
import { destinationSummary, oauthCallbackProvider, withoutOauthParams } from "../lib/destinations";
import { destinationsTab, destinationsTabLoader } from "../lib/destinations-tab-loader";
import { api } from "../lib/api";
import { EVERY_MODULE, ModulesContext } from "../lib/modules";
import type { ProjectOutletContext } from "../lib/useProject";
import { Settings } from "./Settings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const FULL_MODULES: ReadonlySet<BackendModule> = new Set(EVERY_MODULE);
const TRIAGE_ONLY_MODULES: ReadonlySet<BackendModule> = new Set(["triage"]);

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
    name: "Acme Web",
    key: "pk_acme_123",
    allowedOrigins: ["https://acme.example"],
    allowedApps: [],
    sentryOrg: "acme-sentry",
    aiKey: true,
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
    team: { id: "t1", name: "Acme Team", role: "owner" },
    createdAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeIntegrationsState(connections: IntegrationConnection[] = []): IntegrationsState {
  return {
    github: { available: true },
    azureDevops: { available: true },
    gitlab: { available: true, oauth: true, url: "https://gitlab.com" },
    jira: { available: true },
    linear: { available: true },
    shortcut: { available: true },
    clickup: { available: true },
    trello: { available: true },
    slack: { available: true },
    teams: { available: true },
    discord: { available: true },
    webhook: { available: true },
    connections,
  };
}

async function flush() {
  for (let i = 0; i < 40; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, i < 2 ? 0 : 10));
    });
    if (!document.querySelector('[data-slot="loading"]')) break;
  }
}

function LocationProbe({
  onLocation,
  onNavigate,
}: {
  onLocation: (search: string) => void;
  onNavigate: (navigate: NavigateFunction) => void;
}) {
  const { search } = useLocation();
  onLocation(search);
  onNavigate(useNavigate());
  return null;
}

function mountSettings({
  project = makeProject(),
  initialEntry = "/projects/p1/settings",
  modules = FULL_MODULES,
  setProject = vi.fn(),
}: {
  project?: Project;
  initialEntry?: string;
  modules?: ReadonlySet<BackendModule>;
  setProject?: ProjectOutletContext["setProject"];
} = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  let latestSearch = "";
  let navigate: NavigateFunction | null = null;
  if (!vi.isMockFunction(api.listProjectTags)) vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
  if (!vi.isMockFunction(api.listFeatures)) vi.spyOn(api, "listFeatures").mockResolvedValue([]);
  if (!vi.isMockFunction(api.getInstallStatus)) {
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({ allowedOrigins: [], lastOk: null, lastBlocked: null });
  }

  const context: ProjectOutletContext = {
    project,
    projects: [project],
    setProject,
    removeProject: vi.fn(),
    setTeamName: vi.fn(),
  };

  act(() => {
    root.render(
      <ModulesContext value={modules}>
        <MemoryRouter initialEntries={[initialEntry]}>
          <LocationProbe onLocation={(s) => (latestSearch = s)} onNavigate={(n) => (navigate = n)} />
          <Routes>
            <Route path="/projects/:projectId" element={<Outlet context={context} />}>
              <Route path="settings" element={<Settings />} />
            </Route>
          </Routes>
        </MemoryRouter>
      </ModulesContext>,
    );
  });

  const button = (label: string) => {
    const found = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
    if (!found) {
      throw new Error(
        `Button "${label}" not found. Available: ${[...host.querySelectorAll("button")].map((b) => b.textContent?.trim()).join(", ")}`,
      );
    }
    return found;
  };

  const click = async (label: string) => {
    await act(async () => {
      button(label).click();
    });
  };

  const headings = () => [...host.querySelectorAll("h2")].map((h) => h.textContent?.trim());

  const go = async (delta: number) => {
    await act(async () => {
      await navigate?.(delta);
    });
  };

  return { host, button, click, headings, go, search: () => latestSearch };
}

describe("destinationSummary and oauthCallbackProvider", () => {
  it("formats summaries for configured, paused, multi-webhook, and unconfigured providers without secrets", () => {
    const connections: IntegrationConnection[] = [
      {
        id: "c-gh",
        provider: "github",
        externalId: "1",
        label: "acme",
        auth: "app",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "c-lin",
        provider: "linear",
        externalId: "2",
        label: "Acme Workspace",
        auth: "oauth",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "c-wh1",
        provider: "webhook",
        externalId: "3",
        label: "hooks.zapier.com",
        auth: "secret",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "c-wh2",
        provider: "webhook",
        externalId: "4",
        label: "api.acme.dev",
        auth: "secret",
        status: "active",
        createdAt: "2026-01-02T00:00:00.000Z",
      },
      {
        id: "c-disc",
        provider: "discord",
        externalId: "5",
        label: "#triage-alerts",
        auth: "secret",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "c-jira",
        provider: "jira",
        externalId: "6",
        label: "Acme",
        auth: "oauth",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "c-cu",
        provider: "clickup",
        externalId: "7",
        label: "Acme",
        auth: "oauth",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "c-tr",
        provider: "trello",
        externalId: "8",
        label: "Acme",
        auth: "oauth",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "c-as",
        provider: "asana",
        externalId: "9",
        label: "Acme",
        auth: "oauth",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const destinations: ProjectDestination[] = [
      {
        id: "d1",
        projectId: "p1",
        connectionId: "c-gh",
        provider: "github",
        config: { owner: "acme", repo: "web-app", labels: ["bug"] },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "d2",
        projectId: "p1",
        connectionId: "c-lin",
        provider: "linear",
        config: { team: { id: "lt1", name: "Engineering", key: "ENG" }, bug: { labels: [] }, feature: { labels: [] } },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "d3",
        projectId: "p1",
        connectionId: "c-disc",
        provider: "discord",
        config: {},
        enabled: false,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "d4",
        projectId: "p1",
        connectionId: "c-wh1",
        provider: "webhook",
        config: {},
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "d5",
        projectId: "p1",
        connectionId: "c-wh2",
        provider: "webhook",
        config: {},
        enabled: false,
        createdAt: "2026-01-02T00:00:00.000Z",
      },
      {
        id: "d6",
        projectId: "p1",
        connectionId: "c-jira",
        provider: "jira",
        config: {
          siteUrl: "https://acme.atlassian.net",
          project: { id: "10000", key: "WEB", name: "Web" },
          bug: { issueType: { id: "1", name: "Bug" }, labels: [], fields: [], environment: false },
          feature: { issueType: { id: "2", name: "Story" }, labels: [], fields: [], environment: false },
        },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "d7",
        projectId: "p1",
        connectionId: "c-cu",
        provider: "clickup",
        config: {
          workspace: { id: "w1", name: "Acme" },
          space: { id: "s1", name: "Product" },
          folder: { id: "f1", name: "Engineering" },
          list: { id: "l1", name: "Bugs" },
          doneStatus: "complete",
          tags: [],
        },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "d8",
        projectId: "p1",
        connectionId: "c-tr",
        provider: "trello",
        config: {
          board: { id: "b1", name: "Product" },
          list: { id: "tl1", name: "Inbox" },
          labels: [],
        },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "d9",
        projectId: "p1",
        connectionId: "c-as",
        provider: "asana",
        config: {
          workspace: { id: "w1", name: "Acme" },
          project: { id: "ap1", name: "Website" },
          section: { id: "as1", name: "Triage" },
        },
        enabled: false,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "d10",
        projectId: "p1",
        connectionId: "c-no",
        provider: "notion",
        config: {
          workspace: { id: "nw1", name: "Acme HQ" },
          dataSource: { id: "ds1", name: "Bugs" },
          title: { id: "title", name: "Name", type: "title" },
        },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "d11",
        projectId: "p1",
        connectionId: "c-mo",
        provider: "monday",
        config: {
          account: { id: "a1", name: "Fabrikam", slug: "fabrikam" },
          board: { id: "b1", name: "Website" },
          group: { id: "g1", name: "Bugs" },
        },
        enabled: false,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    expect(destinationSummary("github", destinations, connections)).toEqual({
      target: "acme/web-app",
      status: "Sending",
    });
    expect(destinationSummary("jira", destinations, connections)).toEqual({ target: "Acme / WEB", status: "Sending" });
    expect(destinationSummary("linear", destinations, connections)).toEqual({
      target: "Acme Workspace / ENG",
      status: "Sending",
    });
    expect(destinationSummary("clickup", destinations, connections)).toEqual({
      target: "Product / Engineering / Bugs",
      status: "Sending",
    });
    expect(destinationSummary("trello", destinations, connections)).toEqual({
      target: "Product / Inbox",
      status: "Sending",
    });
    expect(destinationSummary("asana", destinations, connections)).toEqual({
      target: "Website / Triage",
      status: "Paused",
    });
    expect(destinationSummary("notion", destinations, connections)).toEqual({
      target: "Acme HQ / Bugs",
      status: "Sending",
    });
    expect(destinationSummary("monday", destinations, connections)).toEqual({
      target: "Website / Bugs",
      status: "Paused",
    });
    expect(destinationSummary("discord", destinations, connections)).toEqual({
      target: "#triage-alerts",
      status: "Paused",
    });
    expect(destinationSummary("webhook", destinations, connections)).toEqual({
      target: "2 endpoints",
      status: "Sending",
    });
    expect(destinationSummary("shortcut", destinations, connections)).toEqual({
      target: null,
      status: "Not configured",
    });
  });

  it("summarizes Zendesk and Intercom destinations, and reads their OAuth returns", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const connections: IntegrationConnection[] = [
      {
        id: "c-zd",
        provider: "zendesk",
        externalId: "acme",
        label: "acme.zendesk.com",
        auth: "oauth",
        status: "active",
        createdAt: at,
      },
      {
        id: "c-ic",
        provider: "intercom",
        externalId: "ws1",
        label: "Acme",
        auth: "oauth",
        status: "active",
        createdAt: at,
      },
    ];
    const destinations: ProjectDestination[] = [
      {
        id: "dz",
        projectId: "p1",
        connectionId: "c-zd",
        provider: "zendesk",
        config: { subdomain: "acme", group: { id: "1", name: "Support" }, tags: [] },
        enabled: true,
        createdAt: at,
      },
      {
        id: "di",
        projectId: "p1",
        connectionId: "c-ic",
        provider: "intercom",
        config: { workspace: { id: "ws1", name: "Acme" }, admin: { id: "991", name: "Grace" } },
        enabled: false,
        createdAt: at,
      },
    ];
    expect(destinationSummary("zendesk", destinations, connections)).toEqual({
      target: "acme.zendesk.com / Support",
      status: "Sending",
    });
    expect(destinationSummary("intercom", destinations, connections)).toEqual({ target: "Acme", status: "Paused" });
    expect(oauthCallbackProvider(new URLSearchParams("zendesk=connected"))).toBe("zendesk");
    expect(oauthCallbackProvider(new URLSearchParams("intercom=cancelled"))).toBe("intercom");
  });

  it("summarizes a Basecamp destination, and reads its OAuth return", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const connections: IntegrationConnection[] = [
      {
        id: "c-bc",
        provider: "basecamp",
        externalId: "77",
        label: "Grace Hopper",
        auth: "oauth",
        status: "active",
        createdAt: at,
      },
    ];
    const destinations: ProjectDestination[] = [
      {
        id: "db",
        projectId: "p1",
        connectionId: "c-bc",
        provider: "basecamp",
        config: {
          account: { id: "999", name: "Acme" },
          project: { id: "20", name: "Website" },
          todolist: { id: "30", name: "Bugs" },
        },
        enabled: false,
        createdAt: at,
      },
    ];
    expect(destinationSummary("basecamp", destinations, connections)).toEqual({
      target: "Website / Bugs",
      status: "Paused",
    });
    expect(oauthCallbackProvider(new URLSearchParams("basecamp=no_account"))).toBe("basecamp");
    expect(withoutOauthParams(new URLSearchParams("tab=destinations&basecamp=connected")).toString()).toBe(
      "tab=destinations",
    );
  });

  it("summarizes a Wrike destination, and reads its OAuth return", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const connections: IntegrationConnection[] = [
      {
        id: "c-wr",
        provider: "wrike",
        externalId: "IEAAAFAB:KUAAAADA",
        label: "Ada (Fabrikam)",
        auth: "oauth",
        status: "active",
        createdAt: at,
      },
    ];
    const destinations: ProjectDestination[] = [
      {
        id: "dw",
        projectId: "p1",
        connectionId: "c-wr",
        provider: "wrike",
        config: {
          space: { id: "IEAAAFABI4SP0001", name: "Engineering" },
          folder: { id: "IEAAAFABI4FB0001", name: "Web / Bugs" },
        },
        enabled: false,
        createdAt: at,
      },
    ];
    expect(destinationSummary("wrike", destinations, connections)).toEqual({
      target: "Engineering / Web / Bugs",
      status: "Paused",
    });
    expect(oauthCallbackProvider(new URLSearchParams("wrike=cancelled"))).toBe("wrike");
    expect(withoutOauthParams(new URLSearchParams("tab=destinations&wrike=connected")).toString()).toBe(
      "tab=destinations",
    );
  });

  it("summarizes a Teamwork destination, and reads its OAuth return", () => {
    const at = "2026-01-01T00:00:00.000Z";
    const connections: IntegrationConnection[] = [
      {
        id: "c-tw",
        provider: "teamwork",
        externalId: "4242:77",
        label: "Ada (Fabrikam)",
        auth: "oauth",
        status: "active",
        createdAt: at,
      },
    ];
    const destinations: ProjectDestination[] = [
      {
        id: "dt",
        projectId: "p1",
        connectionId: "c-tw",
        provider: "teamwork",
        config: { project: { id: "101", name: "Website" }, tasklist: { id: "201", name: "Bugs" } },
        enabled: true,
        createdAt: at,
      },
    ];
    expect(destinationSummary("teamwork", destinations, connections)).toEqual({
      target: "Website / Bugs",
      status: "Sending",
    });
    expect(oauthCallbackProvider(new URLSearchParams("teamwork=cancelled"))).toBe("teamwork");
    expect(withoutOauthParams(new URLSearchParams("tab=destinations&teamwork=connected")).toString()).toBe(
      "tab=destinations",
    );
  });

  it("detects OAuth callback providers from URL search params", () => {
    expect(oauthCallbackProvider(new URLSearchParams("github=connected"))).toBe("github");
    expect(oauthCallbackProvider(new URLSearchParams("slack=denied"))).toBe("slack");
    expect(oauthCallbackProvider(new URLSearchParams("linear=connected"))).toBe("linear");
    expect(oauthCallbackProvider(new URLSearchParams("gitlab=connected"))).toBe("gitlab");
    expect(oauthCallbackProvider(new URLSearchParams("jira=connected"))).toBe("jira");
    expect(oauthCallbackProvider(new URLSearchParams("clickup=connected"))).toBe("clickup");
    expect(oauthCallbackProvider(new URLSearchParams("trello=connected"))).toBe("trello");
    expect(oauthCallbackProvider(new URLSearchParams("asana=connected"))).toBe("asana");
    expect(oauthCallbackProvider(new URLSearchParams("notion=connected"))).toBe("notion");
    expect(oauthCallbackProvider(new URLSearchParams("monday=connected"))).toBe("monday");
    expect(oauthCallbackProvider(new URLSearchParams("tab=general"))).toBeNull();
    expect(withoutOauthParams(new URLSearchParams("tab=destinations&slack=denied&github=connected")).toString()).toBe(
      "tab=destinations",
    );
  });
});

describe("Settings page", () => {
  it("renders four tabs with General active by default and syncs tab clicks to ?tab=", async () => {
    vi.spyOn(api, "listReviewLinks").mockResolvedValue({ links: [], required: false });
    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeIntegrationsState());
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    const { host, button, click, go, headings, search } = mountSettings();

    const nav = host.querySelector('nav[aria-label="Settings sections"]');
    expect([...(nav?.querySelectorAll("button") ?? [])].map((b) => b.textContent?.trim())).toEqual([
      "General",
      "Install",
      "Automations",
      "Destinations",
      "Tools",
    ]);
    expect(button("General").getAttribute("aria-current")).toBe("page");
    expect(headings()).toEqual([
      "Name",
      "Project key",
      "Tags",
      "Domains",
      "Widget targeting",
      "Apps",
      "Widget form fields",
      "Widget language & copy",
      "Notifications",
      "Public portal",
      "Danger zone",
    ]);

    await click("Install");
    await flush();
    expect(search()).toBe("?tab=install");
    expect(button("Install").getAttribute("aria-current")).toBe("page");
    expect(headings()).toEqual(["Install", "Verify install", "Feature requests", "Review links"]);

    await click("Tools");
    expect(search()).toBe("?tab=tools");
    expect(headings()).toEqual(["Sentry", "Duplicate detection", "Import from CSV"]);

    await click("General");
    expect(search()).toBe("");
    expect(button("General").getAttribute("aria-current")).toBe("page");

    // Each tab is a history entry: back and forward walk them.
    await go(-1);
    expect(search()).toBe("?tab=tools");
    expect(button("Tools").getAttribute("aria-current")).toBe("page");
    await go(-1);
    expect(search()).toBe("?tab=install");
    expect(headings()).toEqual(["Install", "Verify install", "Feature requests", "Review links"]);
    await go(1);
    expect(button("Tools").getAttribute("aria-current")).toBe("page");
  });

  it("opens the tab a deep link names", async () => {
    const { button, headings } = mountSettings({ initialEntry: "/projects/p1/settings?tab=tools" });
    await flush();
    expect(button("Tools").getAttribute("aria-current")).toBe("page");
    expect(headings()).toEqual(["Sentry", "Duplicate detection", "Import from CSV"]);
  });

  it("shows a read-only import explanation for non-admin members on the Tools tab", async () => {
    const { host } = mountSettings({
      project: makeProject({ team: { id: "t1", name: "Acme", role: "member" } }),
      initialEntry: "/projects/p1/settings?tab=tools",
    });
    await flush();
    expect(host.textContent).toContain("Only team admins can run bulk CSV imports");
    expect(host.querySelector('input[type="file"]')).toBeNull();
  });

  it("hides Destinations tab when integrations module is disabled and hides Feature requests when features module is disabled", async () => {
    const { host, click, headings } = mountSettings({
      modules: TRIAGE_ONLY_MODULES,
    });

    const nav = host.querySelector('nav[aria-label="Settings sections"]');
    expect([...(nav?.querySelectorAll("button") ?? [])].map((b) => b.textContent?.trim())).toEqual([
      "General",
      "Install",
      "Automations",
      "Tools",
    ]);

    await click("Install");
    expect(headings()).toEqual(["Install", "Verify install"]);
  });

  it("lets admins rename a project and updates sidebar state via setProject", async () => {
    const setProject = vi.fn();
    const renamed = makeProject({ name: "Acme Marketing" });
    const updateSpy = vi.spyOn(api, "updateProject").mockResolvedValue(renamed);

    const { host, click } = mountSettings({ setProject });

    const input = host.querySelector('input[aria-label="Project name"]') as HTMLInputElement;
    expect(input.value).toBe("Acme Web");

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "Acme Marketing");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await click("Save");
    await flush();

    expect(updateSpy).toHaveBeenCalledWith("p1", { name: "Acme Marketing" });
    expect(setProject).toHaveBeenCalledWith({ id: "p1", name: "Acme Marketing" });
  });

  it("preserves inline Saved confirmation on ProjectName when project.name updates without remounting", async () => {
    vi.useFakeTimers();
    const renamed = makeProject({ name: "Acme Renamed" });
    let resolveRename: ((value: Project) => void) | undefined;
    vi.spyOn(api, "updateProject").mockImplementation(
      () =>
        new Promise<Project>((resolve) => {
          resolveRename = resolve;
        }),
    );
    vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({ allowedOrigins: [], lastOk: null, lastBlocked: null });

    const { useState } = await import("react");
    function StatefulSettings() {
      const [project, setProject] = useState(() => makeProject());
      const context: ProjectOutletContext = {
        project,
        projects: [project],
        setProject: (changed) => setProject((current) => ({ ...current, ...changed })),
        removeProject: vi.fn(),
        setTeamName: vi.fn(),
      };
      return (
        <ModulesContext value={FULL_MODULES}>
          <MemoryRouter initialEntries={["/projects/p1/settings"]}>
            <Routes>
              <Route path="/projects/:projectId" element={<Outlet context={context} />}>
                <Route path="settings" element={<Settings />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </ModulesContext>
      );
    }

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(<StatefulSettings />));

    const input = host.querySelector<HTMLInputElement>('input[aria-label="Project name"]');
    const form = input?.closest("form");
    const submitBtn = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!input || !form || !submitBtn) throw new Error("ProjectName form missing");

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    act(() => {
      setter?.call(input, "Acme Renamed");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    act(() => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(submitBtn.getAttribute("aria-disabled")).toBe("true");
    expect(submitBtn.textContent).toBe("Saving…");

    await act(async () => {
      resolveRename?.(renamed);
    });

    expect(submitBtn.textContent).toBe("Saved");
    expect(submitBtn.getAttribute("aria-disabled")).toBe("true");
    expect(input.value).toBe("Acme Renamed");

    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(submitBtn.textContent).toBe("Save");
    vi.useRealTimers();
  });

  it("fetches destinations once, renders active cards above Add destination picker, and opens picked providers with zero duplicate requests", async () => {
    const connections: IntegrationConnection[] = [
      {
        id: "c-gh",
        provider: "github",
        externalId: "1",
        label: "acme",
        auth: "app",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const destinations: ProjectDestination[] = [
      {
        id: "d-gh",
        projectId: "p1",
        connectionId: "c-gh",
        provider: "github",
        config: { owner: "acme", repo: "web-app", labels: ["bug"] },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const getIntegrations = vi.spyOn(api, "getIntegrations").mockResolvedValue(makeIntegrationsState(connections));
    const listDestinations = vi.spyOn(api, "listDestinations").mockResolvedValue(destinations);
    vi.spyOn(api, "listRepos").mockResolvedValue([
      { owner: "acme", name: "web-app", fullName: "acme/web-app", private: false },
    ]);

    const { host, click } = mountSettings({ initialEntry: "/projects/p1/settings?tab=destinations" });
    await flush();

    // Shared fetch runs once; active GitHub card renders directly without duplicating fetches.
    expect(getIntegrations).toHaveBeenCalledTimes(1);
    expect(listDestinations).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Repository");
    expect(host.textContent).toContain("Add destination");
    const setup = host.querySelector("details:has(summary)");
    expect(setup?.querySelector("summary")?.textContent).toBe("8 destinations need setup");
    expect(setup?.textContent).toContain("Asana, Zendesk, Intercom, Notion, Monday.com, Basecamp, Wrike, Teamwork");
    expect(setup?.textContent).toContain("server administrator");
    expect([...host.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Asana")).toBe(false);
    // GitHub is already active, so it is not listed in the Add destination picker.
    expect([...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "GitHub")).toBeUndefined();

    // Opening Slack and Microsoft Teams from the picker mounts their cards inline with zero extra fetches.
    await click("Slack");
    await flush();
    expect(host.textContent).toContain("Connect Slack");
    expect(getIntegrations).toHaveBeenCalledTimes(1);
    expect(listDestinations).toHaveBeenCalledTimes(1);

    await click("Microsoft Teams");
    await flush();
    expect(host.textContent).toContain("Add Microsoft Teams");
    expect(getIntegrations).toHaveBeenCalledTimes(1);
    expect(listDestinations).toHaveBeenCalledTimes(1);
  });

  it("keeps a newly added webhook secret visible when Webhook transitions from picked to active", async () => {
    const conn: IntegrationConnection = {
      id: "c-wh",
      provider: "webhook",
      externalId: "wh_1",
      label: "hooks.example.com/…toso",
      auth: "secret",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const dest: ProjectDestination = {
      id: "d-wh",
      projectId: "p1",
      connectionId: "c-wh",
      provider: "webhook",
      config: { events: ["issue.created"] },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const getIntegrations = vi
      .spyOn(api, "getIntegrations")
      .mockResolvedValueOnce(makeIntegrationsState([]))
      .mockResolvedValue(makeIntegrationsState([conn]));
    const listDestinations = vi.spyOn(api, "listDestinations").mockResolvedValueOnce([]).mockResolvedValue([dest]);
    vi.spyOn(api, "addWebhook").mockResolvedValue({
      connection: conn,
      endpoint: { url: "https://hooks.example.com/catch/1/contoso", secret: "whsec_new_secret_123" },
    });
    vi.spyOn(api, "saveDestination").mockResolvedValue(dest);

    const { host, button, click } = mountSettings({ initialEntry: "/projects/p1/settings?tab=destinations" });
    await flush();

    button("Webhook").focus();
    await click("Webhook");
    await flush();
    expect(document.activeElement).toBe(button("Add webhook"));
    await click("Add webhook");
    const urlInput = host.querySelector('input[type="url"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(urlInput, "https://hooks.example.com/catch/1/contoso");
      urlInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    button("Slack").focus();
    await click("Send reports here");
    await flush();

    expect(document.activeElement).toBe(button("Slack"));
    expect(getIntegrations).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("https://hooks.example.com/catch/1/contoso");
    expect(host.textContent).toContain("whsec_new_secret_123");

    getIntegrations.mockResolvedValue(makeIntegrationsState([]));
    listDestinations.mockResolvedValue([]);
    vi.spyOn(api, "deleteConnection").mockResolvedValue({ ok: true });
    await click("Remove");
    await click("Remove webhook");
    await flush();
    expect(button("Webhook")).toBeDefined();
    expect(host.textContent).not.toContain("Add webhook");
    expect(host.textContent).not.toContain("whsec_new_secret_123");
  });

  it("auto-selects Destinations and opens the matching provider card on OAuth callback and keeps it open after URL cleanup", async () => {
    const getIntegrations = vi.spyOn(api, "getIntegrations").mockResolvedValue(makeIntegrationsState());
    const listDestinations = vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    const { host, button, click, search } = mountSettings({
      initialEntry: "/projects/p1/settings?github=connected",
    });
    await flush();

    expect(button("Destinations").getAttribute("aria-current")).toBe("page");
    expect(host.textContent).toContain("GitHub connected. Pick a repository below.");
    expect(search()).toBe("?tab=destinations");
    expect(getIntegrations).toHaveBeenCalledTimes(1);
    expect(listDestinations).toHaveBeenCalledTimes(1);

    // Clicking the tab already open keeps the form and its notice.
    await click("Destinations");
    expect(host.textContent).toContain("GitHub connected. Pick a repository below.");
  });

  it("leaves Destinations for another tab even when no card cleared the OAuth param", async () => {
    vi.spyOn(api, "getIntegrations").mockRejectedValue(new Error("Network down"));
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    const { button, click, headings, search } = mountSettings({
      initialEntry: "/projects/p1/settings?slack=denied",
    });
    await flush();
    expect(button("Destinations").getAttribute("aria-current")).toBe("page");
    expect(search()).toBe("?slack=denied&tab=destinations");

    await click("General");
    expect(search()).toBe("");
    expect(button("General").getAttribute("aria-current")).toBe("page");
    expect(headings()).toContain("Project key");
  });

  it("offers Try again when destinations fail to load, and keeps cards visible when a later reload fails", async () => {
    const conn: IntegrationConnection = {
      id: "c-wh",
      provider: "webhook",
      externalId: "1",
      label: "hooks.zapier.com",
      auth: "secret",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const dest: ProjectDestination = {
      id: "d-wh",
      projectId: "p1",
      connectionId: "c-wh",
      provider: "webhook",
      config: {},
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const getIntegrations = vi
      .spyOn(api, "getIntegrations")
      .mockRejectedValueOnce(new Error("Network down"))
      .mockResolvedValue(makeIntegrationsState([conn]));
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
    vi.spyOn(api, "deleteConnection").mockResolvedValue({ ok: true });

    const { host, click } = mountSettings({ initialEntry: "/projects/p1/settings?tab=destinations" });
    await flush();
    expect(host.textContent).toContain("Network down");
    expect(host.textContent).not.toContain("Add destination");

    await click("Try again");
    await flush();
    expect(host.textContent).not.toContain("Network down");
    expect(host.textContent).toContain("hooks.zapier.com");
    expect(host.textContent).toContain("Add destination");

    // Removing the webhook triggers a shared reload; if that reload fails, existing UI stays visible with Try again.
    getIntegrations.mockRejectedValueOnce(new Error("Reload failed"));
    await click("Remove");
    await click("Remove webhook");
    await flush();

    expect(host.textContent).toContain("Reload failed");
    expect(host.querySelector('[role="alert"] button')?.textContent).toBe("Try again");
    expect(host.textContent).toContain("Add destination");
  });

  it("renders read-only summaries on General, Destinations, and Tools for non-admin members without exposing secrets", async () => {
    const connections: IntegrationConnection[] = [
      {
        id: "c-wh",
        provider: "webhook",
        externalId: "1",
        label: "hooks.zapier.com",
        auth: "secret",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const destinations: ProjectDestination[] = [
      {
        id: "d-wh",
        projectId: "p1",
        connectionId: "c-wh",
        provider: "webhook",
        config: {},
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeIntegrationsState(connections));
    vi.spyOn(api, "listDestinations").mockResolvedValue(destinations);

    const memberProject = makeProject({
      team: { id: "t1", name: "Acme Team", role: "member" },
      sentryOrg: "acme-org",
      aiKey: true,
    });

    const { host, click } = mountSettings({ project: memberProject });

    // General: read-only project name, no Danger zone
    expect(host.querySelector('input[aria-label="Project name"]')).toBeNull();
    expect(host.textContent).toContain("Acme Web");
    expect(host.textContent).not.toContain("Danger zone");

    // Destinations: summary rows visible, no Configure buttons, no secrets
    await click("Destinations");
    await flush();
    expect(host.textContent).toContain("hooks.zapier.com · Sending");
    expect(host.textContent).toContain("Team admins change settings.");
    expect([...host.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Configure")).toHaveLength(0);
    expect(host.textContent).not.toContain("whsec_");

    // Tools: read-only Sentry and Duplicate detection status without exposing AI keys
    await click("Tools");
    expect(host.textContent).toContain("acme-org.sentry.io");
    expect(host.textContent).toContain("Using an OpenAI key along with heuristics.");
    expect(host.querySelector('input[aria-label="OpenAI API key"]')).toBeNull();
    expect(
      [...host.querySelectorAll("label")].find((label) => label.textContent === "Sentry organization")?.control,
    ).toBeUndefined();
    expect(host.querySelector('input[placeholder="acme"]')).toBeNull();
  });

  it("shares destination fetches between Settings DestinationsList and expanded cards without extra mount requests", async () => {
    const getIntegrations = vi.spyOn(api, "getIntegrations").mockResolvedValue(makeIntegrationsState());
    const listDestinations = vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    // OAuth callback mounts DestinationsList with GitHub immediately expanded:
    // both DestinationsList and GithubDestination must share the single request pair.
    const { host } = mountSettings({ initialEntry: "/projects/p1/settings?github=connected" });
    await flush();

    expect(getIntegrations).toHaveBeenCalledTimes(1);
    expect(listDestinations).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("GitHub connected. Pick a repository below.");

    // Opening Teams from the Add destination picker reuses the shared provider with zero extra fetches.
    const teamsPick = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Microsoft Teams");
    await act(async () => {
      teamsPick?.click();
    });
    await flush();

    expect(getIntegrations).toHaveBeenCalledTimes(1);
    expect(listDestinations).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Add Microsoft Teams");
  });
});

describe("Settings lazy loading and chunk error recovery", () => {
  afterEach(() => {
    destinationsTab.reset();
    resetAllDestinationEditors();
  });

  it("does not load DestinationsList or provider editors when opening General, Install, or Tools", async () => {
    destinationsTab.reset();
    resetAllDestinationEditors();

    const tabSpy = vi.spyOn(destinationsTabLoader, "load");
    const editorSpies = Object.fromEntries(
      (Object.keys(destinationEditorLoaders) as Array<keyof typeof destinationEditorLoaders>).map((provider) => [
        provider,
        vi.spyOn(destinationEditorLoaders, provider),
      ]),
    );

    const { click, headings } = mountSettings();
    await flush();
    expect(headings()).toContain("Project key");
    expect(tabSpy).not.toHaveBeenCalled();

    await click("Install");
    await flush();
    expect(tabSpy).not.toHaveBeenCalled();

    await click("Tools");
    await flush();
    expect(tabSpy).not.toHaveBeenCalled();

    for (const spy of Object.values(editorSpies)) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it("loads DestinationsList and zero provider editors for non-admin members", async () => {
    destinationsTab.reset();
    resetAllDestinationEditors();

    const tabSpy = vi.spyOn(destinationsTabLoader, "load");
    const editorSpies = Object.fromEntries(
      (Object.keys(destinationEditorLoaders) as Array<keyof typeof destinationEditorLoaders>).map((provider) => [
        provider,
        vi.spyOn(destinationEditorLoaders, provider),
      ]),
    );

    const connections: IntegrationConnection[] = [
      {
        id: "c-wh",
        provider: "webhook",
        externalId: "1",
        label: "hooks.zapier.com",
        auth: "secret",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const destinations: ProjectDestination[] = [
      {
        id: "d-wh",
        projectId: "p1",
        connectionId: "c-wh",
        provider: "webhook",
        config: {},
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeIntegrationsState(connections));
    vi.spyOn(api, "listDestinations").mockResolvedValue(destinations);

    const memberProject = makeProject({
      team: { id: "t1", name: "Acme Team", role: "member" },
    });
    const { host } = mountSettings({
      project: memberProject,
      initialEntry: "/projects/p1/settings?tab=destinations",
    });
    await flush();

    expect(host.textContent).toContain("hooks.zapier.com · Sending");
    expect(tabSpy).toHaveBeenCalledTimes(1);
    for (const spy of Object.values(editorSpies)) {
      expect(spy).not.toHaveBeenCalled();
    }
  });

  it("loads only active and newly clicked provider editors on the Destinations tab", async () => {
    destinationsTab.reset();
    resetAllDestinationEditors();

    const tabSpy = vi.spyOn(destinationsTabLoader, "load");
    const editorSpies = Object.fromEntries(
      (Object.keys(destinationEditorLoaders) as Array<keyof typeof destinationEditorLoaders>).map((provider) => [
        provider,
        vi.spyOn(destinationEditorLoaders, provider),
      ]),
    );

    const connections: IntegrationConnection[] = [
      {
        id: "c-gh",
        provider: "github",
        externalId: "1",
        label: "acme",
        auth: "app",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const destinations: ProjectDestination[] = [
      {
        id: "d-gh",
        projectId: "p1",
        connectionId: "c-gh",
        provider: "github",
        config: { owner: "acme", repo: "web-app", labels: ["bug"] },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const getIntegrations = vi.spyOn(api, "getIntegrations").mockResolvedValue(makeIntegrationsState(connections));
    const listDestinations = vi.spyOn(api, "listDestinations").mockResolvedValue(destinations);
    vi.spyOn(api, "listRepos").mockResolvedValue([
      { owner: "acme", name: "web-app", fullName: "acme/web-app", private: false },
    ]);

    const { host, click } = mountSettings({ initialEntry: "/projects/p1/settings?tab=destinations" });
    await flush();

    expect(tabSpy).toHaveBeenCalledTimes(1);
    expect(editorSpies.github).toHaveBeenCalledTimes(1);
    for (const [provider, spy] of Object.entries(editorSpies)) {
      if (provider !== "github") expect(spy).not.toHaveBeenCalled();
    }

    await click("Slack");
    await flush();
    expect(host.textContent).toContain("Connect Slack");
    expect(editorSpies.slack).toHaveBeenCalledTimes(1);
    for (const [provider, spy] of Object.entries(editorSpies)) {
      if (provider !== "github" && provider !== "slack") expect(spy).not.toHaveBeenCalled();
    }
    expect(getIntegrations).toHaveBeenCalledTimes(1);
    expect(listDestinations).toHaveBeenCalledTimes(1);
  });

  it("renders an inline recovery fallback when the Destinations tab chunk fails to load without breaking Settings", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    destinationsTab.reset();

    vi.spyOn(destinationsTabLoader, "load").mockRejectedValue(new Error("Failed to fetch dynamically imported module"));
    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeIntegrationsState());
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    const { host, click, headings } = mountSettings({ initialEntry: "/projects/p1/settings?tab=destinations" });
    await flush();

    const alert = host.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Couldn't load this section. A new version of Tellfix may be available.");
    // Trying again can't work: the browser keeps the failed import.
    expect([...host.querySelectorAll('[role="alert"] button')].map((b) => b.textContent?.trim())).toEqual([
      "Reload page",
    ]);

    // Other Settings tabs remain functional while the Destinations tab has errored.
    await click("General");
    expect(headings()).toContain("Project key");

    await click("Destinations");
    await flush();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
  });

  it("renders an inline recovery fallback for a failed provider card without affecting other cards", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    destinationsTab.reset();
    resetAllDestinationEditors();

    vi.spyOn(destinationEditorLoaders, "slack").mockRejectedValue(
      new Error("Failed to fetch dynamically imported module"),
    );

    const connections: IntegrationConnection[] = [
      {
        id: "c-gh",
        provider: "github",
        externalId: "1",
        label: "acme",
        auth: "app",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const destinations: ProjectDestination[] = [
      {
        id: "d-gh",
        projectId: "p1",
        connectionId: "c-gh",
        provider: "github",
        config: { owner: "acme", repo: "web-app", labels: ["bug"] },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeIntegrationsState(connections));
    vi.spyOn(api, "listDestinations").mockResolvedValue(destinations);
    vi.spyOn(api, "listRepos").mockResolvedValue([
      { owner: "acme", name: "web-app", fullName: "acme/web-app", private: false },
    ]);

    const { host, click } = mountSettings({ initialEntry: "/projects/p1/settings?tab=destinations" });
    await flush();
    expect(host.textContent).toContain("Repository");

    await click("Slack");
    await flush();

    // Slack failed inline, while GitHub and the Add destination picker stay visible.
    const alert = host.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Couldn't load this section. A new version of Tellfix may be available.");
    expect(host.textContent).toContain("Repository");
    expect(host.textContent).toContain("Add destination");
    expect([...host.querySelectorAll('[role="alert"] button')].map((b) => b.textContent?.trim())).toEqual([
      "Reload page",
    ]);
  });

  it.each([
    ["takes focus when the user waited for it", false],
    ["leaves focus where the user has moved on to", true],
  ])("an editor whose code is slow %s", async (_, movedOn) => {
    resetAllDestinationEditors();
    const realSlackLoad = destinationEditorLoaders.slack;
    let arrive = () => {};
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    vi.spyOn(destinationEditorLoaders, "slack").mockImplementation(() => arrived.then(() => realSlackLoad()));
    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeIntegrationsState());
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    const { host, click } = mountSettings({ initialEntry: "/projects/p1/settings?tab=destinations" });
    await flush();
    await click("Slack");
    const panel = host.querySelector<HTMLElement>('[role="group"][aria-label="Slack"]');
    expect(panel).not.toBeNull();
    expect(document.activeElement).toBe(panel);

    const elsewhere = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Webhook");
    if (movedOn) elsewhere?.focus();
    arrive();
    await flush();
    expect(host.textContent).toContain("Connect Slack");
    if (movedOn) expect(document.activeElement).toBe(elsewhere ?? null);
    else expect(document.activeElement?.textContent).toContain("Connect Slack");
  });

  /** Settings with a project that takes its saves, as the project layout's does. */
  async function mountLiveSettings(initial: Project): Promise<HTMLElement> {
    vi.spyOn(api, "listProjectTags").mockResolvedValue([]);
    vi.spyOn(api, "listFeatures").mockResolvedValue([]);
    vi.spyOn(api, "getInstallStatus").mockResolvedValue({ allowedOrigins: [], lastOk: null, lastBlocked: null });

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    function Harness() {
      const [project, setProject] = useState(initial);
      const context: ProjectOutletContext = {
        project,
        projects: [project],
        setProject: (changed) => setProject((prev) => ({ ...prev, ...changed })),
        removeProject: vi.fn(),
        setTeamName: vi.fn(),
      };
      return (
        <ModulesContext value={FULL_MODULES}>
          <MemoryRouter initialEntries={["/projects/p1/settings"]}>
            <Routes>
              <Route path="/projects/:projectId" element={<Outlet context={context} />}>
                <Route path="settings" element={<Settings />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </ModulesContext>
      );
    }

    act(() => root.render(<Harness />));
    await flush();
    return host;
  }

  it("keeps PortalSettingsEditor mounted and preserves focus when saving a portal slug", async () => {
    const initial = makeProject({ portalEnabled: false, portalSlug: "acme-app" });
    vi.spyOn(api, "updateProject").mockResolvedValue({ ...initial, portalSlug: "acme-roadmap" });
    const host = await mountLiveSettings(initial);

    const slugInput = host.querySelector<HTMLInputElement>("#portal-slug-p1");
    expect(slugInput).not.toBeNull();
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(slugInput, "acme-roadmap");
      slugInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const saveSlugBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save slug");
    expect(saveSlugBtn).toBeDefined();
    saveSlugBtn?.focus();

    await act(async () => saveSlugBtn?.click());
    await flush();

    expect(host.querySelector("#portal-slug-p1")).toBe(slugInput);
    expect(document.activeElement).toBe(saveSlugBtn);
    expect(saveSlugBtn?.textContent?.trim()).toBe("Saved");
  });

  it("keeps the focus on the portal switch when it is first turned on, which creates the slug", async () => {
    const initial = makeProject({ portalEnabled: false, portalSlug: null });
    const save = vi
      .spyOn(api, "updateProject")
      .mockResolvedValue({ ...initial, portalEnabled: true, portalSlug: "acme-web" });
    const host = await mountLiveSettings(initial);

    const portalSwitch = [...host.querySelectorAll<HTMLButtonElement>('button[role="switch"]')].find(
      (el) =>
        document.getElementById(el.getAttribute("aria-labelledby") ?? "")?.textContent ===
        "Enable public voting portal",
    );
    expect(portalSwitch?.getAttribute("aria-checked")).toBe("false");
    portalSwitch?.focus();

    await act(async () => portalSwitch?.click());
    await flush();

    expect(save).toHaveBeenCalledExactlyOnceWith("p1", { portalEnabled: true, portalSlug: "acme-web" });
    expect(host.textContent).toContain("/p/acme-web/features");
    expect(document.activeElement).toBe(portalSwitch);
    expect(portalSwitch?.getAttribute("aria-checked")).toBe("true");
  });
});
