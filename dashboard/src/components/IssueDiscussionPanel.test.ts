import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, IssueComment } from "@tellfix/shared";

import { api } from "../lib/api";
import { IssueDiscussionPanel } from "./IssueDiscussionPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

const baseIssue: Issue = {
  id: "iss-1",
  projectId: "proj-1",
  kind: "bug",
  status: "open",
  priority: "none",
  text: "Save button fails",
  metadata: {
    url: "https://app.example.com",
    title: "App",
    viewport: { width: 1280, height: 800 },
    devicePixelRatio: 1,
    userAgent: "UA",
    language: "en",
    timezone: "UTC",
    consoleErrors: [],
  },
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("IssueDiscussionPanel", () => {
  it("renders external author name and provider badge on synced comments in Discussion and Activity tabs", () => {
    const comments: IssueComment[] = [
      {
        id: "c-local",
        issueId: "iss-1",
        author: { id: "u1", name: "Jane Doe", email: "jane@example.com" },
        visibility: "public",
        body: "Looking into this now.",
        mentionedUserIds: [],
        createdAt: "2026-01-01T01:00:00.000Z",
        updatedAt: "2026-01-01T01:00:00.000Z",
      },
      {
        id: "c-gh",
        issueId: "iss-1",
        visibility: "internal",
        body: "Reproduced in Safari 18.",
        mentionedUserIds: [],
        externalProvider: "github",
        externalDestinationId: "dest-gh",
        externalCommentId: "7001",
        externalAuthorName: "octocat",
        createdAt: "2026-01-01T02:00:00.000Z",
        updatedAt: "2026-01-01T02:00:00.000Z",
      },
      {
        id: "c-jira",
        issueId: "iss-1",
        visibility: "internal",
        body: "Fix merged to main.",
        mentionedUserIds: [],
        externalProvider: "jira",
        externalDestinationId: "dest-jira",
        externalCommentId: "10500",
        externalAuthorName: "Priya",
        createdAt: "2026-01-01T03:00:00.000Z",
        updatedAt: "2026-01-01T03:00:00.000Z",
      },
    ];

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(IssueDiscussionPanel, {
          issue: baseIssue,
          comments,
          events: [],
          members: [],
          currentUserId: "u1",
          teamAdmin: true,
          collaborationOn: true,
          onCommentsChange: vi.fn(),
        }),
      ),
    );

    // Discussion tab is active by default when comments exist
    expect(host.textContent).toContain("Jane Doe");
    expect(host.textContent).toContain("octocat");
    expect(host.textContent).toContain("GitHub");
    expect(host.textContent).toContain("Priya");
    expect(host.textContent).toContain("Jira");
    expect(host.querySelector('[title="Synced from GitHub"]')).not.toBeNull();
    expect(host.querySelector('[title="Synced from Jira"]')).not.toBeNull();

    // Switch to Activity tab and confirm external attribution and Public reply label are shown there too
    const activityTab = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Activity"));
    expect(activityTab).toBeDefined();
    act(() => {
      activityTab?.click();
    });
    expect(host.textContent).toContain("Public reply · Jane Doe");
    expect(host.textContent).not.toContain("Internal only · Jane Doe");
    expect(host.textContent).toContain("octocat");
    expect(host.textContent).toContain("GitHub");
    expect(host.textContent).toContain("Priya");
    expect(host.textContent).toContain("Jira");
  });

  it("defaults new comments to internal-only and notes linked trackers when composing a public reply", async () => {
    vi.spyOn(api, "getPublicReplyAudience").mockResolvedValue({
      reporterEmail: "user@example.com",
      onShareLink: false,
    });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(IssueDiscussionPanel, {
          issue: baseIssue,
          comments: [],
          events: [],
          members: [],
          currentUserId: "u1",
          teamAdmin: true,
          collaborationOn: true,
          commentSyncProviders: ["github"],
          onCommentsChange: vi.fn(),
        }),
      ),
    );

    expect(host.querySelector('input[type="checkbox"]')).toBeNull();
    expect(host.textContent).toContain("Internal only · Cmd/Ctrl + Enter to post");
    expect(host.textContent).not.toContain("Also posts to GitHub");

    const publicRadio = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) =>
      b.textContent?.includes("Public reply"),
    );
    expect(publicRadio).toBeDefined();
    await act(async () => {
      publicRadio?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(host.textContent).toContain("Emails user@example.com.");
    expect(host.textContent).toContain("Also posts to GitHub (edits & deletions stay in Tellfix).");
  });
  it("notes linked trackers on a public thread reply but not on a reply in a guest's thread", async () => {
    vi.spyOn(api, "getPublicReplyAudience").mockResolvedValue({ reporterEmail: null, onShareLink: true });
    const thread = (id: string, extra: Partial<IssueComment>): IssueComment => ({
      id,
      issueId: "iss-1",
      visibility: "public",
      body: `Thread ${id}`,
      mentionedUserIds: [],
      createdAt: "2026-01-01T01:00:00.000Z",
      updatedAt: "2026-01-01T01:00:00.000Z",
      ...extra,
    });
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(IssueDiscussionPanel, {
          issue: baseIssue,
          comments: [
            thread("c-team", { author: { id: "u1", name: "Jane Doe", email: "jane@example.com" } }),
            thread("c-guest", { guestName: "Pat", guestEmail: "pat@client.com" }),
          ],
          events: [],
          members: [],
          currentUserId: "u1",
          teamAdmin: true,
          collaborationOn: true,
          commentSyncProviders: ["github"],
          onCommentsChange: vi.fn(),
        }),
      ),
    );
    const replies = [...host.querySelectorAll<HTMLInputElement>('input[aria-label="Reply publicly to thread"]')];
    expect(replies).toHaveLength(2);
    await act(async () => {
      replies[0]?.focus();
      await Promise.resolve();
      await Promise.resolve();
    });
    const hintOf = (field: Element) => document.getElementById(field.getAttribute("aria-describedby")!)?.textContent;
    expect(hintOf(replies[0]!)).toContain("Also posts to GitHub");
    expect(hintOf(replies[1]!)).toBe("Public. Emails neither the guest nor the reporter. Shown on the share link.");
  });
});
