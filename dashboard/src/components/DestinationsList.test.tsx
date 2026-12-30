import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { IntegrationConnection, IntegrationsState, Project, ProjectDestination } from "@tellfix/shared";

import { api } from "../lib/api";
import { DESTINATION_PROVIDERS } from "../lib/destinations";
import { DestinationsList } from "./DestinationsList";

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

const PROJECT: Project = {
  id: "p1",
  name: "Tellfix Web",
  key: "pk_test_key",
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
  team: { id: "t1", name: "Acme Team", role: "admin" },
  createdAt: "2026-01-01T00:00:00.000Z",
};

function makeAllAvailableState(connections: IntegrationConnection[] = []): IntegrationsState {
  return {
    github: { available: true },
    azureDevops: { available: true },
    gitlab: { available: true, oauth: true, url: "https://gitlab.com" },
    jira: { available: true },
    linear: { available: true },
    shortcut: { available: true },
    clickup: { available: true },
    trello: { available: true },
    asana: { available: true },
    zendesk: { available: true },
    intercom: { available: true },
    notion: { available: true },
    monday: { available: true },
    basecamp: { available: true },
    wrike: { available: true },
    teamwork: { available: true },
    slack: { available: true },
    teams: { available: true },
    discord: { available: true },
    webhook: { available: true },
    connections,
  };
}

async function flush() {
  for (let i = 0; i < 6; i++) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function waitFor<T>(fn: () => T | null | undefined, timeoutMs = 2000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = fn();
    if (result) return result;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
  throw new Error("Timed out waiting for condition");
}

function mountList(props?: Partial<React.ComponentProps<typeof DestinationsList>>) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(
      <MemoryRouter>
        <DestinationsList project={PROJECT} admin {...props} />
      </MemoryRouter>,
    );
  });

  const button = (label: string, container: ParentNode = host) => {
    const el = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
    if (!el) {
      throw new Error(
        `Button "${label}" not found. Available: ${[...container.querySelectorAll("button")].map((b) => b.textContent?.trim()).join(", ")}`,
      );
    }
    return el;
  };
  const findButton = (label: string, container: ParentNode = host) =>
    [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) ?? null;
  const group = (name: string) => host.querySelector<HTMLElement>(`[role="group"][aria-label="${name}"]`);

  return { host, button, findButton, group };
}

describe("DestinationsList unconfigured card dismissal", () => {
  it.each(DESTINATION_PROVIDERS)(
    "dismisses unconfigured $name card, returns it to Add destination, and restores focus",
    async ({ name }) => {
      vi.spyOn(api, "getIntegrations").mockResolvedValue(makeAllAvailableState());
      vi.spyOn(api, "listDestinations").mockResolvedValue([]);

      const { button, findButton, group } = mountList();
      await flush();

      await act(async () => {
        button(name).click();
      });
      await flush();

      const card = group(name);
      expect(card).not.toBeNull();
      expect(findButton(name)).toBeNull();

      const cancelButton = await waitFor(() => findButton("Cancel", card ?? undefined));
      await act(async () => {
        cancelButton.click();
      });
      await flush();

      expect(group(name)).toBeNull();
      const restored = findButton(name);
      expect(restored).not.toBeNull();
      expect(document.activeElement).toBe(restored);
    },
  );

  it("dismisses an unavailable OAuth card opened via initialExpanded", async () => {
    const state = makeAllAvailableState();
    state.linear = { available: false };
    vi.spyOn(api, "getIntegrations").mockResolvedValue(state);
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    const { findButton, group } = mountList({ initialExpanded: "linear" });
    await flush();

    const card = await waitFor(() => group("Linear"));
    const cancelButton = await waitFor(() => findButton("Cancel", card));
    expect(card.textContent).toContain("Linear isn't set up on this deployment.");

    await act(async () => {
      cancelButton.click();
    });
    await flush();

    expect(group("Linear")).toBeNull();
  });

  it("dismisses unconfigured Webhook and Chat cards from their expanded URL forms and restores focus", async () => {
    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeAllAvailableState());
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);

    const { button, findButton, group } = mountList();
    await flush();

    // Webhook: open card -> expand URL form -> Cancel dismisses card and focuses Webhook button
    await act(async () => {
      button("Webhook").click();
    });
    await flush();
    const webhookCard = await waitFor(() => group("Webhook"));
    const addWebhookBtn = await waitFor(() => findButton("Add webhook", webhookCard));
    await act(async () => {
      addWebhookBtn.click();
    });
    expect(webhookCard.querySelector('input[type="url"]')).not.toBeNull();
    await act(async () => {
      button("Cancel", webhookCard).click();
    });
    await flush();
    expect(group("Webhook")).toBeNull();
    expect(document.activeElement).toBe(findButton("Webhook"));

    // Discord: open card -> expand URL form -> Cancel dismisses card and focuses Discord button
    await act(async () => {
      button("Discord").click();
    });
    await flush();
    const discordCard = await waitFor(() => group("Discord"));
    const addDiscordBtn = await waitFor(() => findButton("Add Discord", discordCard));
    await act(async () => {
      addDiscordBtn.click();
    });
    expect(discordCard.querySelector('input[type="url"]')).not.toBeNull();
    await act(async () => {
      button("Cancel", discordCard).click();
    });
    await flush();
    expect(group("Discord")).toBeNull();
    expect(document.activeElement).toBe(findButton("Discord"));

    // Microsoft Teams: open card -> expand URL form -> Cancel dismisses card and focuses Teams button
    await act(async () => {
      button("Microsoft Teams").click();
    });
    await flush();
    const teamsCard = await waitFor(() => group("Microsoft Teams"));
    const addTeamsBtn = await waitFor(() => findButton("Add Microsoft Teams", teamsCard));
    await act(async () => {
      addTeamsBtn.click();
    });
    expect(teamsCard.querySelector('input[type="url"]')).not.toBeNull();
    await act(async () => {
      button("Cancel", teamsCard).click();
    });
    await flush();
    expect(group("Microsoft Teams")).toBeNull();
    expect(document.activeElement).toBe(findButton("Microsoft Teams"));
  });

  it.each([
    { name: "Shortcut", method: "connectShortcut", open: null },
    { name: "Azure DevOps", method: "connectAzureDevops", open: null },
    { name: "GitLab", method: "connectGitlab", open: "Use your own GitLab server" },
  ] as const)("holds Cancel on the $name card while its token is being checked", async ({ name, method, open }) => {
    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeAllAvailableState());
    vi.spyOn(api, "listDestinations").mockResolvedValue([]);
    let reject: (error: Error) => void = () => {};
    vi.spyOn(api, method).mockImplementation(() => new Promise<never>((_, r) => (reject = r)));

    const { button, findButton, group } = mountList();
    await flush();
    await act(async () => button(name).click());
    await flush();
    const card = await waitFor(() => group(name));
    if (open) {
      // The card's code loads on first use: until then the group is a placeholder.
      const openButton = await waitFor(() => findButton(open, card));
      await act(async () => openButton.click());
    }
    const form = await waitFor(() => card.querySelector("form"));
    expect(button("Cancel", card).disabled).toBe(false);

    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(button("Cancel", card).disabled).toBe(true);

    // Rejected: nothing was connected, so the card can be dismissed again.
    await act(async () => reject(new Error("That token was rejected.")));
    expect(card.textContent).toContain("That token was rejected.");
    expect(button("Cancel", card).disabled).toBe(false);
    await act(async () => button("Cancel", card).click());
    await flush();
    expect(group(name)).toBeNull();
  });

  it("keeps a configured Webhook card mounted when Cancel is clicked inside Add another webhook", async () => {
    const conn: IntegrationConnection = {
      id: "wh-1",
      provider: "webhook",
      externalId: "wh_1",
      label: "hooks.zapier.com",
      auth: "secret",
      status: "active",
      createdAt: "2026-01-01T00:00:00.000Z",
      usedByProjects: [{ id: "p1", name: "Tellfix Web" }],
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
    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeAllAvailableState([conn]));
    vi.spyOn(api, "listDestinations").mockResolvedValue([dest]);

    const { button, findButton, group } = mountList();
    await flush();

    const webhookCard = await waitFor(() => group("Webhook"));
    const addAnotherBtn = await waitFor(() => findButton("Add another webhook", webhookCard));
    expect(findButton("Cancel", webhookCard)).toBeNull();

    await act(async () => {
      addAnotherBtn.click();
    });
    expect(webhookCard.querySelector('input[type="url"]')).not.toBeNull();

    await act(async () => {
      button("Cancel", webhookCard).click();
    });
    await flush();

    // Card remains mounted, inline form collapsed back to Add another webhook
    expect(group("Webhook")).not.toBeNull();
    expect(webhookCard.querySelector('input[type="url"]')).toBeNull();
    expect(findButton("Add another webhook", webhookCard)).not.toBeNull();
  });

  it("does not render an unconfigured dismiss Cancel button on configured cards", async () => {
    const connections: IntegrationConnection[] = [
      {
        id: "gh-1",
        provider: "github",
        externalId: "101",
        label: "acme",
        auth: "app",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
        usedByProjects: [{ id: "p1", name: "Tellfix Web" }],
      },
      {
        id: "sc-1",
        provider: "shortcut",
        externalId: "sc-1",
        label: "Acme Shortcut",
        auth: "pat",
        status: "active",
        createdAt: "2026-01-01T00:00:00.000Z",
        usedByProjects: [{ id: "p1", name: "Tellfix Web" }],
      },
    ];
    const destinations: ProjectDestination[] = [
      {
        id: "d-gh",
        projectId: "p1",
        connectionId: "gh-1",
        provider: "github",
        config: { owner: "acme", repo: "web", labels: [], featureLabels: [], syncStatus: false },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    vi.spyOn(api, "getIntegrations").mockResolvedValue(makeAllAvailableState(connections));
    vi.spyOn(api, "listDestinations").mockResolvedValue(destinations);
    vi.spyOn(api, "listRepos").mockResolvedValue([
      { owner: "acme", name: "web", fullName: "acme/web", private: false },
    ]);
    vi.spyOn(api, "shortcutWorkflows").mockResolvedValue([]);
    vi.spyOn(api, "shortcutGroups").mockResolvedValue([]);

    const { findButton, group } = mountList({ initialExpanded: "github" });
    await flush();

    const ghCard = group("GitHub");
    const scCard = group("Shortcut");
    expect(ghCard).not.toBeNull();
    expect(scCard).not.toBeNull();
    expect(findButton("Cancel", ghCard ?? undefined)).toBeNull();
    expect(findButton("Cancel", scCard ?? undefined)).toBeNull();
  });
});
