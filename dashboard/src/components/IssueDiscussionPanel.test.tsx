import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, IssueComment, IssueEvent, TeamMember } from "@tellfix/shared";

import { IssueDiscussionPanel } from "./IssueDiscussionPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function makeIssue(): Issue {
  return {
    id: "i1",
    projectId: "p1",
    createdAt: "2026-07-01T00:00:00.000Z",
    status: "open",
    priority: "medium",
    kind: "bug",
    text: "Broken checkout",
    metadata: {
      url: "https://app.example.com/checkout",
      title: "Checkout",
      viewport: { width: 1280, height: 720 },
      devicePixelRatio: 2,
      userAgent: "test",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: [],
    },
  };
}

const SAMPLE_COMMENT: IssueComment = {
  id: "c1",
  issueId: "i1",
  authorId: "u1",
  body: "Looking into this now.",
  mentionedUserIds: [],
  createdAt: "2026-07-01T01:00:00.000Z",
  updatedAt: "2026-07-01T01:00:00.000Z",
  author: { id: "u1", name: "Alex Rivera", email: "alex@acme.io" },
};

const SAMPLE_EVENT: IssueEvent = {
  id: "ev1",
  issueId: "i1",
  kind: "status",
  from: "new",
  to: "open",
  actor: { id: "u1", name: "Alex Rivera" },
  createdAt: "2026-07-01T00:30:00.000Z",
};

const SAMPLE_MEMBER: TeamMember = {
  userId: "u2",
  email: "sam@acme.io",
  name: "Sam Lee",
  image: null,
  role: "member",
  joinedAt: "2026-07-01T00:00:00.000Z",
};

function setTextareaValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("IssueDiscussionPanel", () => {
  it("omits tab counts, shows loading messages, and defers default-tab selection until comments resolve", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <IssueDiscussionPanel
          issue={makeIssue()}
          comments={[]}
          commentsLoading
          events={[]}
          eventsLoading
          members={[]}
          membersLoading
          teamAdmin
          collaborationOn
          onCommentsChange={vi.fn()}
        />,
      );
    });

    const tabs = () => [...host.querySelectorAll('[role="tab"]')];
    expect(tabs()[0]?.textContent?.trim()).toBe("Discussion");
    expect(tabs()[1]?.textContent?.trim()).toBe("Activity");
    expect(host.textContent).toContain("Loading activity...");
    expect(host.textContent).toContain("Loading discussion...");
    expect(host.textContent).not.toContain("No discussion yet");

    // Once comments resolve with a thread, default tab switches to Discussion because reviewer hasn't picked a tab.
    act(() => {
      root.render(
        <IssueDiscussionPanel
          issue={makeIssue()}
          comments={[SAMPLE_COMMENT]}
          commentsLoading={false}
          events={[SAMPLE_EVENT]}
          eventsLoading={false}
          members={[SAMPLE_MEMBER]}
          membersLoading={false}
          teamAdmin
          collaborationOn
          onCommentsChange={vi.fn()}
        />,
      );
    });

    expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
    expect(tabs()[0]?.textContent?.trim()).toBe("Discussion 1");
    expect(tabs()[1]?.textContent?.trim()).toBe("Activity 3");
    expect(host.textContent).toContain("Looking into this now.");
  });

  it("shows Loading discussion... on Discussion tab when clicked during load, and respects manual tab choice", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <IssueDiscussionPanel
          issue={makeIssue()}
          comments={[]}
          commentsLoading
          events={[]}
          eventsLoading={false}
          members={[]}
          teamAdmin
          collaborationOn
          onCommentsChange={vi.fn()}
        />,
      );
    });

    const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    act(() => {
      tabs()[0]?.click();
    });
    expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
    expect(host.textContent).toContain("Loading discussion...");
    expect(host.textContent).not.toContain("No discussion yet");

    // Switching manually to Activity keeps Activity selected even after comments resolve with threads.
    act(() => {
      tabs()[1]?.click();
    });
    act(() => {
      root.render(
        <IssueDiscussionPanel
          issue={makeIssue()}
          comments={[SAMPLE_COMMENT]}
          commentsLoading={false}
          events={[]}
          eventsLoading={false}
          members={[]}
          teamAdmin
          collaborationOn
          onCommentsChange={vi.fn()}
        />,
      );
    });
    expect(tabs()[1]?.getAttribute("aria-selected")).toBe("true");
  });

  it("renders inline StatusBanner with Retry for failed comments and events instead of empty states", () => {
    const onRetryComments = vi.fn();
    const onRetryEvents = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <IssueDiscussionPanel
          issue={makeIssue()}
          comments={[]}
          commentsError="Comments 500"
          onRetryComments={onRetryComments}
          events={[]}
          eventsError="Activity 502"
          onRetryEvents={onRetryEvents}
          members={[]}
          teamAdmin
          collaborationOn
          onCommentsChange={vi.fn()}
        />,
      );
    });

    const tabs = () => [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs()[0]?.textContent?.trim()).toBe("Discussion");
    expect(tabs()[1]?.textContent?.trim()).toBe("Activity");

    const activityAlerts = [...host.querySelectorAll('[role="alert"]')].map((el) => el.textContent);
    expect(activityAlerts.some((t) => t?.includes("Activity 502"))).toBe(true);

    const retryButtons = [...host.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Retry");
    expect(retryButtons.length).toBeGreaterThanOrEqual(1);
    act(() => {
      retryButtons[0]?.click();
    });
    expect(onRetryEvents).toHaveBeenCalledTimes(1);

    // Switch to Discussion tab: shows inline retry banner, never "No discussion yet".
    act(() => {
      tabs()[0]?.click();
    });
    expect(host.textContent).not.toContain("No discussion yet");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Comments 500");

    const discussionRetry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Retry");
    act(() => {
      discussionRetry?.click();
    });
    expect(onRetryComments).toHaveBeenCalledTimes(1);
  });

  it("shows loading and inline Retry states in @mention popover when members are pending or failed", () => {
    const onRetryMembers = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <IssueDiscussionPanel
          issue={makeIssue()}
          comments={[]}
          events={[]}
          members={[]}
          membersLoading
          onRetryMembers={onRetryMembers}
          teamAdmin
          collaborationOn
          onCommentsChange={vi.fn()}
        />,
      );
    });

    const textarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="New comment"]');
    expect(textarea).not.toBeNull();
    act(() => {
      if (textarea) setTextareaValue(textarea, "Hey @s");
    });

    expect(host.textContent).toContain("Loading teammates...");

    act(() => {
      root.render(
        <IssueDiscussionPanel
          issue={makeIssue()}
          comments={[]}
          events={[]}
          members={[]}
          membersLoading={false}
          membersError="Members unavailable"
          onRetryMembers={onRetryMembers}
          teamAdmin
          collaborationOn
          onCommentsChange={vi.fn()}
        />,
      );
    });

    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Members unavailable");
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Retry");
    expect(retry).toBeDefined();
    act(() => {
      retry?.click();
    });
    expect(onRetryMembers).toHaveBeenCalledTimes(1);
  });
});
