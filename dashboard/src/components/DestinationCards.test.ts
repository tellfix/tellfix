import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { IntegrationConnection, IntegrationsState, ProjectDestination } from "@tellfix/shared";

import { api } from "../lib/api";
import { AzureDevopsDestination } from "./AzureDevopsDestination";
import { GithubDestination } from "./GithubDestination";
import { JiraDestination } from "./JiraDestination";
import { ShortcutDestination } from "./ShortcutDestination";
import { SlackDestination } from "./SlackDestination";
import { WebhookDestination } from "./WebhookDestination";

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

function mount(node: React.ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(createElement(MemoryRouter, null, node)));
  const button = (label: string) => {
    const el = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
    if (!el) throw new Error(`Button "${label}" not found. Available: ${[...host.querySelectorAll("button")].map((b) => b.textContent?.trim()).join(", ")}`);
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
    vi.spyOn(api, "jiraIssueType").mockResolvedValue({ environment: true, labels: true, required: [], unsupported: [] });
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
        bug: { type: "Bug", iteration: { kind: "backlog", path: "Acme Platform" }, tags: [], fields: [], bodyField: "System.Description" },
        feature: { type: "User Story", iteration: { kind: "backlog", path: "Acme Platform" }, tags: [], fields: [], bodyField: "System.Description" },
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

    await click("Remove");
    expect(deleteConn).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("endpoint URL and signing secret");

    await click("Cancel");
    expect(deleteConn).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')).toBeNull();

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

    vi.spyOn(api, "getIntegrations").mockResolvedValue({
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

    // Disconnect opens inline confirmation and dims body; Change token clears confirmation and opens token form
    await click("Disconnect");
    expect(deleteConn).not.toHaveBeenCalled();
    const alertText = host.querySelector('[role="alert"]')?.textContent ?? "";
    expect(alertText).toContain("2 projects (Web App, Mobile)");
    expect(alertText).toContain("API token and story settings");
    expect(host.querySelector('div[aria-hidden="true"]')).not.toBeNull();

    await click("Change token");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('div[aria-hidden="true"]')).toBeNull();
    expect(findButton("Cancel")).not.toBeNull();
    expect(host.textContent).toContain("API token");

    // Clicking Disconnect while changing token closes token form and arms disconnect confirmation
    await click("Disconnect");
    expect(findButton("Change token")).not.toBeNull();
    expect(host.querySelector('[role="alert"]')).not.toBeNull();

    await click("Cancel");
    expect(host.querySelector('[role="alert"]')).toBeNull();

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

    await act(async () => {
      disconnectGate.resolve({ ok: true });
    });
    await flush();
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
});
