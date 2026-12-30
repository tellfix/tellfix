import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { IntegrationConnection, IntegrationsState, ProjectDestination } from "@tellfix/shared";

import { ApiError, api } from "../lib/api";
import { DestinationDataProvider } from "../lib/use-destination-data";
import { AsanaDestination } from "./AsanaDestination";
import { AzureDevopsDestination } from "./AzureDevopsDestination";
import { BasecampDestination } from "./BasecampDestination";
import { DiscordDestination, TeamsDestination } from "./ChatDestination";
import { ClickupDestination } from "./ClickupDestination";
import { GithubDestination } from "./GithubDestination";
import { GitlabDestination } from "./GitlabDestination";
import { IntercomDestination } from "./IntercomDestination";
import { JiraDestination } from "./JiraDestination";
import { LinearDestination } from "./LinearDestination";
import { MondayDestination } from "./MondayDestination";
import { NotionDestination } from "./NotionDestination";
import { ReviewLinks } from "./ReviewLinks";
import { ShortcutDestination } from "./ShortcutDestination";
import { SlackDestination } from "./SlackDestination";
import { TeamworkDestination } from "./TeamworkDestination";
import { TrelloDestination } from "./TrelloDestination";
import { WebhookDestination } from "./WebhookDestination";
import { WrikeDestination } from "./WrikeDestination";
import { ZendeskDestination } from "./ZendeskDestination";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
});

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const TABBABLE_SELECTOR = [
  "a[href]",
  "button:not(:disabled)",
  "input:not(:disabled)",
  "select:not(:disabled)",
  "textarea:not(:disabled)",
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

function tabbableDescendants(root: Element): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(TABBABLE_SELECTOR)].filter((el) => el.closest("[inert]") === null);
}

function mount(node: React.ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(createElement(MemoryRouter, null, node)));
  const button = (label: string) => {
    const el = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
    if (!el)
      throw new Error(
        `Button "${label}" not found. Available: ${[...host.querySelectorAll("button")].map((b) => b.textContent?.trim()).join(", ")}`,
      );
    return el;
  };
  const findButton = (label: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) ?? null;
  const click = async (label: string) => {
    await act(async () => {
      button(label).click();
    });
  };
  return { host, button, findButton, click };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function makeState(connections: IntegrationConnection[]): IntegrationsState {
  return {
    github: { available: true },
    azureDevops: { available: true },
    linear: { available: true },
    slack: { available: true },
    webhook: { available: true },
    jira: { available: true },
    connections,
  };
}

describe("destination card inline confirmations and per-action busy state", () => {
  it("GithubDestination requires confirmation for Disconnect and Stop sending, and closes on connection switch", async () => {
    const connections: IntegrationConnection[] = [
      {
        id: "gh-1",
        provider: "github",
        externalId: "101",
        label: "acme",
        auth: "app",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
        usedByProjects: [
          { id: "p1", name: "Web App" },
          { id: "p2", name: "Mobile" },
        ],
      },
      {
        id: "gh-2",
        provider: "github",
        externalId: "102",
        label: "beta-org",
        auth: "app",
        status: "active",
        createdAt: "2026-01-02T00:00:00.000Z",
        usedByProjects: [],
      },
    ];
    const dest: ProjectDestination = {
      id: "d-gh",
      projectId: "p1",
      connectionId: "gh-1",
      provider: "github",
      config: { owner: "acme", repo: "web-app", labels: ["bug"], featureLabels: ["enhancement"], syncStatus: true },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeState(connections));
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
    vi.spyOn(api, "listRepos").mockResolvedValue([
      { owner: "acme", name: "web-app", fullName: "acme/web-app", private: false },
    ]);
    const deleteConn = vi.spyOn(api, "deleteConnection").mockResolvedValue({ ok: true });
    const stopGate = deferred<{ ok: true }>();
    const deleteDest = vi.spyOn(api, "deleteDestination").mockReturnValue(stopGate.promise);

    const { host, button, findButton, click } = mount(
      createElement(GithubDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    // Clicking Disconnect opens inline confirmation without calling API
    await click("Disconnect");
    expect(deleteConn).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("2 projects (Web App, Mobile)");

    // Switching connection automatically closes the inline confirmation
    const combobox = host.querySelector('[role="combobox"][aria-label="GitHub account"]');
    expect(combobox).not.toBeNull();
    await act(async () => {
      combobox?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const option = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === "beta-org");
    expect(option).toBeDefined();
    await act(async () => {
      option?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    // Switch back to acme and test Cancel
    await act(async () => {
      host
        .querySelector('[role="combobox"][aria-label="GitHub account"]')
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const acmeOption = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === "acme");
    await act(async () => {
      acmeOption?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();

    await click("Disconnect");
    await click("Cancel");
    expect(deleteConn).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    // Clicking Stop sending opens confirmation; confirming shows Stopping… while Save stays Save
    await click("Stop sending");
    expect(deleteDest).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Only Web App stops sending");

    const confirmStop = host.querySelector('[role="alert"] button');
    await act(async () => {
      (confirmStop as HTMLButtonElement).click();
    });
    expect(deleteDest).toHaveBeenCalledWith("p1", "github");
    expect(findButton("Stopping…")).not.toBeNull();
    expect(button("Save").disabled).toBe(true);
    expect(findButton("Saving…")).toBeNull();

    await act(async () => {
      stopGate.resolve({ ok: true });
    });
    await flush();
  });

  it("GithubDestination sends a test report, shows the created issue link, and clears it on edit or account switch", async () => {
    const connections: IntegrationConnection[] = [
      {
        id: "gh-1",
        provider: "github",
        externalId: "101",
        label: "acme",
        auth: "app",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
        usedByProjects: [{ id: "p1", name: "Web App" }],
      },
      {
        id: "gh-2",
        provider: "github",
        externalId: "102",
        label: "beta-org",
        auth: "app",
        status: "active",
        createdAt: "2026-01-02T00:00:00.000Z",
        usedByProjects: [],
      },
    ];
    const dest: ProjectDestination = {
      id: "d-gh",
      projectId: "p1",
      connectionId: "gh-1",
      provider: "github",
      config: { owner: "acme", repo: "web-app", labels: ["bug"], featureLabels: ["enhancement"], syncStatus: true },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeState(connections));
    const listDestinations = vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
    vi.spyOn(api, "listRepos").mockResolvedValue([
      { owner: "acme", name: "web-app", fullName: "acme/web-app", private: false },
    ]);
    const testGate = deferred<{ externalId: string; url: string }>();
    const testDest = vi.spyOn(api, "testDestination").mockReturnValue(testGate.promise);

    const { host, button, findButton, click } = mount(
      createElement(GithubDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    const loads = listDestinations.mock.calls.length;
    await click("Send a test report");
    expect(testDest).toHaveBeenCalledWith("p1", "github");
    expect(findButton("Sending test…")).not.toBeNull();
    expect(button("Save").disabled).toBe(true);

    await act(async () => {
      testGate.resolve({ externalId: "42", url: "https://github.com/acme/web-app/issues/42" });
    });
    await flush();
    expect(findButton("Send a test report")).not.toBeNull();
    const link = host.querySelector('a[href="https://github.com/acme/web-app/issues/42"]');
    expect(link?.textContent).toContain("issue #42");
    // A test changes nothing saved, so the card doesn't reload.
    expect(listDestinations.mock.calls.length).toBe(loads);

    // Editing a form field clears the confirmation link.
    const labelsInput = host.querySelector<HTMLInputElement>('input[placeholder="feedback, bug"]');
    expect(labelsInput).not.toBeNull();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(labelsInput, "bug, triage");
      labelsInput?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelector('a[href="https://github.com/acme/web-app/issues/42"]')).toBeNull();
  });

  it("SlackDestination shows Sending test… only on test button while Save stays unchanged, and closes confirm on workspace switch", async () => {
    const connections: IntegrationConnection[] = [
      {
        id: "sl-1",
        provider: "slack",
        externalId: "T1",
        label: "Acme Workspace",
        auth: "oauth",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
        usedByProjects: [{ id: "p1", name: "Web App" }],
      },
      {
        id: "sl-2",
        provider: "slack",
        externalId: "T2",
        label: "Other Workspace",
        auth: "oauth",
        status: "active",
        createdAt: "2026-01-02T00:00:00.000Z",
        usedByProjects: [],
      },
    ];
    const dest: ProjectDestination = {
      id: "d-sl",
      projectId: "p1",
      connectionId: "sl-1",
      provider: "slack",
      config: { channel: { id: "C1", name: "bug-reports" } },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeState(connections));
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
    vi.spyOn(api, "listSlackChannels").mockResolvedValue([
      { id: "C1", name: "bug-reports", private: false, member: true },
    ]);
    const testGate = deferred<{ externalId: string; url: string }>();
    vi.spyOn(api, "testDestination").mockReturnValue(testGate.promise);
    const deleteConn = vi.spyOn(api, "deleteConnection").mockResolvedValue({ ok: true });

    const { host, button, findButton, click } = mount(
      createElement(SlackDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    // Send test report: only test button changes label, Save stays "Save" and disabled
    await click("Send a test report");
    expect(findButton("Sending test…")).not.toBeNull();
    expect(button("Save").disabled).toBe(true);
    expect(findButton("Working…")).toBeNull();
    expect(findButton("Saving…")).toBeNull();

    await act(async () => {
      testGate.resolve({ externalId: "1", url: "https://slack.example/msg" });
    });
    await flush();
    expect(findButton("Send a test report")).not.toBeNull();

    // Disconnect opens confirm and workspace switch closes it
    await click("Disconnect");
    expect(deleteConn).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("1 project (Web App)");

    await act(async () => {
      host
        .querySelector('[role="combobox"][aria-label="Slack workspace"]')
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const other = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === "Other Workspace");
    await act(async () => {
      other?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("SlackDestination defaults interactiveActions off and threadUpdates on, and saves updated values", async () => {
    const connections: IntegrationConnection[] = [
      {
        id: "sl-1",
        provider: "slack",
        externalId: "T1",
        label: "Acme Workspace",
        auth: "oauth",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
        usedByProjects: [{ id: "p1", name: "Web App" }],
      },
    ];
    const dest: ProjectDestination = {
      id: "d-sl",
      projectId: "p1",
      connectionId: "sl-1",
      provider: "slack",
      config: { channel: { id: "C1", name: "bug-reports" } },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeState(connections));
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
    vi.spyOn(api, "listSlackChannels").mockResolvedValue([
      { id: "C1", name: "bug-reports", private: false, member: true },
    ]);
    const saveDestination = vi.spyOn(api, "saveDestination").mockResolvedValue(dest);

    const { host, click } = mount(
      createElement(SlackDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    const checkboxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    const interactiveBox = checkboxes.find((box) =>
      box.closest("label")?.textContent?.includes("Interactive triage controls in Slack"),
    );
    const threadBox = checkboxes.find((box) =>
      box.closest("label")?.textContent?.includes("Post thread updates for triage changes and public replies"),
    );
    expect(interactiveBox?.checked).toBe(false);
    expect(threadBox?.checked).toBe(true);

    await act(async () => {
      interactiveBox?.click();
      threadBox?.click();
    });
    expect(interactiveBox?.checked).toBe(true);
    expect(threadBox?.checked).toBe(false);

    await click("Save");
    expect(saveDestination).toHaveBeenCalledWith("p1", "slack", {
      connectionId: "sl-1",
      config: {
        channelId: "C1",
        interactiveActions: true,
        threadUpdates: false,
      },
      enabled: true,
    });
  });

  it("JiraDestination asks before Disconnect and Stop sending, and labels only the running action", async () => {
    const connections: IntegrationConnection[] = [
      {
        id: "ji-1",
        provider: "jira",
        externalId: "cloud-1",
        label: "acme.atlassian.net",
        auth: "oauth",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
        usedByProjects: [{ id: "p1", name: "Web App" }],
      },
    ];
    const issue = { issueType: { id: "1", name: "Bug" }, labels: ["tellfix"], fields: [], environment: true };
    const dest: ProjectDestination = {
      id: "d-ji",
      projectId: "p1",
      connectionId: "ji-1",
      provider: "jira",
      config: {
        siteUrl: "https://acme.atlassian.net",
        project: { id: "10000", key: "WEB", name: "Web" },
        bug: issue,
        feature: issue,
      },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeState(connections));
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
    vi.spyOn(api, "jiraProjects").mockResolvedValue([{ id: "10000", key: "WEB", name: "Web" }]);
    vi.spyOn(api, "jiraIssueTypes").mockResolvedValue([{ id: "1", name: "Bug" }]);
    vi.spyOn(api, "jiraIssueType").mockResolvedValue({
      environment: true,
      labels: true,
      required: [],
      unsupported: [],
    });
    const testGate = deferred<{ externalId: string; url: string }>();
    vi.spyOn(api, "testDestination").mockReturnValue(testGate.promise);
    const deleteConn = vi.spyOn(api, "deleteConnection").mockResolvedValue({ ok: true });
    const deleteDest = vi.spyOn(api, "deleteDestination").mockResolvedValue({ ok: true });

    const { host, button, findButton, click } = mount(
      createElement(JiraDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();
    await flush();

    await click("Send a test report");
    expect(findButton("Sending test…")).not.toBeNull();
    expect(button("Save").disabled).toBe(true);
    expect(findButton("Saving…")).toBeNull();
    await act(async () => {
      testGate.resolve({ externalId: "WEB-1", url: "https://acme.atlassian.net/browse/WEB-1" });
    });
    await flush();
    expect(host.textContent).toContain("Test report created: WEB-1");

    await click("Disconnect");
    expect(deleteConn).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("1 project (Web App)");
    await click("Cancel");
    expect(host.querySelector('[role="alert"]')).toBeNull();

    await click("Stop sending");
    expect(deleteDest).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Only Web App stops sending");
  });

  it("AzureDevopsDestination shows affected projects and credential loss on Disconnect, and Disconnecting… while in flight", async () => {
    const conn: IntegrationConnection = {
      id: "ado-1",
      provider: "azure-devops",
      externalId: "pat:acme",
      label: "acme",
      auth: "pat",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [
        { id: "p1", name: "Web App" },
        { id: "p2", name: "Mobile" },
        { id: "p3", name: "Docs" },
      ],
    };
    const dest: ProjectDestination = {
      id: "d-ado",
      projectId: "p1",
      connectionId: "ado-1",
      provider: "azure-devops",
      config: {
        organization: "acme",
        project: { id: "ap1", name: "Acme Platform" },
        team: { id: "at1", name: "Core" },
        areaPath: "Acme Platform",
        bug: {
          type: "Bug",
          iteration: { kind: "backlog", path: "Acme Platform" },
          tags: [],
          fields: [],
          bodyField: "System.Description",
        },
        feature: {
          type: "User Story",
          iteration: { kind: "backlog", path: "Acme Platform" },
          tags: [],
          fields: [],
          bodyField: "System.Description",
        },
      },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeState([conn]));
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
    vi.spyOn(api, "adoProjects").mockResolvedValue([{ id: "ap1", name: "Acme Platform" }]);
    vi.spyOn(api, "adoTeams").mockResolvedValue([{ id: "at1", name: "Core" }]);
    vi.spyOn(api, "adoTypes").mockResolvedValue([{ name: "Bug" }, { name: "User Story" }]);
    vi.spyOn(api, "adoTeam").mockResolvedValue({
      defaultAreaPath: "Acme Platform",
      areaPaths: ["Acme Platform"],
      bugsBehavior: "asRequirements",
      backlogIteration: "Acme Platform",
      iterations: [],
    });
    vi.spyOn(api, "adoType").mockResolvedValue({
      bodyField: "System.Description",
      hasPriority: true,
      required: [],
    });
    vi.spyOn(api, "testDestination").mockResolvedValue({
      externalId: "42",
      url: "https://dev.azure.com/acme/_workitems/edit/42",
    });
    const disconnectGate = deferred<{ ok: true }>();
    const deleteConn = vi.spyOn(api, "deleteConnection").mockReturnValue(disconnectGate.promise);

    const { host, button, findButton, click } = mount(
      createElement(AzureDevopsDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    // A test report links to the work item it made
    await click("Send a test report");
    await flush();
    expect(host.querySelector('a[href="https://dev.azure.com/acme/_workitems/edit/42"]')?.textContent).toContain(
      "work item 42",
    );

    await click("Disconnect");
    expect(deleteConn).not.toHaveBeenCalled();
    const alertText = host.querySelector('[role="alert"]')?.textContent ?? "";
    expect(alertText).toContain("3 projects (Web App, Mobile, Docs)");
    expect(alertText).toContain("personal access token and work item mappings");

    await click("Disconnect from team");
    expect(deleteConn).toHaveBeenCalledWith("ado-1");
    expect(findButton("Disconnecting…")).not.toBeNull();
    expect(button("Save").disabled).toBe(true);
    expect(findButton("Working…")).toBeNull();

    await act(async () => {
      disconnectGate.resolve({ ok: true });
    });
    await flush();
  });

  it("WebhookDestination gates Remove behind inline confirmation and shows Removing… while keeping Save unchanged", async () => {
    const conn: IntegrationConnection = {
      id: "wh-1",
      provider: "webhook",
      externalId: "wh_1",
      label: "hooks.zapier.com",
      auth: "secret",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [{ id: "p1", name: "Web App" }],
    };
    const dest: ProjectDestination = {
      id: "d-wh",
      projectId: "p1",
      connectionId: "wh-1",
      provider: "webhook",
      config: {},
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeState([conn]));
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
    const removeGate = deferred<{ ok: true }>();
    const deleteConn = vi.spyOn(api, "deleteConnection").mockReturnValue(removeGate.promise);

    const { host, button, findButton, click } = mount(
      createElement(WebhookDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
      }),
    );
    await flush();

    expect(button("Save").closest("[inert]")).toBeNull();
    await click("Remove");
    expect(deleteConn).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("endpoint URL and signing secret");
    const inertBody = button("Save").closest("[inert]");
    expect(inertBody).not.toBeNull();
    expect(inertBody?.getAttribute("aria-hidden")).toBeNull();
    expect(tabbableDescendants(inertBody!)).toHaveLength(0);
    expect(document.activeElement).toBe(button("Cancel"));

    await click("Cancel");
    expect(deleteConn).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(button("Save").closest("[inert]")).toBeNull();
    expect(document.activeElement).toBe(button("Remove"));

    // Escape also cancels and restores focus to Remove
    await click("Remove");
    expect(document.activeElement).toBe(button("Cancel"));
    await act(async () => {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(button("Remove"));

    await click("Remove");
    await click("Remove webhook");
    expect(deleteConn).toHaveBeenCalledWith("wh-1");
    expect(findButton("Removing…")).not.toBeNull();
    expect(button("Save").disabled).toBe(true);
    expect(findButton("Working…")).toBeNull();

    await act(async () => {
      removeGate.resolve({ ok: true });
    });
    await flush();
  });

  it.each([
    {
      name: "TeamsDestination",
      Component: TeamsDestination,
      provider: "teams" as const,
      label: "Teams workflow",
      confirmLabel: "Remove Microsoft Teams",
    },
    {
      name: "DiscordDestination",
      Component: DiscordDestination,
      provider: "discord" as const,
      label: "Discord webhook",
      confirmLabel: "Remove Discord",
    },
  ])(
    "$name gates Remove behind inline confirmation, dismisses on Cancel/Escape, keeps errors outside dimmed form, and shows Removing… while keeping Save unchanged",
    async ({ Component, provider, label, confirmLabel }) => {
      const conn: IntegrationConnection = {
        id: `${provider}-1`,
        provider,
        externalId: `${provider}_1`,
        label,
        auth: "secret",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
        usedByProjects: [{ id: "p1", name: "Web App" }],
      };
      const dest: ProjectDestination = {
        id: `d-${provider}`,
        projectId: "p1",
        connectionId: conn.id,
        provider,
        config: {},
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      };

      vi.spyOn(api, "getIntegrations").mockResolvedValue({
        ...makeState([conn]),
        [provider]: { available: true },
      });
      vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
      const removeGate = deferred<{ ok: true }>();
      const deleteConn = vi
        .spyOn(api, "deleteConnection")
        .mockRejectedValueOnce(new Error("Could not remove destination"))
        .mockReturnValueOnce(removeGate.promise);

      const { host, button, findButton, click } = mount(
        createElement(Component, {
          projectId: "p1",
          projectName: "Web App",
          teamId: "t1",
        }),
      );
      await flush();

      await click("Remove");
      expect(deleteConn).not.toHaveBeenCalled();
      const alert = host.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain(label);
      expect(alert?.textContent).toContain("Web App");
      expect(alert?.textContent).toContain("encrypted webhook URL");
      const inertBody = button("Save").closest("[inert]");
      expect(inertBody).not.toBeNull();
      expect(inertBody?.getAttribute("aria-hidden")).toBeNull();
      expect(tabbableDescendants(inertBody!)).toHaveLength(0);
      expect(document.activeElement).toBe(button("Cancel"));

      await click("Cancel");
      expect(deleteConn).not.toHaveBeenCalled();
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(button("Save").closest("[inert]")).toBeNull();
      expect(document.activeElement).toBe(button("Remove"));

      await click("Remove");
      await act(async () => {
        host
          .querySelector('[role="alert"]')
          ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(deleteConn).not.toHaveBeenCalled();
      expect(host.querySelector('[role="alert"]')).toBeNull();

      await click("Remove");
      await click(confirmLabel);
      await flush();
      expect(deleteConn).toHaveBeenCalledWith(conn.id);
      // Failed removal keeps InlineConfirm open and renders the error outside the dimmed wrapper.
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      const errorEl = [...host.querySelectorAll("p")].find((p) => p.textContent === "Could not remove destination");
      expect(errorEl).toBeDefined();
      expect(errorEl?.closest("[inert]")).toBeNull();

      await click(confirmLabel);
      expect(deleteConn).toHaveBeenCalledTimes(2);
      expect(findButton("Removing…")).not.toBeNull();
      expect(button("Save").disabled).toBe(true);
      expect(findButton("Working…")).toBeNull();

      await act(async () => {
        removeGate.resolve({ ok: true });
      });
      await flush();
    },
  );

  it.each([
    [
      "GithubDestination",
      () =>
        createElement(GithubDestination, { projectId: "p1", projectName: "Web App", teamId: "t1", teamName: "Core" }),
    ],
    [
      "SlackDestination",
      () =>
        createElement(SlackDestination, { projectId: "p1", projectName: "Web App", teamId: "t1", teamName: "Core" }),
    ],
    [
      "AzureDevopsDestination",
      () =>
        createElement(AzureDevopsDestination, {
          projectId: "p1",
          projectName: "Web App",
          teamId: "t1",
          teamName: "Core",
        }),
    ],
    [
      "WebhookDestination",
      () => createElement(WebhookDestination, { projectId: "p1", projectName: "Web App", teamId: "t1" }),
    ],
    [
      "LinearDestination",
      () =>
        createElement(LinearDestination, { projectId: "p1", projectName: "Web App", teamId: "t1", teamName: "Core" }),
    ],
    [
      "ClickupDestination",
      () =>
        createElement(ClickupDestination, { projectId: "p1", projectName: "Web App", teamId: "t1", teamName: "Core" }),
    ],
    [
      "JiraDestination",
      () => createElement(JiraDestination, { projectId: "p1", projectName: "Web App", teamId: "t1", teamName: "Core" }),
    ],
    [
      "TrelloDestination",
      () =>
        createElement(TrelloDestination, { projectId: "p1", projectName: "Web App", teamId: "t1", teamName: "Core" }),
    ],
    [
      "ShortcutDestination",
      () =>
        createElement(ShortcutDestination, { projectId: "p1", projectName: "Web App", teamId: "t1", teamName: "Core" }),
    ],
    [
      "GitlabDestination",
      () =>
        createElement(GitlabDestination, { projectId: "p1", projectName: "Web App", teamId: "t1", teamName: "Core" }),
    ],
    ["TeamsDestination", () => createElement(TeamsDestination, { projectId: "p1", teamId: "t1" })],
    ["DiscordDestination", () => createElement(DiscordDestination, { projectId: "p1", teamId: "t1" })],
  ])("%s renders LoadError with role=alert and retries on Try again", async (_name, renderCard) => {
    const getIntegrations = vi
      .spyOn(api, "getIntegrations")
      .mockRejectedValueOnce(new Error("Integrations unavailable"))
      .mockResolvedValueOnce(makeState([]));
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    const { host, click } = mount(renderCard());
    await flush();

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Integrations unavailable");

    await click("Try again");
    await flush();

    expect(getIntegrations).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("ReviewLinks retries a failed first load on Try again", async () => {
    const listReviewLinks = vi
      .spyOn(api, "listReviewLinks")
      .mockRejectedValueOnce(new Error("Review links unavailable"))
      .mockResolvedValueOnce({ required: false, links: [] });

    const { host, click } = mount(createElement(ReviewLinks, { projectId: "p1", allowedOrigins: [], admin: true }));
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Review links unavailable");

    await click("Try again");
    await flush();

    expect(listReviewLinks).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("No review links yet.");
  });

  it("LinearDestination requires confirmation for Disconnect, closes on workspace switch, and shows Disconnecting… while in flight", async () => {
    const connections: IntegrationConnection[] = [
      {
        id: "lin-1",
        provider: "linear",
        externalId: "org-1",
        label: "Acme Linear",
        auth: "oauth",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
        usedByProjects: [
          { id: "p1", name: "Web App" },
          { id: "p2", name: "Mobile" },
        ],
      },
      {
        id: "lin-2",
        provider: "linear",
        externalId: "org-2",
        label: "Other Linear",
        auth: "oauth",
        status: "active",
        createdAt: "2026-01-02T00:00:00.000Z",
        usedByProjects: [],
      },
    ];
    const dest: ProjectDestination = {
      id: "d-lin",
      projectId: "p1",
      connectionId: "lin-1",
      provider: "linear",
      config: {
        team: { id: "lt-1", name: "Engineering", key: "ENG" },
        bug: { labels: [] },
        feature: { labels: [] },
        syncStatus: true,
      },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeState(connections));
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
    vi.spyOn(api, "listLinearTeams").mockResolvedValue([{ id: "lt-1", name: "Engineering", key: "ENG" }]);
    vi.spyOn(api, "getLinearTeam").mockResolvedValue({
      id: "lt-1",
      name: "Engineering",
      key: "ENG",
      projects: [],
      labels: [],
      states: [],
    });
    const disconnectGate = deferred<{ ok: true }>();
    const deleteConn = vi.spyOn(api, "deleteConnection").mockReturnValue(disconnectGate.promise);

    const { host, button, findButton, click } = mount(
      createElement(LinearDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    // Clicking Disconnect opens inline confirmation without calling API, and
    // marks the settings below it inert (no aria-hidden on focusable controls)
    expect(button("Save").closest("[inert]")).toBeNull();
    await click("Disconnect");
    expect(deleteConn).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("2 projects (Web App, Mobile)");
    const inertBody = button("Save").closest("[inert]");
    expect(inertBody).not.toBeNull();
    expect(inertBody?.getAttribute("aria-hidden")).toBeNull();
    expect(button("Save").closest('[aria-hidden="true"]')).toBeNull();
    expect(tabbableDescendants(inertBody!)).toHaveLength(0);
    expect(document.activeElement).toBe(button("Cancel"));

    // Switching workspace closes the inline confirmation
    await act(async () => {
      host
        .querySelector('[role="combobox"][aria-label="Linear workspace"]')
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const other = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === "Other Linear");
    expect(other).toBeDefined();
    await act(async () => {
      other?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    // Switch back to Acme Linear, cancel once, then confirm disconnect
    await act(async () => {
      host
        .querySelector('[role="combobox"][aria-label="Linear workspace"]')
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const acme = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === "Acme Linear");
    await act(async () => {
      acme?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();

    await click("Disconnect");
    expect(document.activeElement).toBe(button("Cancel"));
    await click("Cancel");
    expect(deleteConn).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(button("Disconnect"));

    await click("Disconnect");
    await click("Disconnect from team");
    expect(deleteConn).toHaveBeenCalledWith("lin-1");
    expect(findButton("Disconnecting…")).not.toBeNull();
    expect(button("Save").disabled).toBe(true);

    await act(async () => {
      disconnectGate.resolve({ ok: true });
    });
    await flush();
  });

  it("LinearDestination shows needs_reauth reconnect UI with Needs reconnecting badge and hides Add workspace", async () => {
    const conn: IntegrationConnection = {
      id: "lin-expired",
      provider: "linear",
      externalId: "org-1",
      label: "Acme Linear",
      auth: "oauth",
      status: "needs_reauth",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [{ id: "p1", name: "Web App" }],
    };
    const dest: ProjectDestination = {
      id: "d-lin",
      projectId: "p1",
      connectionId: "lin-expired",
      provider: "linear",
      config: {
        team: { id: "lt-1", name: "Engineering", key: "ENG" },
        bug: { labels: [] },
        feature: { labels: [] },
        syncStatus: true,
      },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeState([conn]));
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
    const listTeams = vi.spyOn(api, "listLinearTeams").mockResolvedValue([]);
    const startGate = deferred<{ url: string }>();
    const startInstall = vi.spyOn(api, "startLinearInstall").mockReturnValue(startGate.promise);

    const { host, findButton, click } = mount(
      createElement(LinearDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    expect(host.textContent).toContain("Needs reconnecting");
    expect(host.textContent).toContain(
      "Linear no longer accepts Tellfix in Acme Linear: its access was revoked, or has expired. Reports aren't being filed. Connect Linear again; the team and labels you picked stay as they are.",
    );
    expect(findButton("Add workspace")).toBeNull();
    expect(findButton("Reconnect Linear")).not.toBeNull();
    expect(listTeams).not.toHaveBeenCalled();

    // Clicking Reconnect Linear starts Linear OAuth install and shows Connecting…
    await click("Reconnect Linear");
    expect(startInstall).toHaveBeenCalledWith("p1");
    expect(findButton("Connecting…")).not.toBeNull();
  });

  it("SlackDestination shows needs_reauth reconnect UI with Needs reconnecting badge and hides Add workspace", async () => {
    const conn: IntegrationConnection = {
      id: "sl-expired",
      provider: "slack",
      externalId: "T1",
      label: "Acme Workspace",
      auth: "oauth",
      status: "needs_reauth",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [{ id: "p1", name: "Web App" }],
    };
    const dest: ProjectDestination = {
      id: "d-sl",
      projectId: "p1",
      connectionId: "sl-expired",
      provider: "slack",
      config: { channel: { id: "C1", name: "bug-reports" } },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeState([conn]));
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
    const listChannels = vi.spyOn(api, "listSlackChannels").mockResolvedValue([]);

    const { host, findButton } = mount(
      createElement(SlackDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    expect(host.textContent).toContain("Needs reconnecting");
    expect(host.textContent).toContain(
      "Slack no longer accepts Tellfix in Acme Workspace: the app was removed, or its access was revoked. Reports aren't being posted. Connect Slack again; the channels you picked stay as they are.",
    );
    expect(findButton("Add workspace")).toBeNull();
    expect(findButton("Reconnect Slack")).not.toBeNull();
    expect(listChannels).not.toHaveBeenCalled();
  });

  it("ShortcutDestination coordinates Change token, Disconnect, Stop sending, and test report flows", async () => {
    const conn: IntegrationConnection = {
      id: "sc-1",
      provider: "shortcut",
      externalId: "sc-org",
      label: "Acme Shortcut",
      auth: "pat",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [
        { id: "p1", name: "Web App" },
        { id: "p2", name: "Mobile" },
      ],
    };
    const dest: ProjectDestination = {
      id: "d-sc",
      projectId: "p1",
      connectionId: "sc-1",
      provider: "shortcut",
      config: {
        workflow: { id: 10, name: "Engineering" },
        state: { id: 101, name: "To Do" },
        doneState: { id: 102, name: "Done" },
        labels: ["tellfix"],
        syncStatus: false,
      },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    const getIntegrations = vi.spyOn(api, "getIntegrations").mockResolvedValue({
      ...makeState([conn]),
      shortcut: { available: true },
    });
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
    vi.spyOn(api, "shortcutWorkflows").mockResolvedValue([
      {
        id: 10,
        name: "Engineering",
        defaultStateId: 101,
        states: [
          { id: 101, name: "To Do", type: "unstarted" },
          { id: 102, name: "Done", type: "done" },
        ],
      },
    ]);
    vi.spyOn(api, "shortcutGroups").mockResolvedValue([]);
    vi.spyOn(api, "shortcutLabels").mockResolvedValue([]);
    vi.spyOn(api, "shortcutWebhook").mockResolvedValue({
      registered: true,
      url: "https://app.tellfix.test/webhooks/shortcut",
      secret: "sh_secret",
    });

    const testGate = deferred<{ externalId: string; url: string }>();
    vi.spyOn(api, "testDestination").mockReturnValue(testGate.promise);
    const stopGate = deferred<{ ok: true }>();
    const deleteDest = vi.spyOn(api, "deleteDestination").mockReturnValue(stopGate.promise);
    const disconnectGate = deferred<{ ok: true }>();
    const deleteConn = vi.spyOn(api, "deleteConnection").mockReturnValue(disconnectGate.promise);

    const { host, button, findButton, click } = mount(
      createElement(ShortcutDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    // Send a test report: shows Sending test… while Save stays Save and disabled
    await click("Send a test report");
    expect(findButton("Sending test…")).not.toBeNull();
    expect(button("Save").disabled).toBe(true);
    expect(findButton("Saving…")).toBeNull();

    await act(async () => {
      testGate.resolve({ externalId: "#42", url: "https://app.shortcut.com/acme/story/42" });
    });
    await flush();
    expect(host.querySelector('a[href="https://app.shortcut.com/acme/story/42"]')?.textContent).toContain("story #42");

    // Disconnect opens inline confirmation and inerts body; Change token clears confirmation and opens token form
    await click("Disconnect");
    expect(deleteConn).not.toHaveBeenCalled();
    const alertText = host.querySelector('[role="alert"]')?.textContent ?? "";
    expect(alertText).toContain("2 projects (Web App, Mobile)");
    expect(alertText).toContain("API token and story settings");
    const inertBody = host.querySelector("div[inert]");
    expect(inertBody).not.toBeNull();
    expect(inertBody?.getAttribute("aria-hidden")).toBeNull();
    expect(tabbableDescendants(inertBody!)).toHaveLength(0);
    expect(document.activeElement).toBe(button("Cancel"));

    await click("Change token");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector("div[inert]")).toBeNull();
    expect(findButton("Cancel")).not.toBeNull();
    expect(host.textContent).toContain("API token");

    // Clicking Disconnect while changing token closes token form and arms disconnect confirmation
    await click("Disconnect");
    expect(findButton("Change token")).not.toBeNull();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();
    expect(host.querySelector('input[type="password"]')).toBeNull();
    expect(findButton("Reconnect")).toBeNull();
    expect(document.activeElement).toBe(button("Cancel"));

    await click("Cancel");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(button("Disconnect"));

    // Stop sending confirmation shows Stopping… while Save stays Save and disabled
    await click("Stop sending");
    expect(deleteDest).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Only Web App stops sending");

    const confirmStop = host.querySelector('[role="alert"] button');
    await act(async () => {
      (confirmStop as HTMLButtonElement).click();
    });
    expect(deleteDest).toHaveBeenCalledWith("p1", "shortcut");
    expect(findButton("Stopping…")).not.toBeNull();
    expect(button("Save").disabled).toBe(true);
    expect(findButton("Saving…")).toBeNull();

    await act(async () => {
      stopGate.resolve({ ok: true });
    });
    await flush();

    // Confirming Disconnect calls deleteConnection and shows Disconnecting…
    await click("Disconnect");
    await click("Disconnect from team");
    expect(deleteConn).toHaveBeenCalledWith("sc-1");
    expect(findButton("Disconnecting…")).not.toBeNull();

    const loadsBefore = getIntegrations.mock.calls.length;
    await act(async () => {
      disconnectGate.resolve({ ok: true });
    });
    await flush();
    // Done: the confirmation closes and the card loads again
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(findButton("Disconnecting…")).toBeNull();
    expect(getIntegrations.mock.calls.length).toBeGreaterThan(loadsBefore);
  });

  it("ShortcutDestination shows reauth error copy and token form when connection needs_reauth", async () => {
    const conn: IntegrationConnection = {
      id: "sc-2",
      provider: "shortcut",
      externalId: "sc-org",
      label: "Acme Shortcut",
      auth: "pat",
      status: "needs_reauth",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [],
    };
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      ...makeState([conn]),
      shortcut: { available: true },
    });
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    const { host } = mount(
      createElement(ShortcutDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    expect(host.textContent).toContain("Needs a new token");
    expect(host.textContent).toContain("Shortcut rejected the token for Acme Shortcut");
    expect(host.textContent).toContain("Reconnect");
  });

  it("AzureDevopsDestination shows reauth copy and a token form for the same organization when needs_reauth", async () => {
    const conn: IntegrationConnection = {
      id: "ado-2",
      provider: "azure-devops",
      externalId: "pat:acme",
      label: "acme",
      auth: "pat",
      status: "needs_reauth",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [],
    };
    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeState([conn]));
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    const adoProjects = vi.spyOn(api, "adoProjects").mockResolvedValue([]);

    const { host, findButton, click } = mount(
      createElement(AzureDevopsDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    expect(host.textContent).toContain("Needs a new token");
    expect(host.textContent).toContain(
      "Azure DevOps rejected the token for acme: it expired or was revoked. Reports aren't being sent. Paste a new one; the settings below stay as they are.",
    );
    expect(findButton("Reconnect")).not.toBeNull();
    const organization = host.querySelector<HTMLInputElement>('input[placeholder="https://dev.azure.com/acme"]');
    expect(organization?.value).toBe("https://dev.azure.com/acme");
    expect(organization?.disabled).toBe(true);
    expect(adoProjects).not.toHaveBeenCalled();

    // Change token toggles the same form, and Cancel goes back to the reauth view
    await click("Change token");
    expect(host.textContent).not.toContain("Azure DevOps rejected the token");
    expect(findButton("Reconnect")).not.toBeNull();
    await click("Cancel");
    expect(host.textContent).toContain("Azure DevOps rejected the token for acme");
  });

  it("AzureDevopsDestination says so when Azure DevOps isn't set up on this deployment", async () => {
    vi.spyOn(api, "getIntegrations").mockResolvedValue({ ...makeState([]), azureDevops: { available: false } });
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    const { host } = mount(
      createElement(AzureDevopsDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    expect(host.textContent).toContain("Azure DevOps isn't set up on this deployment.");
    expect(host.querySelector('input[type="password"]')).toBeNull();
  });

  it("ClickupDestination requires confirmation for Disconnect and Stop sending, closes on account switch, and shows busy states", async () => {
    const connections: IntegrationConnection[] = [
      {
        id: "cu-1",
        provider: "clickup",
        externalId: "ws-1",
        label: "Acme ClickUp",
        auth: "oauth",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
        usedByProjects: [
          { id: "p1", name: "Web App" },
          { id: "p2", name: "Mobile" },
        ],
      },
      {
        id: "cu-2",
        provider: "clickup",
        externalId: "ws-2",
        label: "Other ClickUp",
        auth: "oauth",
        status: "active",
        createdAt: "2026-01-02T00:00:00.000Z",
        usedByProjects: [],
      },
    ];
    const dest: ProjectDestination = {
      id: "d-cu",
      projectId: "p1",
      connectionId: "cu-1",
      provider: "clickup",
      config: {
        workspace: { id: "w1", name: "Acme" },
        space: { id: "s1", name: "Product" },
        list: { id: "l1", name: "Bugs" },
        doneStatus: "complete",
        tags: ["tellfix"],
        syncStatus: false,
      },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      ...makeState(connections),
      clickup: { available: true },
    });
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
    vi.spyOn(api, "clickupWorkspaces").mockResolvedValue([{ id: "w1", name: "Acme" }]);
    vi.spyOn(api, "clickupSpaces").mockResolvedValue([{ id: "s1", name: "Product" }]);
    vi.spyOn(api, "clickupLists").mockResolvedValue([{ id: "l1", name: "Bugs" }]);
    vi.spyOn(api, "clickupTags").mockResolvedValue([]);
    vi.spyOn(api, "clickupList").mockResolvedValue({
      id: "l1",
      name: "Bugs",
      space: { id: "s1", name: "Product" },
      statuses: [
        { name: "to do", type: "open" },
        { name: "complete", type: "closed" },
      ],
    });
    const stopGate = deferred<{ ok: true }>();
    const deleteDest = vi.spyOn(api, "deleteDestination").mockReturnValue(stopGate.promise);
    const disconnectGate = deferred<{ ok: true }>();
    const deleteConn = vi.spyOn(api, "deleteConnection").mockReturnValue(disconnectGate.promise);

    const { host, button, findButton, click } = mount(
      createElement(ClickupDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();
    await flush();

    expect(findButton("Add Workspace")).not.toBeNull();
    expect(button("Save").closest("[inert]")).toBeNull();

    // Clicking Disconnect opens inline confirmation and inerts settings
    await click("Disconnect");
    expect(deleteConn).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("2 projects (Web App, Mobile)");
    const inertBody = button("Save").closest("[inert]");
    expect(inertBody).not.toBeNull();
    expect(inertBody?.getAttribute("aria-hidden")).toBeNull();
    expect(tabbableDescendants(inertBody!)).toHaveLength(0);

    // Switching account closes confirmation
    await act(async () => {
      host
        .querySelector('[role="combobox"][aria-label="ClickUp account"]')
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const other = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === "Other ClickUp");
    expect(other).toBeDefined();
    await act(async () => {
      other?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    // Switch back to Acme ClickUp
    await act(async () => {
      host
        .querySelector('[role="combobox"][aria-label="ClickUp account"]')
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const acme = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === "Acme ClickUp");
    await act(async () => {
      acme?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();
    await flush();

    // Stop sending confirmation and busy state
    await click("Stop sending");
    expect(deleteDest).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Only Web App stops sending");

    const confirmStop = host.querySelector('[role="alert"] button');
    await act(async () => {
      (confirmStop as HTMLButtonElement).click();
    });
    expect(deleteDest).toHaveBeenCalledWith("p1", "clickup");
    expect(findButton("Stopping…")).not.toBeNull();
    expect(button("Save").disabled).toBe(true);
    expect(findButton("Saving…")).toBeNull();

    await act(async () => {
      stopGate.resolve({ ok: true });
    });
    await flush();

    // Confirm Disconnect shows Disconnecting… and disables Save
    await click("Disconnect");
    await click("Disconnect from team");
    expect(deleteConn).toHaveBeenCalledWith("cu-1");
    expect(findButton("Disconnecting…")).not.toBeNull();
    expect(button("Save").disabled).toBe(true);

    await act(async () => {
      disconnectGate.resolve({ ok: true });
    });
    await flush();
  });

  it("ClickupDestination shows needs_reauth reconnect UI and hides Add Workspace", async () => {
    const conn: IntegrationConnection = {
      id: "cu-expired",
      provider: "clickup",
      externalId: "ws-1",
      label: "Acme ClickUp",
      auth: "oauth",
      status: "needs_reauth",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [{ id: "p1", name: "Web App" }],
    };
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      ...makeState([conn]),
      clickup: { available: true },
    });
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    const listWorkspaces = vi.spyOn(api, "clickupWorkspaces").mockResolvedValue([]);

    const { host, findButton } = mount(
      createElement(ClickupDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    expect(host.textContent).toContain("Needs reconnecting");
    expect(host.textContent).toContain("ClickUp no longer accepts Tellfix for Acme ClickUp");
    expect(findButton("Add Workspace")).toBeNull();
    expect(findButton("Reconnect ClickUp")).not.toBeNull();
    expect(listWorkspaces).not.toHaveBeenCalled();
  });

  it("TrelloDestination hides Add account, requires confirmation for Disconnect and Stop sending, and shows busy states", async () => {
    const conn: IntegrationConnection = {
      id: "tr-1",
      provider: "trello",
      externalId: "mem-1",
      label: "Acme Trello",
      auth: "oauth",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [
        { id: "p1", name: "Web App" },
        { id: "p2", name: "Mobile" },
      ],
    };
    const dest: ProjectDestination = {
      id: "d-tr",
      projectId: "p1",
      connectionId: "tr-1",
      provider: "trello",
      config: {
        board: { id: "b1", name: "Bugs" },
        list: { id: "l1", name: "To Do" },
        doneList: { id: "l2", name: "Done" },
        labels: [],
        syncStatus: false,
      },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      ...makeState([conn]),
      trello: { available: true },
    });
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);
    vi.spyOn(api, "trelloBoards").mockResolvedValue([{ id: "b1", name: "Bugs" }]);
    vi.spyOn(api, "trelloLists").mockResolvedValue([
      { id: "l1", name: "To Do" },
      { id: "l2", name: "Done" },
    ]);
    vi.spyOn(api, "trelloLabels").mockResolvedValue([]);
    const stopGate = deferred<{ ok: true }>();
    const deleteDest = vi.spyOn(api, "deleteDestination").mockReturnValue(stopGate.promise);
    const disconnectGate = deferred<{ ok: true }>();
    const deleteConn = vi.spyOn(api, "deleteConnection").mockReturnValue(disconnectGate.promise);

    const { host, button, findButton, click } = mount(
      createElement(TrelloDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();
    await flush();

    // Trello sets showAdd={false}, so Add account is never shown
    expect(findButton("Add account")).toBeNull();
    expect(button("Save").closest("[inert]")).toBeNull();

    // Disconnect confirmation opens, inerts settings, and cancels cleanly
    await click("Disconnect");
    expect(deleteConn).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("2 projects (Web App, Mobile)");
    const inertBody = button("Save").closest("[inert]");
    expect(inertBody).not.toBeNull();
    expect(inertBody?.getAttribute("aria-hidden")).toBeNull();
    expect(tabbableDescendants(inertBody!)).toHaveLength(0);
    expect(document.activeElement).toBe(button("Cancel"));

    await click("Cancel");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(button("Save").closest("[inert]")).toBeNull();
    expect(document.activeElement).toBe(button("Disconnect"));

    // Stop sending confirmation and busy state
    await click("Stop sending");
    expect(deleteDest).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Only Web App stops sending");

    const confirmStop = host.querySelector('[role="alert"] button');
    await act(async () => {
      (confirmStop as HTMLButtonElement).click();
    });
    expect(deleteDest).toHaveBeenCalledWith("p1", "trello");
    expect(findButton("Stopping…")).not.toBeNull();
    expect(button("Save").disabled).toBe(true);
    expect(findButton("Saving…")).toBeNull();

    await act(async () => {
      stopGate.resolve({ ok: true });
    });
    await flush();

    // Confirming Disconnect shows Disconnecting… and disables Save
    await click("Disconnect");
    await click("Disconnect from team");
    expect(deleteConn).toHaveBeenCalledWith("tr-1");
    expect(findButton("Disconnecting…")).not.toBeNull();
    expect(button("Save").disabled).toBe(true);

    await act(async () => {
      disconnectGate.resolve({ ok: true });
    });
    await flush();
  });

  it("TrelloDestination shows needs_reauth reconnect UI", async () => {
    const conn: IntegrationConnection = {
      id: "tr-expired",
      provider: "trello",
      externalId: "mem-1",
      label: "Acme Trello",
      auth: "oauth",
      status: "needs_reauth",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [{ id: "p1", name: "Web App" }],
    };
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      ...makeState([conn]),
      trello: { available: true },
    });
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    const listBoards = vi.spyOn(api, "trelloBoards").mockResolvedValue([]);

    const { host, findButton } = mount(
      createElement(TrelloDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    expect(host.textContent).toContain("Needs reconnecting");
    expect(host.textContent).toContain("Trello no longer accepts Tellfix for Acme Trello");
    expect(findButton("Add account")).toBeNull();
    expect(findButton("Reconnect Trello")).not.toBeNull();
    expect(listBoards).not.toHaveBeenCalled();
  });

  it("JiraDestination reloads into needs_reauth reconnect UI when usePick receives needs_reauth", async () => {
    const activeConn: IntegrationConnection = {
      id: "ji-1",
      provider: "jira",
      externalId: "cloud-1",
      label: "acme.atlassian.net",
      auth: "oauth",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [{ id: "p1", name: "Web App" }],
    };
    const expiredConn: IntegrationConnection = { ...activeConn, status: "needs_reauth" };

    const getIntegrations = vi
      .spyOn(api, "getIntegrations")
      .mockResolvedValueOnce(makeState([activeConn]))
      .mockResolvedValueOnce(makeState([expiredConn]));
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    vi.spyOn(api, "jiraProjects").mockRejectedValueOnce(
      new ApiError("Token expired", 401, { error: "Token expired", code: "needs_reauth" }),
    );

    const { host, findButton } = mount(
      createElement(JiraDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();
    await flush();

    expect(getIntegrations).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Needs reconnecting");
    expect(host.textContent).toContain("Jira no longer accepts Tellfix on acme.atlassian.net");
    expect(findButton("Add site")).toBeNull();
    expect(findButton("Reconnect Jira")).not.toBeNull();
  });

  it("shares one getIntegrations and one listDestinations call across ChatDestination and sibling cards under DestinationDataProvider", async () => {
    const getIntegrations = vi.spyOn(api, "getIntegrations").mockResolvedValue({
      ...makeState([]),
      teams: { available: true },
      discord: { available: true },
    });
    const listDestinations = vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    const { host } = mount(
      createElement(
        DestinationDataProvider,
        { teamId: "t1", projectId: "p1" },
        createElement(TeamsDestination, { projectId: "p1", teamId: "t1" }),
        createElement(DiscordDestination, { projectId: "p1", teamId: "t1" }),
        createElement(GithubDestination, {
          projectId: "p1",
          projectName: "Web App",
          teamId: "t1",
          teamName: "Acme Team",
        }),
        createElement(WebhookDestination, {
          projectId: "p1",
          projectName: "Web App",
          teamId: "t1",
        }),
      ),
    );
    await flush();

    expect(getIntegrations).toHaveBeenCalledTimes(1);
    expect(listDestinations).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("Microsoft Teams");
    expect(host.textContent).toContain("Discord");
    expect(host.textContent).toContain("Connect GitHub");
  });
});

describe("migrated OAuth destination cards", () => {
  type MigratedCardSpec = {
    name: string;
    provider: "asana" | "basecamp" | "intercom" | "monday" | "notion" | "teamwork" | "wrike" | "zendesk";
    component: React.ComponentType<{ projectId: string; projectName: string; teamId: string; teamName: string }>;
    connectButtonLabel: string;
    reconnectButtonLabel: string;
    reauthSnippet: string;
    externalId: string;
    label: string;
    startInstall: () => ReturnType<typeof vi.spyOn>;
    expectedStartArgs: unknown[];
    stubSettingsLoad: () => ReturnType<typeof vi.spyOn>;
  };

  const migratedCards: MigratedCardSpec[] = [
    {
      name: "AsanaDestination",
      provider: "asana",
      component: AsanaDestination,
      connectButtonLabel: "Connect Asana",
      reconnectButtonLabel: "Reconnect Asana",
      reauthSnippet: "Asana no longer accepts Tellfix for Acme Asana",
      externalId: "asana-user-1",
      label: "Acme Asana",
      startInstall: () => vi.spyOn(api, "startAsanaInstall").mockReturnValue(deferred<{ url: string }>().promise),
      expectedStartArgs: ["p1"],
      stubSettingsLoad: () => vi.spyOn(api, "asanaWorkspaces").mockResolvedValue([]),
    },
    {
      name: "BasecampDestination",
      provider: "basecamp",
      component: BasecampDestination,
      connectButtonLabel: "Connect Basecamp",
      reconnectButtonLabel: "Reconnect Basecamp",
      reauthSnippet: "Basecamp no longer accepts Tellfix for Acme Basecamp",
      externalId: "bc-user-1",
      label: "Acme Basecamp",
      startInstall: () => vi.spyOn(api, "startBasecampInstall").mockReturnValue(deferred<{ url: string }>().promise),
      expectedStartArgs: ["p1"],
      stubSettingsLoad: () => vi.spyOn(api, "basecampAccounts").mockResolvedValue([]),
    },
    {
      name: "IntercomDestination",
      provider: "intercom",
      component: IntercomDestination,
      connectButtonLabel: "Connect Intercom",
      reconnectButtonLabel: "Reconnect Intercom",
      reauthSnippet: "Intercom no longer accepts Tellfix for Acme Intercom",
      externalId: "ic-ws-1",
      label: "Acme Intercom",
      startInstall: () => vi.spyOn(api, "startIntercomInstall").mockReturnValue(deferred<{ url: string }>().promise),
      expectedStartArgs: ["p1"],
      stubSettingsLoad: () => vi.spyOn(api, "intercomTeams").mockResolvedValue([]),
    },
    {
      name: "MondayDestination",
      provider: "monday",
      component: MondayDestination,
      connectButtonLabel: "Connect Monday.com",
      reconnectButtonLabel: "Reconnect Monday.com",
      reauthSnippet: "Monday.com no longer accepts Tellfix for Acme Monday",
      externalId: "mon-acct-1",
      label: "Acme Monday",
      startInstall: () => vi.spyOn(api, "startMondayInstall").mockReturnValue(deferred<{ url: string }>().promise),
      expectedStartArgs: ["p1"],
      stubSettingsLoad: () => vi.spyOn(api, "mondayBoards").mockResolvedValue([]),
    },
    {
      name: "NotionDestination",
      provider: "notion",
      component: NotionDestination,
      connectButtonLabel: "Connect Notion",
      reconnectButtonLabel: "Reconnect Notion",
      reauthSnippet: "Notion no longer accepts Tellfix for Acme Notion",
      externalId: "not-ws-1",
      label: "Acme Notion",
      startInstall: () => vi.spyOn(api, "startNotionInstall").mockReturnValue(deferred<{ url: string }>().promise),
      expectedStartArgs: ["p1"],
      stubSettingsLoad: () => vi.spyOn(api, "notionDataSources").mockResolvedValue([]),
    },
    {
      name: "TeamworkDestination",
      provider: "teamwork",
      component: TeamworkDestination,
      connectButtonLabel: "Connect Teamwork",
      reconnectButtonLabel: "Reconnect Teamwork",
      reauthSnippet: "Teamwork no longer accepts Tellfix for Acme Teamwork",
      externalId: "tw-user-1",
      label: "Acme Teamwork",
      startInstall: () => vi.spyOn(api, "startTeamworkInstall").mockReturnValue(deferred<{ url: string }>().promise),
      expectedStartArgs: ["p1"],
      stubSettingsLoad: () => vi.spyOn(api, "teamworkProjects").mockResolvedValue([]),
    },
    {
      name: "WrikeDestination",
      provider: "wrike",
      component: WrikeDestination,
      connectButtonLabel: "Connect Wrike",
      reconnectButtonLabel: "Reconnect Wrike",
      reauthSnippet: "Wrike no longer accepts Tellfix for Acme Wrike",
      externalId: "wr-user-1",
      label: "Acme Wrike",
      startInstall: () => vi.spyOn(api, "startWrikeInstall").mockReturnValue(deferred<{ url: string }>().promise),
      expectedStartArgs: ["p1"],
      stubSettingsLoad: () => vi.spyOn(api, "wrikeSpaces").mockResolvedValue([]),
    },
    {
      name: "ZendeskDestination",
      provider: "zendesk",
      component: ZendeskDestination,
      connectButtonLabel: "Connect Zendesk",
      reconnectButtonLabel: "Reconnect Zendesk",
      reauthSnippet: "Zendesk no longer accepts Tellfix for acme-support.zendesk.com",
      externalId: "acme-support",
      label: "acme-support.zendesk.com",
      startInstall: () => vi.spyOn(api, "startZendeskInstall").mockReturnValue(deferred<{ url: string }>().promise),
      expectedStartArgs: ["p1", "acme-support"],
      stubSettingsLoad: () => vi.spyOn(api, "zendeskGroups").mockResolvedValue([]),
    },
  ];

  it.each(migratedCards)(
    "$name renders retryable LoadError on initial load failure and recovers on Try again",
    async (spec) => {
      const getIntegrations = vi
        .spyOn(api, "getIntegrations")
        .mockRejectedValueOnce(new Error("Temporary network failure"))
        .mockResolvedValueOnce({
          ...makeState([]),
          [spec.provider]: { available: true },
        });
      vi.spyOn(api, "listDestinations").mockResolvedValue([]);

      const { host, findButton, click } = mount(
        createElement(spec.component, {
          projectId: "p1",
          projectName: "Web App",
          teamId: "t1",
          teamName: "Acme Team",
        }),
      );
      await flush();

      expect(host.querySelector('[role="alert"]')?.textContent).toContain("Temporary network failure");
      expect(findButton("Try again")).not.toBeNull();

      await click("Try again");
      await flush();

      expect(getIntegrations).toHaveBeenCalledTimes(2);
      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(findButton(spec.connectButtonLabel)).not.toBeNull();
    },
  );

  it.each(migratedCards)("$name hides Add account and requires inline confirmation for Disconnect", async (spec) => {
    const conn: IntegrationConnection = {
      id: `${spec.provider}-1`,
      provider: spec.provider,
      externalId: spec.externalId,
      label: spec.label,
      auth: "oauth",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [
        { id: "p1", name: "Web App" },
        { id: "p2", name: "Mobile" },
      ],
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      ...makeState([conn]),
      [spec.provider]: { available: true },
    });
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    spec.stubSettingsLoad();
    const disconnectGate = deferred<{ ok: true }>();
    const deleteConn = vi.spyOn(api, "deleteConnection").mockReturnValue(disconnectGate.promise);

    const { host, findButton, click } = mount(
      createElement(spec.component, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();
    await flush();

    expect(findButton("Add account")).toBeNull();

    await click("Disconnect");
    expect(deleteConn).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("2 projects (Web App, Mobile)");
    const inertBody = host.querySelector("div[inert]");
    expect(inertBody).not.toBeNull();
    expect(inertBody?.getAttribute("aria-hidden")).toBeNull();
    expect(tabbableDescendants(inertBody!)).toHaveLength(0);
    expect(document.activeElement).toBe(findButton("Cancel"));

    await click("Cancel");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector("div[inert]")).toBeNull();
    expect(document.activeElement).toBe(findButton("Disconnect"));

    await click("Disconnect");
    await click("Disconnect from team");
    expect(deleteConn).toHaveBeenCalledWith(conn.id);
    expect(findButton("Disconnecting…")).not.toBeNull();

    await act(async () => {
      disconnectGate.resolve({ ok: true });
    });
    await flush();
  });

  it.each(migratedCards)("$name starts the settings over for the other account when it is picked", async (spec) => {
    const conn = (n: number, label: string): IntegrationConnection => ({
      id: `${spec.provider}-${n}`,
      provider: spec.provider,
      externalId: `${spec.externalId}-${n}`,
      label,
      auth: "oauth",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [],
    });
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      ...makeState([conn(1, "First account"), conn(2, "Second account")]),
      [spec.provider]: { available: true },
    });
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    const load = spec.stubSettingsLoad();

    const { host } = mount(
      createElement(spec.component, { projectId: "p1", projectName: "Web App", teamId: "t1", teamName: "Acme Team" }),
    );
    await flush();
    await flush();
    expect(load.mock.lastCall?.[0]).toBe(`${spec.provider}-1`);
    // An unsaved change made for the first account.
    const checkbox = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const before = checkbox()?.checked;
    act(() => checkbox()?.click());
    if (before !== undefined) expect(checkbox()?.checked).toBe(!before);

    await act(async () => {
      host
        .querySelector('[role="combobox"]')
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const other = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === "Second account");
    await act(async () => {
      other?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await flush();

    expect(load.mock.lastCall?.[0]).toBe(`${spec.provider}-2`);
    expect(checkbox()?.checked).toBe(before);
  });

  it.each(migratedCards)("$name renders needs_reauth reconnect UI and triggers reconnect", async (spec) => {
    const conn: IntegrationConnection = {
      id: `${spec.provider}-expired`,
      provider: spec.provider,
      externalId: spec.externalId,
      label: spec.label,
      auth: "oauth",
      status: "needs_reauth",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [{ id: "p1", name: "Web App" }],
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      ...makeState([conn]),
      [spec.provider]: { available: true },
    });
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    const settingsSpy = spec.stubSettingsLoad();
    const startSpy = spec.startInstall();

    const { host, findButton, click } = mount(
      createElement(spec.component, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    expect(host.textContent).toContain("Needs reconnecting");
    expect(host.textContent).toContain(spec.reauthSnippet);
    expect(findButton("Add account")).toBeNull();
    expect(settingsSpy).not.toHaveBeenCalled();

    await click(spec.reconnectButtonLabel);
    expect(startSpy).toHaveBeenCalledWith(...spec.expectedStartArgs);
    expect(findButton("Connecting…")).not.toBeNull();
  });

  it("NotionDestination forwards state.notion.webhooks to PageSettings", async () => {
    const conn: IntegrationConnection = {
      id: "not-1",
      provider: "notion",
      externalId: "not-ws-1",
      label: "Acme Notion",
      auth: "oauth",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [{ id: "p1", name: "Web App" }],
    };
    const schema = {
      id: "ds-1",
      name: "Bug Tracker",
      properties: [
        { id: "title", name: "Name", type: "title" as const },
        {
          id: "status-1",
          name: "Status",
          type: "status" as const,
          options: [
            { id: "opt-open", name: "To do", group: "to_do" as const },
            { id: "opt-done", name: "Done", group: "complete" as const },
          ],
        },
      ],
    };

    const getIntegrations = vi.spyOn(api, "getIntegrations").mockResolvedValue({
      ...makeState([conn]),
      notion: { available: true, webhooks: false },
    });
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    vi.spyOn(api, "notionDataSources").mockResolvedValue([{ id: "ds-1", name: "Bug Tracker" }]);
    vi.spyOn(api, "notionSchema").mockResolvedValue(schema);

    const noWebhooks = mount(
      createElement(NotionDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();
    await flush();

    expect(noWebhooks.host.textContent).toContain(
      "This deployment has no Notion webhook set up (NOTION_WEBHOOK_TOKEN)",
    );

    getIntegrations.mockResolvedValue({
      ...makeState([conn]),
      notion: { available: true, webhooks: true },
    });
    const withWebhooks = mount(
      createElement(NotionDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();
    await flush();

    expect(withWebhooks.host.textContent).not.toContain("NOTION_WEBHOOK_TOKEN");
    expect(withWebhooks.host.textContent).toContain("When the page's status changes in Notion");
  });

  it("ZendeskDestination renders ConnectAccount subdomain form in empty state and submits parsed subdomain", async () => {
    vi.spyOn(api, "getIntegrations").mockResolvedValue({
      ...makeState([]),
      zendesk: { available: true },
    });
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    const startGate = deferred<{ url: string }>();
    const startZendesk = vi.spyOn(api, "startZendeskInstall").mockReturnValue(startGate.promise);

    const { host, button, findButton } = mount(
      createElement(ZendeskDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    const input = host.querySelector('input[aria-label="Zendesk address"]') as HTMLInputElement | null;
    expect(input).not.toBeNull();
    expect(button("Connect Zendesk").disabled).toBe(true);

    const setInputValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;

    await act(async () => {
      setInputValue?.call(input, "not valid!");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.textContent).toContain("That isn't a Zendesk address. It looks like acme.zendesk.com.");
    expect(button("Connect Zendesk").disabled).toBe(true);

    await act(async () => {
      setInputValue?.call(input, "acme.zendesk.com");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(button("Connect Zendesk").disabled).toBe(false);

    await act(async () => {
      button("Connect Zendesk").click();
    });
    expect(startZendesk).toHaveBeenCalledWith("p1", "acme");
    expect(findButton("Connecting…")).not.toBeNull();
  });

  it("LinearDestination says comments are paused too when needs_reauth and syncComments is enabled", async () => {
    const conn: IntegrationConnection = {
      id: "lin-1",
      provider: "linear",
      externalId: "org-1",
      label: "Acme Linear",
      auth: "oauth",
      status: "needs_reauth",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [{ id: "p1", name: "Web App" }],
    };
    const dest: ProjectDestination = {
      id: "d-lin",
      projectId: "p1",
      connectionId: "lin-1",
      provider: "linear",
      connectionStatus: "needs_reauth",
      config: {
        team: { id: "t1", name: "Engineering", key: "ENG" },
        bug: { labels: [] },
        feature: { labels: [] },
        syncComments: true,
      },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeState([conn]));
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);

    const { host } = mount(
      createElement(LinearDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();
    await flush();

    expect(host.textContent).toContain("Reports aren't being filed and comments aren't syncing. Connect Linear again");
  });

  it("SlackDestination renders InlineRetryError on channel load failure, recovers on Retry, and preserves needs_reauth", async () => {
    const activeConn: IntegrationConnection = {
      id: "sl-retry",
      provider: "slack",
      externalId: "T_RETRY",
      label: "Acme Slack",
      auth: "oauth",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [],
    };
    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeState([activeConn]));
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    const listChannels = vi
      .spyOn(api, "listSlackChannels")
      .mockRejectedValueOnce(new Error("Slack API timeout"))
      .mockResolvedValueOnce([{ id: "C1", name: "bug-reports", private: false, member: true }]);

    const { host, button } = mount(
      createElement(SlackDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toContain("Slack API timeout");

    const retryBtn = button("Retry");
    act(() => retryBtn.focus());
    await act(async () => {
      retryBtn.click();
    });
    await flush();

    expect(listChannels).toHaveBeenCalledTimes(2);
    expect(host.contains(document.activeElement)).toBe(true);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[role="combobox"][aria-label="Channel"]')).not.toBeNull();

    // needs_reauth still refreshes the parent card into the reconnect UI
    const getIntegrations = vi
      .spyOn(api, "getIntegrations")
      .mockReset()
      .mockResolvedValueOnce(makeState([activeConn]))
      .mockResolvedValueOnce(makeState([{ ...activeConn, status: "needs_reauth" }]));
    vi.spyOn(api, "listSlackChannels").mockRejectedValueOnce(
      new ApiError("Token revoked", 401, { code: "needs_reauth" }),
    );

    const reauthCard = mount(
      createElement(SlackDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();
    await flush();

    expect(getIntegrations).toHaveBeenCalledTimes(2);
    expect(reauthCard.findButton("Reconnect Slack")).not.toBeNull();
  });

  it("LinearDestination renders InlineRetryError for team list and team detail failures, retries the failed fetch, and preserves needs_reauth", async () => {
    const activeConn: IntegrationConnection = {
      id: "lin-retry",
      provider: "linear",
      externalId: "org-retry",
      label: "Acme Linear",
      auth: "oauth",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [],
    };
    const teamDetail = {
      id: "lt-1",
      name: "Engineering",
      key: "ENG",
      projects: [],
      labels: [],
      states: [],
    };

    // 1. listLinearTeams fails then recovers on Retry
    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeState([activeConn]));
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    const listTeams = vi
      .spyOn(api, "listLinearTeams")
      .mockRejectedValueOnce(new Error("Linear teams unavailable"))
      .mockResolvedValueOnce([{ id: "lt-1", name: "Engineering", key: "ENG" }]);
    const getTeam = vi.spyOn(api, "getLinearTeam").mockResolvedValue(teamDetail);

    const teamsCard = mount(
      createElement(LinearDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();

    const teamsAlert = teamsCard.host.querySelector('[role="alert"]');
    expect(teamsAlert?.getAttribute("aria-live")).toBe("assertive");
    expect(teamsAlert?.textContent).toContain("Linear teams unavailable");

    const retryTeams = teamsCard.button("Retry");
    act(() => retryTeams.focus());
    await act(async () => {
      retryTeams.click();
    });
    await flush();
    await flush();

    expect(listTeams).toHaveBeenCalledTimes(2);
    expect(getTeam).toHaveBeenCalledTimes(1);
    expect(teamsCard.host.contains(document.activeElement)).toBe(true);
    expect(teamsCard.host.querySelector('[role="alert"]')).toBeNull();
    expect(teamsCard.host.querySelector('[role="combobox"][aria-label="Team"]')).not.toBeNull();

    // 2. getLinearTeam fails then recovers on Retry without re-fetching listLinearTeams
    listTeams.mockReset().mockResolvedValue([{ id: "lt-1", name: "Engineering", key: "ENG" }]);
    getTeam
      .mockReset()
      .mockRejectedValueOnce(new Error("Linear team details unavailable"))
      .mockResolvedValueOnce(teamDetail);

    const detailCard = mount(
      createElement(LinearDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();
    await flush();

    const detailAlert = detailCard.host.querySelector('[role="alert"]');
    expect(detailAlert?.getAttribute("aria-live")).toBe("assertive");
    expect(detailAlert?.textContent).toContain("Linear team details unavailable");

    const retryDetail = detailCard.button("Retry");
    act(() => retryDetail.focus());
    await act(async () => {
      retryDetail.click();
    });
    await flush();

    expect(listTeams).toHaveBeenCalledTimes(1);
    expect(getTeam).toHaveBeenCalledTimes(2);
    expect(detailCard.host.contains(document.activeElement)).toBe(true);
    expect(detailCard.host.querySelector('[role="alert"]')).toBeNull();
    expect(detailCard.host.textContent).toContain("Feature requests");

    // 3. needs_reauth still refreshes the parent card into the reconnect UI
    const getIntegrations = vi
      .spyOn(api, "getIntegrations")
      .mockReset()
      .mockResolvedValueOnce(makeState([activeConn]))
      .mockResolvedValueOnce(makeState([{ ...activeConn, status: "needs_reauth" }]));
    listTeams.mockReset().mockRejectedValueOnce(new ApiError("Token expired", 401, { code: "needs_reauth" }));

    const reauthCard = mount(
      createElement(LinearDestination, {
        projectId: "p1",
        projectName: "Web App",
        teamId: "t1",
        teamName: "Acme Team",
      }),
    );
    await flush();
    await flush();

    expect(getIntegrations).toHaveBeenCalledTimes(2);
    expect(reauthCard.findButton("Reconnect Linear")).not.toBeNull();
  });
});
