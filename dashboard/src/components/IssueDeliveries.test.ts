import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Delivery, ProjectDestination } from "@tellfix/shared";

import { api, ApiError } from "../lib/api";
import { IssueDeliveries } from "./IssueDeliveries";
import { LiveAnnouncerProvider } from "./ui/live-announcer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("IssueDeliveries", () => {
  it("renders manual send buttons for unsent providers alongside existing sent and failed deliveries", async () => {
    const destinations: ProjectDestination[] = [
      {
        id: "dest-slack",
        projectId: "p1",
        connectionId: "c-slack",
        provider: "slack",
        config: { channel: { id: "C1", name: "bugs" } },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "dest-ado",
        projectId: "p1",
        connectionId: "c-ado",
        provider: "azure-devops",
        config: {
          organization: "acme",
          project: { id: "ap1", name: "Acme Platform" },
          team: { id: "at1", name: "Core" },
          areaPath: "Acme Platform",
          bug: { type: "Bug", iteration: { kind: "current" }, tags: [], fields: [], bodyField: "System.Description" },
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
      },
      {
        id: "dest-gh",
        projectId: "p1",
        connectionId: "c-gh",
        provider: "github",
        config: { owner: "acme", repo: "web", labels: [] },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const deliveries: Delivery[] = [
      {
        id: "d-slack",
        issueId: "i1",
        destinationId: "dest-slack",
        provider: "slack",
        status: "sent",
        url: "https://slack.example/msg/1",
        attempts: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "d-ado",
        issueId: "i1",
        destinationId: "dest-ado",
        provider: "azure-devops",
        status: "failed",
        error: "TF401349 area path missing",
        attempts: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    vi.spyOn(api, "listDestinations").mockResolvedValue(destinations);
    const gate = deferred<Delivery[]>();
    const sendIssue = vi.spyOn(api, "sendIssue").mockReturnValue(gate.promise);
    const onChange = vi.fn();

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(IssueDeliveries, {
          issueId: "i1",
          projectId: "p1",
          deliveries,
          onChange,
        }),
      ),
    );
    await flush();

    const buttons = () => [...host.querySelectorAll("button")];
    const labels = () => buttons().map((b) => b.textContent?.trim());
    expect(labels()).toEqual(["Retry", "Send to GitHub"]);

    const sendGh = buttons().find((b) => b.textContent?.trim() === "Send to GitHub");
    expect(sendGh).toBeDefined();
    await act(async () => {
      sendGh?.click();
    });

    expect(sendIssue).toHaveBeenCalledWith("i1", "github", "dest-gh");
    // All send and retry buttons are disabled while busy; only the clicked provider shows Sending…
    expect(buttons().every((b) => b.disabled)).toBe(true);
    expect(labels()).toEqual(["Retry", "Sending…"]);

    const next: Delivery[] = [
      ...deliveries,
      {
        id: "d-gh",
        issueId: "i1",
        destinationId: "dest-gh",
        provider: "github",
        status: "sent",
        externalId: "99",
        url: "https://github.com/acme/web/issues/99",
        attempts: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    await act(async () => {
      gate.resolve(next);
    });
    await flush();
    expect(onChange).toHaveBeenCalledWith(next);
  });

  it("offers each unsent webhook by its label, never a status-only one, and no Retry where the destination is gone", async () => {
    const hook = (id: string, label: string, events: string[]): ProjectDestination =>
      ({
        id,
        projectId: "p1",
        connectionId: `c-${id}`,
        provider: "webhook",
        label,
        config: { url: `https://${id}.example/hook`, events },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      }) as ProjectDestination;
    const destinations: ProjectDestination[] = [
      hook("wa", "Zapier", ["issue.created"]),
      hook("wb", "n8n", ["issue.created"]),
      hook("ws", "Status feed", ["issue.status_changed"]),
    ];
    const deliveries: Delivery[] = [
      {
        id: "d-wa",
        issueId: "i1",
        destinationId: "wa",
        provider: "webhook",
        status: "sent",
        attempts: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "d-old",
        issueId: "i1",
        provider: "github",
        status: "failed",
        error: "HTTP 404",
        attempts: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    vi.spyOn(api, "listDestinations").mockResolvedValue(destinations);
    const sendIssue = vi.spyOn(api, "sendIssue").mockResolvedValue(deliveries);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(createElement(IssueDeliveries, { issueId: "i1", projectId: "p1", deliveries, onChange: vi.fn() })),
    );
    await flush();

    const buttons = () => [...host.querySelectorAll("button")];
    expect(buttons().map((b) => b.textContent?.trim())).toEqual(["Send to Webhook (n8n)"]);
    await act(async () => {
      buttons()[0]?.click();
    });
    expect(sendIssue).toHaveBeenCalledWith("i1", "webhook", "wb");
  });

  it("shows a comment sync indicator only on sent deliveries whose destination has syncComments enabled", async () => {
    const destinations: ProjectDestination[] = [
      {
        id: "dest-gh-on",
        projectId: "p1",
        connectionId: "c-gh",
        provider: "github",
        config: { owner: "acme", repo: "web", labels: [], syncComments: true },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "dest-lin-off",
        projectId: "p1",
        connectionId: "c-lin",
        provider: "linear",
        config: {
          team: { id: "t1", name: "Eng", key: "ENG" },
          bug: { labels: [] },
          feature: { labels: [] },
          syncComments: false,
        },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "dest-jira-failed",
        projectId: "p1",
        connectionId: "c-jira",
        provider: "jira",
        config: {
          siteUrl: "https://acme.atlassian.net",
          project: { id: "10001", key: "WEB", name: "Web" },
          bug: { issueType: { id: "10004", name: "Bug" }, labels: [], fields: [], environment: false },
          feature: { issueType: { id: "10006", name: "Story" }, labels: [], fields: [], environment: false },
          syncComments: true,
        },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const deliveries: Delivery[] = [
      {
        id: "d-gh",
        issueId: "i1",
        destinationId: "dest-gh-on",
        provider: "github",
        status: "sent",
        externalId: "42",
        url: "https://github.com/acme/web/issues/42",
        attempts: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "d-lin",
        issueId: "i1",
        destinationId: "dest-lin-off",
        provider: "linear",
        status: "sent",
        externalId: "ENG-1",
        url: "https://linear.app/acme/issue/ENG-1",
        attempts: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "d-jira",
        issueId: "i1",
        destinationId: "dest-jira-failed",
        provider: "jira",
        status: "failed",
        error: "HTTP 500",
        attempts: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    vi.spyOn(api, "listDestinations").mockResolvedValue(destinations);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(createElement(IssueDeliveries, { issueId: "i1", projectId: "p1", deliveries, onChange: vi.fn() })),
    );
    await flush();

    const syncedBadges = [...host.querySelectorAll('[title^="Comments synced with "]')];
    expect(syncedBadges).toHaveLength(1);
    expect(syncedBadges[0]?.getAttribute("title")).toBe("Comments synced with GitHub");
    expect(syncedBadges[0]?.textContent).toContain("Comments synced");
  });

  it("takes no room while destinations first load, so reports without any do not jump", async () => {
    const gate = deferred<ProjectDestination[]>();
    vi.spyOn(api, "listDestinations").mockReturnValue(gate.promise);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(IssueDeliveries, { issueId: "i1", projectId: "p1", deliveries: [], onChange: vi.fn() }),
      ),
    );

    expect(host.innerHTML).toBe("");

    await act(async () => {
      gate.resolve([]);
    });
    await flush();

    expect(host.textContent).toBe("");
  });

  it("renders an inline StatusBanner with Retry on destination load failure and recovers on click", async () => {
    const dest: ProjectDestination = {
      id: "dest-gh",
      projectId: "p1",
      connectionId: "c-gh",
      provider: "github",
      config: { owner: "acme", repo: "web", labels: [] },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const again = deferred<ProjectDestination[]>();
    const listDestinations = vi
      .spyOn(api, "listDestinations")
      .mockRejectedValueOnce(new Error("Gateway timeout"))
      .mockReturnValueOnce(again.promise);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(IssueDeliveries, { issueId: "i1", projectId: "p1", deliveries: [], onChange: vi.fn() }),
      ),
    );
    await flush();

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Gateway timeout");

    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Retry");
    expect(retry).toBeDefined();
    await act(async () => {
      retry?.focus();
      retry?.click();
    });
    expect(host.textContent).toContain("Loading destinations...");
    // Retry is gone: its row holds the keyboard's place.
    expect(document.activeElement).toBe(host.firstElementChild);

    await act(async () => again.resolve([dest]));
    await flush();

    expect(document.activeElement).toBe(host.firstElementChild);
    expect(listDestinations).toHaveBeenCalledTimes(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).toContain("Send to GitHub");
  });

  it("shows reconnect warning for needs_reauth and failed status when a comment sync failed instead of Comments synced", async () => {
    const destinations: ProjectDestination[] = [
      {
        id: "dest-lin",
        projectId: "p1",
        connectionId: "c-lin",
        provider: "linear",
        connectionStatus: "needs_reauth",
        config: {
          team: { id: "t1", name: "Eng", key: "ENG" },
          bug: { labels: [] },
          feature: { labels: [] },
          syncComments: true,
        },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "dest-gh",
        projectId: "p1",
        connectionId: "c-gh",
        provider: "github",
        connectionStatus: "active",
        config: { owner: "acme", repo: "web", labels: [], syncComments: true },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const deliveries: Delivery[] = [
      {
        id: "d-lin",
        issueId: "i1",
        destinationId: "dest-lin",
        provider: "linear",
        status: "sent",
        externalId: "ENG-42",
        url: "https://linear.app/acme/issue/ENG-42",
        attempts: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "d-gh",
        issueId: "i1",
        destinationId: "dest-gh",
        provider: "github",
        status: "sent",
        externalId: "99",
        url: "https://github.com/acme/web/issues/99",
        attempts: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const comments = [
      {
        id: "c1",
        issueId: "i1",
        authorId: "u1",
        body: "Investigating now",
        visibility: "public" as const,
        mentionedUserIds: [],
        createdAt: "2026-01-01T01:00:00.000Z",
        updatedAt: "2026-01-01T01:00:00.000Z",
        outboundSyncs: [
          {
            destinationId: "dest-gh",
            provider: "github" as const,
            status: "failed" as const,
            error: "GitHub returned 502",
            attempts: 1,
            updatedAt: "2026-01-01T01:00:01.000Z",
          },
        ],
      },
    ];
    vi.spyOn(api, "listDestinations").mockResolvedValue(destinations);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(IssueDeliveries, { issueId: "i1", projectId: "p1", deliveries, comments, onChange: vi.fn() }),
      ),
    );
    await flush();

    // Linear destination is needs_reauth -> shows reconnect link, not "Comments synced"
    const reconnectLink = [...host.querySelectorAll("a")].find((a) =>
      a.textContent?.includes("Reconnect Linear for comment sync"),
    );
    expect(reconnectLink).toBeDefined();
    expect(reconnectLink?.getAttribute("href")).toBe("/projects/p1/settings?tab=destinations");

    // GitHub destination has a failed comment sync -> shows "Comment sync failed"
    expect(host.textContent).toContain("Comment sync failed");
    expect(host.textContent).not.toContain("Comments synced");
  });

  it("announces send and retry outcomes politely via LiveAnnouncerProvider without moving focus", async () => {
    const destinations: ProjectDestination[] = [
      {
        id: "dest-gh",
        projectId: "p1",
        connectionId: "c-gh",
        provider: "github",
        config: { owner: "acme", repo: "web", labels: [] },
        enabled: true,
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "dest-ado",
        projectId: "p1",
        connectionId: "c-ado",
        provider: "azure-devops",
        config: {
          organization: "acme",
          project: { id: "ap1", name: "Acme Platform" },
          team: { id: "at1", name: "Core" },
          areaPath: "Acme Platform",
          bug: { type: "Bug", iteration: { kind: "current" }, tags: [], fields: [], bodyField: "System.Description" },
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
      },
    ];
    const deliveries: Delivery[] = [
      {
        id: "d-ado",
        issueId: "i1",
        destinationId: "dest-ado",
        provider: "azure-devops",
        status: "failed",
        error: "TF401349 area path missing",
        attempts: 1,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];

    vi.spyOn(api, "listDestinations").mockResolvedValue(destinations);
    vi.spyOn(api, "sendIssue")
      .mockResolvedValueOnce([
        ...deliveries,
        {
          id: "d-gh",
          issueId: "i1",
          destinationId: "dest-gh",
          provider: "github",
          status: "sent",
          externalId: "99",
          url: "https://github.com/acme/web/issues/99",
          attempts: 1,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ])
      .mockResolvedValueOnce([
        {
          id: "d-ado",
          issueId: "i1",
          destinationId: "dest-ado",
          provider: "azure-devops",
          status: "sent",
          attempts: 2,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ]);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(
          LiveAnnouncerProvider,
          null,
          createElement(IssueDeliveries, {
            issueId: "i1",
            projectId: "p1",
            deliveries,
            onChange: vi.fn(),
          }),
        ),
      ),
    );
    await flush();

    const polite = () => host.querySelector('[data-live-announcer="polite"]')?.textContent?.trim() ?? "";

    const sendGh = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Send to GitHub");
    expect(sendGh).toBeDefined();
    await act(async () => {
      sendGh?.focus();
      sendGh?.click();
    });
    await flush();
    expect(polite()).toBe("Sent to GitHub");
    expect(document.activeElement).toBe(sendGh);

    const retryAdo = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Retry");
    expect(retryAdo).toBeDefined();
    await act(async () => {
      retryAdo?.focus();
      retryAdo?.click();
    });
    await flush();
    expect(polite()).toBe("Sent to Azure DevOps");
    expect(document.activeElement).toBe(retryAdo);
  });

  it("renders retrying and in-flight notices with role='status' and does not duplicate announcements on error or notice", async () => {
    const dest: ProjectDestination = {
      id: "dest-gh",
      projectId: "p1",
      connectionId: "c-gh",
      provider: "github",
      config: { owner: "acme", repo: "web", labels: [] },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    };
    const again = deferred<ProjectDestination[]>();
    vi.spyOn(api, "listDestinations")
      .mockRejectedValueOnce(new Error("Gateway timeout"))
      .mockReturnValueOnce(again.promise);
    vi.spyOn(api, "sendIssue")
      .mockRejectedValueOnce(
        new ApiError("Already sending to GitHub.", 409, {
          error: "Already sending to GitHub.",
          code: "delivery_in_flight",
        }),
      )
      .mockRejectedValueOnce(new Error("GitHub 502"));
    vi.spyOn(api, "getIssue").mockResolvedValue({
      id: "i1",
      projectId: "p1",
      createdAt: "2026-01-01T00:00:00.000Z",
      status: "open",
      priority: "medium",
      kind: "bug",
      text: "Bug",
      metadata: {
        url: "https://example.com",
        title: "Example",
        viewport: { width: 1280, height: 720 },
        devicePixelRatio: 1,
        userAgent: "test",
        language: "en",
        timezone: "UTC",
        consoleErrors: [],
      },
      deliveries: [],
    });

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(
          LiveAnnouncerProvider,
          null,
          createElement(IssueDeliveries, {
            issueId: "i1",
            projectId: "p1",
            deliveries: [],
            onChange: vi.fn(),
          }),
        ),
      ),
    );
    await flush();

    const polite = () => host.querySelector('[data-live-announcer="polite"]')?.textContent?.trim() ?? "";
    const inlineStatuses = () => [...host.querySelectorAll('[role="status"]:not([data-live-announcer])')];

    // Retry loading destinations shows role="status" aria-live="polite"
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Retry");
    await act(async () => {
      retry?.click();
    });
    const retryingBanner = inlineStatuses().find((el) => el.textContent?.trim() === "Loading destinations...");
    expect(retryingBanner).toBeDefined();
    expect(retryingBanner?.getAttribute("aria-live")).toBe("polite");

    await act(async () => again.resolve([dest]));
    await flush();

    // In-flight 409 renders notice in StatusBanner (role="status") without calling announce()
    const sendGh = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Send to GitHub");
    await act(async () => {
      sendGh?.click();
    });
    await flush();
    const noticeBanner = inlineStatuses().find((el) => el.textContent?.trim() === "Already sending to GitHub.");
    expect(noticeBanner).toBeDefined();
    expect(noticeBanner?.getAttribute("aria-live")).toBe("polite");
    expect(polite()).toBe("");

    // Generic error renders in StatusBanner (role="alert") without calling announce()
    await act(async () => {
      sendGh?.click();
    });
    await flush();
    expect(host.querySelector('[role="alert"]:not([data-live-announcer])')?.textContent).toContain("GitHub 502");
    expect(polite()).toBe("");
  });
});
