import { act, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, IssueComment, IssueEvent, ProjectDestination, TeamMember } from "@tellfix/shared";

import { api } from "../lib/api";
import { ConfirmProvider } from "./ConfirmProvider";
import { IssueDiscussionPanel } from "./IssueDiscussionPanel";
import { LiveAnnouncerProvider } from "./ui/live-announcer";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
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
  visibility: "internal",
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

const ISSUE: Issue = {
  id: "iss_1",
  projectId: "proj_1",
  kind: "bug",
  status: "new",
  priority: "none",
  text: "Clicking Pay throws 500",
  metadata: {
    url: "https://shop.test/checkout",
    title: "Checkout",
    viewport: { width: 1280, height: 800 },
    devicePixelRatio: 1,
    userAgent: "test",
    language: "en",
    timezone: "UTC",
    consoleErrors: [],
  },
  createdAt: "2026-07-01T10:00:00.000Z",
};

const MEMBERS: TeamMember[] = [
  {
    userId: "u1",
    name: "Alice Nguyen",
    email: "alice@acme.io",
    image: null,
    role: "owner",
    joinedAt: "2026-06-01T00:00:00.000Z",
  },
  {
    userId: "u2",
    name: "Bob Chen",
    email: "bob@acme.io",
    image: null,
    role: "admin",
    joinedAt: "2026-06-02T00:00:00.000Z",
  },
  {
    userId: "u3",
    name: "Cara Patel",
    email: "cara@acme.io",
    image: null,
    role: "member",
    joinedAt: "2026-06-03T00:00:00.000Z",
  },
];

const ROOT_COMMENT: IssueComment = {
  id: "c1",
  issueId: ISSUE.id,
  authorId: "u1",
  author: { id: "u1", name: "Alice Nguyen", email: "alice@acme.io" },
  visibility: "internal",
  body: "Initial note",
  mentionedUserIds: [],
  createdAt: "2026-07-01T01:00:00.000Z",
  updatedAt: "2026-07-01T01:00:00.000Z",
};

const REPLY_COMMENT: IssueComment = {
  id: "c2",
  issueId: ISSUE.id,
  parentCommentId: "c1",
  authorId: "u1",
  author: { id: "u1", name: "Alice Nguyen", email: "alice@acme.io" },
  visibility: "internal",
  body: "Follow-up reply",
  mentionedUserIds: [],
  createdAt: "2026-07-01T02:00:00.000Z",
  updatedAt: "2026-07-01T02:00:00.000Z",
};

const A11Y_MEMBERS: TeamMember[] = [
  {
    userId: "u_alice",
    email: "alice@acme.test",
    name: "Alice Chen",
    image: null,
    role: "admin",
    joinedAt: "2026-01-01T00:00:00Z",
  },
  {
    userId: "u_bob",
    email: "bob@acme.test",
    name: "Bob Ortiz",
    image: null,
    role: "member",
    joinedAt: "2026-01-02T00:00:00Z",
  },
];

const A11Y_COMMENTS: IssueComment[] = [
  {
    id: "c_root",
    issueId: "iss_1",
    authorId: "u_alice",
    author: { id: "u_alice", name: "Alice Chen", email: "alice@acme.test" },
    visibility: "internal",
    body: "Root comment text",
    mentionedUserIds: [],
    createdAt: "2026-07-01T11:00:00.000Z",
    updatedAt: "2026-07-01T11:00:00.000Z",
  },
  {
    id: "c_reply",
    issueId: "iss_1",
    parentCommentId: "c_root",
    authorId: "u_alice",
    author: { id: "u_alice", name: "Alice Chen", email: "alice@acme.test" },
    visibility: "internal",
    body: "Reply text",
    mentionedUserIds: [],
    createdAt: "2026-07-01T11:05:00.000Z",
    updatedAt: "2026-07-01T11:05:00.000Z",
  },
];

function PanelHarness({ initialComments = [] }: { initialComments?: IssueComment[] }) {
  const [comments, setComments] = useState<IssueComment[]>(initialComments);
  return (
    <ConfirmProvider>
      <IssueDiscussionPanel
        issue={ISSUE}
        comments={comments}
        events={[]}
        members={MEMBERS}
        currentUserId="u1"
        teamAdmin
        collaborationOn
        onCommentsChange={setComments}
      />
    </ConfirmProvider>
  );
}

function renderPanel(initialComments: IssueComment[] = []) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(<PanelHarness initialComments={initialComments} />);
  });
  return host;
}

const TWO_REPLY_COMMENTS: IssueComment[] = [
  ...A11Y_COMMENTS,
  {
    id: "c_reply_2",
    issueId: "iss_1",
    parentCommentId: "c_root",
    authorId: "u_alice",
    author: { id: "u_alice", name: "Alice Chen", email: "alice@acme.test" },
    visibility: "internal",
    body: "Second reply",
    mentionedUserIds: [],
    createdAt: "2026-07-01T11:10:00.000Z",
    updatedAt: "2026-07-01T11:10:00.000Z",
  },
];

function mount(over: Partial<React.ComponentProps<typeof IssueDiscussionPanel>> = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(
      <ConfirmProvider>
        <IssueDiscussionPanel
          issue={ISSUE}
          comments={A11Y_COMMENTS}
          events={[]}
          members={A11Y_MEMBERS}
          currentUserId="u_alice"
          teamAdmin
          collaborationOn
          onCommentsChange={vi.fn()}
          {...over}
        />
      </ConfirmProvider>,
    );
  });
  return host;
}

function setFieldValue(field: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("IssueDiscussionPanel confirmations", () => {
  it("confirms before deleting a root thread and includes the reply count", async () => {
    const deleteSpy = vi.spyOn(api, "deleteIssueComment").mockResolvedValue({ ok: true });
    const onCommentsChange = vi.fn();
    const host = mount({ comments: TWO_REPLY_COMMENTS, onCommentsChange });

    const deleteThreadBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Delete thread"]')!;
    act(() => deleteThreadBtn.click());

    const dialog = host.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Delete this thread?");
    expect(dialog?.textContent).toContain("2 replies");
    expect(deleteSpy).not.toHaveBeenCalled();

    // Cancelling keeps the thread
    const cancelBtn = Array.from(dialog!.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "Cancel",
    )!;
    act(() => cancelBtn.click());
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(deleteSpy).not.toHaveBeenCalled();

    // Confirming deletes the root comment and its replies
    act(() => deleteThreadBtn.click());
    const confirmBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(
      (b) => b.textContent === "Delete thread",
    )!;
    await act(async () => {
      confirmBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(deleteSpy).toHaveBeenCalledWith("iss_1", "c_root");
    expect(onCommentsChange).toHaveBeenCalledWith([]);
  });

  it("clears an earlier error once a delete works", async () => {
    vi.spyOn(api, "deleteIssueComment").mockResolvedValue({ ok: true });
    vi.spyOn(api, "resolveIssueComment").mockRejectedValue(new Error("Couldn't resolve"));
    const host = mount({ comments: TWO_REPLY_COMMENTS });
    const resolve = host.querySelector<HTMLButtonElement>('button[aria-label="Resolve thread"]')!;
    await act(async () => resolve.click());
    expect(host.textContent).toContain("Couldn't resolve");
    act(() => host.querySelector<HTMLButtonElement>('button[aria-label="Delete thread"]')!.click());
    const confirmBtn = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent === "Delete thread",
    )!;
    await act(async () => confirmBtn.click());
    expect(host.textContent).not.toContain("Couldn't resolve");
  });

  it("confirms before deleting a reply", async () => {
    const deleteSpy = vi.spyOn(api, "deleteIssueComment").mockResolvedValue({ ok: true });
    const onCommentsChange = vi.fn();
    const host = mount({ comments: TWO_REPLY_COMMENTS, onCommentsChange });

    const deleteReplyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Delete reply"]')!;
    act(() => deleteReplyBtn.click());

    const dialog = host.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain("Delete this reply?");
    expect(deleteSpy).not.toHaveBeenCalled();

    const confirmBtn = Array.from(dialog!.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "Delete reply",
    )!;
    await act(async () => {
      confirmBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(deleteSpy).toHaveBeenCalledWith("iss_1", "c_reply");
    expect(onCommentsChange).toHaveBeenCalledWith([TWO_REPLY_COMMENTS[0], TWO_REPLY_COMMENTS[2]]);
  });
});

function pressKey(target: HTMLElement, key: string, opts: KeyboardEventInit = {}) {
  let event!: KeyboardEvent;
  act(() => {
    event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...opts });
    target.dispatchEvent(event);
  });
  return event;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function activateTab(el: HTMLButtonElement | undefined) {
  act(() => {
    el?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  });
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
    activateTab(tabs()[0]);
    expect(tabs()[0]?.getAttribute("aria-selected")).toBe("true");
    expect(host.textContent).toContain("Loading discussion...");
    expect(host.textContent).not.toContain("No discussion yet");

    // Switching manually to Activity keeps Activity selected even after comments resolve with threads.
    activateTab(tabs()[1]);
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
      retryButtons[0]?.focus();
      retryButtons[0]?.click();
    });
    expect(onRetryEvents).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(tabs()[1]);

    // Switch to Discussion tab: shows inline retry banner, never "No discussion yet".
    activateTab(tabs()[0]);
    expect(host.textContent).not.toContain("No discussion yet");
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Comments 500");

    const discussionRetry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Retry");
    act(() => {
      discussionRetry?.click();
    });
    expect(onRetryComments).toHaveBeenCalledTimes(1);
  });

  it("keeps the Activity count when a refresh fails with the older list still shown", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <IssueDiscussionPanel
          issue={makeIssue()}
          comments={[]}
          events={[SAMPLE_EVENT]}
          eventsError="Activity 502"
          members={[]}
          teamAdmin
          collaborationOn
          onCommentsChange={vi.fn()}
        />,
      );
    });
    expect(host.querySelectorAll('[role="tab"]')[1]?.textContent?.trim()).toBe("Activity 2");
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
    if (textarea) setFieldValue(textarea, "Hey @s");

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
      retry?.focus();
      retry?.click();
    });
    expect(onRetryMembers).toHaveBeenCalledTimes(1);
    // On the page itself, the next letter typed would be a triage shortcut.
    expect(document.activeElement).toBe(textarea);

    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => {
      textarea?.dispatchEvent(escape);
    });
    expect(escape.defaultPrevented).toBe(true);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("IssueDiscussionPanel accessibility", () => {
  it("renders comment and reply Edit/Delete buttons with 24x24px minimum targets and gap-1 spacing", () => {
    const host = mount();

    const resolveBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Resolve thread"]');
    const editCommentBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Edit comment"]');
    const deleteThreadBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Delete thread"]');
    const editReplyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Edit reply"]');
    const deleteReplyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Delete reply"]');

    expect(resolveBtn).not.toBeNull();
    expect(resolveBtn?.className).toContain("min-h-6");

    for (const btn of [editCommentBtn, deleteThreadBtn, editReplyBtn, deleteReplyBtn]) {
      expect(btn).not.toBeNull();
      expect(btn?.getAttribute("data-slot")).toBe("button");
      expect(btn?.className).toContain("min-h-[24px]");
      expect(btn?.className).toContain("min-w-[24px]");
      expect(btn?.className).toContain("size-6");
      expect(btn?.className).toContain("focus-ring");
    }

    expect(editCommentBtn?.parentElement?.className).toContain("gap-1");
    expect(editReplyBtn?.parentElement?.className).toContain("gap-1");
    expect(editReplyBtn?.parentElement?.className).not.toContain("gap-0.5");
  });

  it("preserves edit and delete actions on comments and replies", async () => {
    const deleteSpy = vi.spyOn(api, "deleteIssueComment").mockResolvedValue({ ok: true });
    const onCommentsChange = vi.fn();
    const host = mount({ onCommentsChange });

    const editReplyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Edit reply"]');
    act(() => editReplyBtn?.click());
    const editArea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit reply"]');
    expect(editArea?.value).toBe("Reply text");

    const deleteReplyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Delete reply"]');
    await act(async () => {
      deleteReplyBtn?.click();
      await Promise.resolve();
    });

    const confirmBtn = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent === "Delete reply",
    )!;
    await act(async () => confirmBtn.click());
    expect(deleteSpy).toHaveBeenCalledWith("iss_1", "c_reply");
    expect(onCommentsChange).toHaveBeenCalledWith([A11Y_COMMENTS[0]]);
  });

  it("renders Discussion/Activity tabs with ARIA linkage, roving tabIndex, Arrow-key nav, and open count outside tablist", async () => {
    const host = mount();

    const tablist = host.querySelector<HTMLElement>('[role="tablist"]');
    expect(tablist).not.toBeNull();
    expect(tablist?.getAttribute("aria-label")).toBe("Discussion and activity");
    // Open-thread count must be outside role="tablist"
    expect(tablist?.textContent).not.toContain("1 open");
    expect(host.textContent).toContain("1 open");

    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs).toHaveLength(2);
    const [discussionTab, activityTab] = tabs;
    expect(discussionTab?.getAttribute("aria-selected")).toBe("true");

    const activePanel = host.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]');
    expect(activePanel).not.toBeNull();
    expect(discussionTab?.getAttribute("aria-controls")).toBe(activePanel?.id);
    expect(activePanel?.getAttribute("aria-labelledby")).toBe(discussionTab?.id);

    await act(async () => {
      discussionTab?.focus();
      await Promise.resolve();
    });
    expect(discussionTab?.tabIndex).toBe(0);
    expect(activityTab?.tabIndex).toBe(-1);

    await act(async () => {
      discussionTab?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
      );
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(document.activeElement).toBe(activityTab);
    expect(activityTab?.getAttribute("aria-selected")).toBe("true");
    const activityPanel = host.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]');
    expect(activityTab?.getAttribute("aria-controls")).toBe(activityPanel?.id);
    expect(activityPanel?.textContent).toContain("Reported");
  });

  it("operates the @mention listbox with ArrowDown, ArrowUp, Enter, Tab, and Escape", () => {
    const host = mount();
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="New comment"]')!;

    // ARIA in HTML allows a textarea no role, so not aria-expanded either
    expect(textarea.hasAttribute("role")).toBe(false);
    expect(textarea.hasAttribute("aria-expanded")).toBe(false);
    expect(textarea.getAttribute("aria-autocomplete")).toBe("list");
    expect(textarea.getAttribute("aria-controls")).toBeNull();
    expect(textarea.getAttribute("aria-activedescendant")).toBeNull();

    // Typing @ opens listbox with direct role="option" children and no nested buttons
    setFieldValue(textarea, "Hey @");
    const listbox = host.querySelector<HTMLElement>('[role="listbox"]');
    expect(listbox).not.toBeNull();
    expect(textarea.getAttribute("aria-controls")).toBe(listbox?.id);
    expect(listbox?.querySelectorAll("button")).toHaveLength(0);

    const options = [...(listbox?.querySelectorAll<HTMLLIElement>('[role="option"]') ?? [])];
    expect(options).toHaveLength(2);
    expect(options[0]?.getAttribute("aria-selected")).toBe("true");
    expect(options[1]?.getAttribute("aria-selected")).toBe("false");
    expect(textarea.getAttribute("aria-activedescendant")).toBe(options[0]?.id);

    // ArrowDown moves active descendant to Bob
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    });
    expect(options[0]?.getAttribute("aria-selected")).toBe("false");
    expect(options[1]?.getAttribute("aria-selected")).toBe("true");
    expect(textarea.getAttribute("aria-activedescendant")).toBe(options[1]?.id);

    // Enter inserts Bob's mention and closes listbox
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(textarea.value).toBe("Hey @bob ");
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(textarea.getAttribute("aria-controls")).toBeNull();

    // Typing @ again and pressing Escape dismisses without clearing draft
    setFieldValue(textarea, "Hey @bob and @");
    expect(host.querySelector('[role="listbox"]')).not.toBeNull();
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(textarea.value).toBe("Hey @bob and @");

    // Editing again re-opens; ArrowUp wraps to the last option, Tab inserts it
    setFieldValue(textarea, "Hey @bob and @i");
    expect(host.querySelectorAll('[role="option"]')).toHaveLength(2);
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
    });
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }));
    });
    expect(textarea.value).toBe("Hey @bob and @bob ");
  });

  it("leaves the @mention picker's keys to the text away from the end, with a modifier, or while composing", () => {
    const host = mount();
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="New comment"]')!;
    const press = (init: KeyboardEventInit) => {
      const e = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
      act(() => {
        textarea.dispatchEvent(e);
      });
      return e.defaultPrevented;
    };
    const draft = "first line\ncc @al";
    setFieldValue(textarea, draft);
    expect(host.querySelector('[role="listbox"]')).not.toBeNull();

    textarea.setSelectionRange(5, 5);
    for (const key of ["Enter", "Tab", "ArrowUp", "ArrowDown"]) expect(press({ key })).toBe(false);
    textarea.setSelectionRange(0, draft.length);
    expect(press({ key: "Enter" })).toBe(false);

    textarea.setSelectionRange(draft.length, draft.length);
    expect(press({ key: "Tab", shiftKey: true })).toBe(false);
    expect(press({ key: "Enter", shiftKey: true })).toBe(false);
    expect(press({ key: "ArrowUp", altKey: true })).toBe(false);
    expect(press({ key: "Enter", isComposing: true })).toBe(false);
    expect(press({ key: "Enter", keyCode: 229 })).toBe(false);
    expect(textarea.value).toBe(draft);

    expect(press({ key: "Enter" })).toBe(true);
    expect(textarea.value).toBe("first line\ncc @alice ");
  });

  it("exposes accessible labels on inline edit textareas for root comments and replies", () => {
    const host = mount();

    const editCommentBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Edit comment"]')!;
    act(() => editCommentBtn.click());
    const commentTextarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]');
    expect(commentTextarea).not.toBeNull();
    expect(commentTextarea?.value).toBe("Root comment text");

    const editReplyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Edit reply"]')!;
    act(() => editReplyBtn.click());
    const replyTextarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit reply"]');
    expect(replyTextarea).not.toBeNull();
    expect(replyTextarea?.value).toBe("Reply text");
  });
});

describe("IssueDiscussionPanel mention keyboard navigation", () => {
  it("navigates with ArrowDown/ArrowUp, selects with Enter/Tab, dismisses with Escape, and restores focus", () => {
    const host = renderPanel([ROOT_COMMENT]);
    const composer = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="New comment"]')!;

    act(() => composer.focus());
    setFieldValue(composer, "Looping in @");

    const listbox = () => host.querySelector<HTMLUListElement>('ul[role="listbox"]');
    const options = () => [...(listbox()?.querySelectorAll<HTMLLIElement>('[role="option"]') ?? [])];

    expect(listbox()).not.toBeNull();
    expect(options()).toHaveLength(3);
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");
    expect(options()[0]?.className).toContain("bg-interactive-hover");
    expect(composer.getAttribute("aria-activedescendant")).toBe(options()[0]?.id);

    // ArrowDown advances and wraps; ArrowUp wraps backwards.
    pressKey(composer, "ArrowDown");
    expect(options()[1]?.getAttribute("aria-selected")).toBe("true");
    expect(options()[1]?.className).toContain("bg-interactive-hover");
    expect(composer.getAttribute("aria-activedescendant")).toBe(options()[1]?.id);

    pressKey(composer, "ArrowUp");
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");

    pressKey(composer, "ArrowUp");
    expect(options()[2]?.getAttribute("aria-selected")).toBe("true");
    expect(composer.getAttribute("aria-activedescendant")).toBe(options()[2]?.id);

    // Enter inserts the active option and keeps focus on the textarea.
    pressKey(composer, "Enter");
    expect(composer.value).toBe("Looping in @cara ");
    expect(listbox()).toBeNull();
    expect(composer.getAttribute("aria-activedescendant")).toBeNull();
    expect(document.activeElement).toBe(composer);

    // Escape dismisses the listbox; changing the @query reopens it at index 0.
    setFieldValue(composer, "Looping in @cara @");
    expect(listbox()).not.toBeNull();
    pressKey(composer, "ArrowDown");
    expect(options()[1]?.getAttribute("aria-selected")).toBe("true");

    pressKey(composer, "Escape");
    expect(listbox()).toBeNull();

    setFieldValue(composer, "Looping in @cara @b");
    expect(listbox()).not.toBeNull();
    expect(options()).toHaveLength(1);
    expect(options()[0]?.getAttribute("aria-selected")).toBe("true");

    // Tab inserts the active suggestion and keeps focus on the textarea.
    pressKey(composer, "Tab");
    expect(composer.value).toBe("Looping in @cara @bob ");
    expect(listbox()).toBeNull();
    expect(document.activeElement).toBe(composer);
  });

  it("restores focus to the composer textarea after clicking a mention option", () => {
    const host = renderPanel([ROOT_COMMENT]);
    const composer = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="New comment"]')!;

    setFieldValue(composer, "Check with @al");
    const option = host.querySelector<HTMLLIElement>('ul[role="listbox"] [role="option"]')!;
    act(() => {
      option.focus();
      option.click();
    });

    expect(composer.value).toBe("Check with @alice ");
    expect(document.activeElement).toBe(composer);
  });
});

describe("IssueDiscussionPanel thread reply mentions", () => {
  it("supports keyboard @mention selection in thread replies and sends mentionedUserIds on submit", async () => {
    const createComment = vi.spyOn(api, "createIssueComment").mockResolvedValue({
      id: "c_reply_1",
      issueId: ISSUE.id,
      parentCommentId: ROOT_COMMENT.id,
      authorId: "u1",
      author: { id: "u1", name: "Alice Nguyen", email: "alice@acme.io" },
      visibility: "internal",
      body: "Can @bob take a look?",
      mentionedUserIds: ["u2"],
      createdAt: "2026-07-01T03:00:00.000Z",
      updatedAt: "2026-07-01T03:00:00.000Z",
    });

    const host = renderPanel([ROOT_COMMENT]);
    const replyInput = host.querySelector<HTMLInputElement>('input[aria-label="Reply to thread"]')!;
    const replyForm = replyInput.form!;

    act(() => replyInput.focus());
    setFieldValue(replyInput, "Can @");

    const options = [...replyForm.querySelectorAll<HTMLLIElement>('[role="option"]')];
    expect(options).toHaveLength(3);
    expect(replyInput.getAttribute("aria-activedescendant")).toBe(options[0]?.id);

    pressKey(replyInput, "ArrowDown");
    const enterEvent = pressKey(replyInput, "Enter");

    // Enter while listbox is open inserts the mention and does not submit the form.
    expect(enterEvent.defaultPrevented).toBe(true);
    expect(createComment).not.toHaveBeenCalled();
    expect(replyInput.value).toBe("Can @bob ");
    expect(replyForm.querySelector('ul[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(replyInput);

    // Finish typing and submit with Enter when listbox is closed.
    setFieldValue(replyInput, "Can @bob take a look?");
    const submitEnter = pressKey(replyInput, "Enter");
    expect(submitEnter.defaultPrevented).toBe(false);
    await act(async () => {
      replyForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(createComment).toHaveBeenCalledWith(ISSUE.id, {
      body: "Can @bob take a look?",
      parentCommentId: ROOT_COMMENT.id,
      mentionedUserIds: ["u2"],
    });
    expect(replyInput.value).toBe("");
  });

  it("omits mentionedUserIds when a picked reply mention is deleted before sending", async () => {
    const createComment = vi.spyOn(api, "createIssueComment").mockResolvedValue({
      id: "c_reply_2",
      issueId: ISSUE.id,
      parentCommentId: ROOT_COMMENT.id,
      authorId: "u1",
      author: { id: "u1", name: "Alice Nguyen", email: "alice@acme.io" },
      visibility: "internal",
      body: "Never mind, fixed it",
      mentionedUserIds: [],
      createdAt: "2026-07-01T03:00:00.000Z",
      updatedAt: "2026-07-01T03:00:00.000Z",
    });

    const host = renderPanel([ROOT_COMMENT]);
    const replyInput = host.querySelector<HTMLInputElement>('input[aria-label="Reply to thread"]')!;
    const replyForm = replyInput.form!;

    setFieldValue(replyInput, "@bob");
    pressKey(replyInput, "Enter");
    expect(replyInput.value).toBe("@bob ");

    setFieldValue(replyInput, "Never mind, fixed it");
    await act(async () => {
      replyForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();

    expect(createComment).toHaveBeenCalledWith(ISSUE.id, {
      body: "Never mind, fixed it",
      parentCommentId: ROOT_COMMENT.id,
      mentionedUserIds: undefined,
    });
  });
});

describe("IssueDiscussionPanel mention matching", () => {
  const member = (userId: string, name: string, email: string): TeamMember => ({
    ...MEMBERS[0]!,
    userId,
    name,
    email,
  });
  const people = [
    member("u_lee", "Ann Lee", "annlee@acme.test"),
    member("u_joann", "Jo", "joann@acme.test"),
    member("u_ann", "Ann", "ann@acme.test"),
  ];
  const offered = (host: HTMLElement) =>
    [...host.querySelectorAll('[role="option"]')].map((o) => o.lastElementChild?.textContent);

  it("puts a handle typed in full first, and leaves out the email's domain", () => {
    const host = mount({ members: people });
    const reply = host.querySelector<HTMLInputElement>('input[aria-label="Reply to thread"]')!;
    setFieldValue(reply, "@ann");
    expect(offered(host)).toEqual(["ann@acme.test", "annlee@acme.test", "joann@acme.test"]);
    setFieldValue(reply, "@acme");
    expect(offered(host)).toEqual([]);
    setFieldValue(reply, "@ann");
    pressKey(reply, "Enter");
    expect(reply.value).toBe("@ann ");
  });

  it("doesn't send a half-typed mention from a reply while the list shows", () => {
    const host = mount({ members: people });
    const reply = host.querySelector<HTMLInputElement>('input[aria-label="Reply to thread"]')!;
    setFieldValue(reply, "cc @an");
    expect(pressKey(reply, "Enter", { shiftKey: true }).defaultPrevented).toBe(true);
    reply.setSelectionRange(2, 2);
    expect(pressKey(reply, "Enter").defaultPrevented).toBe(true);
    // Enter that ends an IME composition is the IME's
    expect(pressKey(reply, "Enter", { keyCode: 229 }).defaultPrevented).toBe(false);
    reply.setSelectionRange(6, 6);
    pressKey(reply, "Escape");
    expect(pressKey(reply, "Enter").defaultPrevented).toBe(false);
  });
});

describe("IssueDiscussionPanel inline edit shortcuts", () => {
  it("asks before Escape discards a changed edit, and ignores an IME's Escape", async () => {
    const host = renderPanel([ROOT_COMMENT]);
    const editBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Edit comment"]')!;
    const editArea = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]');
    const dialogButton = (label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === label);
    act(() => editBtn.click());
    setFieldValue(editArea()!, "A much longer note");

    pressKey(editArea()!, "Escape", { keyCode: 229 });
    await flush();
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    pressKey(editArea()!, "Escape");
    await flush();
    await act(async () => dialogButton("Keep editing")?.click());
    await flush();
    expect(editArea()?.value).toBe("A much longer note");

    pressKey(editArea()!, "Escape");
    await flush();
    await act(async () => {
      dialogButton("Discard")?.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(editArea()).toBeNull();
    expect(host.textContent).toContain("Initial note");
    expect(document.activeElement).toBe(editBtn);
  });

  it("auto-focuses root edit textarea, saves on Cmd/Ctrl+Enter, guards empty/busy saves, and cancels on Escape", async () => {
    let finishSave!: () => void;
    const pending = new Promise<void>((resolve) => {
      finishSave = resolve;
    });
    const updateComment = vi.spyOn(api, "updateIssueComment").mockImplementation(async (_issueId, id, { body }) => {
      await pending;
      return { ...ROOT_COMMENT, id, body };
    });

    const host = renderPanel([ROOT_COMMENT]);
    const editBtn = () => host.querySelector<HTMLButtonElement>('button[aria-label="Edit comment"]')!;

    act(() => editBtn().click());
    const editArea = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]');
    expect(editArea()).not.toBeNull();
    expect(document.activeElement).toBe(editArea());

    expect(editArea()?.selectionStart).toBe("Initial note".length);

    // Escape closes an edit with nothing to lose, back to its Edit button.
    pressKey(editArea()!, "Escape");
    await flush();
    expect(editArea()).toBeNull();
    expect(document.activeElement).toBe(editBtn());
    expect(updateComment).not.toHaveBeenCalled();

    // Reopen edit: empty/whitespace Cmd+Enter does not save.
    act(() => editBtn().click());
    expect(editArea()?.value).toBe("Initial note");
    setFieldValue(editArea()!, "   ");
    pressKey(editArea()!, "Enter", { metaKey: true });
    expect(updateComment).not.toHaveBeenCalled();

    // Non-empty Ctrl+Enter triggers save once and ignores a second shortcut while busy.
    setFieldValue(editArea()!, "Updated root note");
    pressKey(editArea()!, "Enter", { ctrlKey: true });
    pressKey(editArea()!, "Enter", { ctrlKey: true });
    expect(updateComment).toHaveBeenCalledTimes(1);
    expect(updateComment).toHaveBeenCalledWith(ISSUE.id, ROOT_COMMENT.id, { body: "Updated root note" });

    // Nothing typed or pressed while it saves is taken, since the save would drop it.
    expect(editArea()?.readOnly).toBe(true);
    pressKey(editArea()!, "Escape");
    await flush();
    expect(editArea()).not.toBeNull();

    finishSave();
    await flush();
    expect(editArea()).toBeNull();
    expect(document.activeElement).toBe(editBtn());
    expect(host.textContent).toContain("Updated root note");
  });

  it("auto-focuses reply edit textarea and supports Cmd/Ctrl+Enter and Escape", async () => {
    const updateComment = vi.spyOn(api, "updateIssueComment").mockResolvedValue({
      ...REPLY_COMMENT,
      body: "Updated reply body",
    });

    const host = renderPanel([ROOT_COMMENT, REPLY_COMMENT]);
    const editReplyBtn = () => host.querySelector<HTMLButtonElement>('button[aria-label="Edit reply"]')!;

    act(() => editReplyBtn().click());
    const editReplyArea = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit reply"]');
    expect(editReplyArea()).not.toBeNull();
    expect(document.activeElement).toBe(editReplyArea());

    pressKey(editReplyArea()!, "Escape");
    await flush();
    expect(editReplyArea()).toBeNull();

    act(() => editReplyBtn().click());
    setFieldValue(editReplyArea()!, "Updated reply body");
    await act(async () => {
      editReplyArea()!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true, cancelable: true }),
      );
    });
    await flush();

    expect(updateComment).toHaveBeenCalledWith(ISSUE.id, REPLY_COMMENT.id, { body: "Updated reply body" });
    expect(editReplyArea()).toBeNull();
    expect(host.textContent).toContain("Updated reply body");
  });
});

describe("IssueDiscussionPanel outbound comment sync failures", () => {
  it("shows inline failure notices with Reconnect link and Retry button on root comments and replies", async () => {
    const failedRoot: IssueComment = {
      ...ROOT_COMMENT,
      id: "c_pub_root",
      visibility: "public",
      body: "Deployed fix to staging",
      outboundSyncs: [
        {
          destinationId: "dest-lin",
          provider: "linear",
          status: "failed",
          error: "Reconnect Linear to grant comment access",
          errorCode: "needs_reauth",
          attempts: 1,
          updatedAt: "2026-07-01T11:00:00.000Z",
        },
      ],
    };
    const failedReply: IssueComment = {
      ...REPLY_COMMENT,
      id: "c_pub_reply",
      parentCommentId: failedRoot.id,
      visibility: "public",
      body: "Also verified on Safari",
      outboundSyncs: [
        {
          destinationId: "dest-gh",
          provider: "github",
          status: "failed",
          error: "GitHub returned 502",
          attempts: 1,
          updatedAt: "2026-07-01T11:05:00.000Z",
        },
      ],
    };

    const retryMock = vi.spyOn(api, "retryIssueCommentSync").mockResolvedValue({
      ...failedReply,
      outboundSyncs: [
        {
          destinationId: "dest-gh",
          provider: "github",
          status: "synced",
          attempts: 2,
          updatedAt: "2026-07-01T11:06:00.000Z",
        },
      ],
    });
    const onSyncRetried = vi.fn();

    function Harness() {
      const [comments, setComments] = useState<IssueComment[]>([failedRoot, failedReply]);
      return (
        <ConfirmProvider>
          <IssueDiscussionPanel
            issue={ISSUE}
            comments={comments}
            events={[]}
            members={MEMBERS}
            currentUserId="u1"
            teamAdmin
            collaborationOn
            onCommentsChange={setComments}
            onSyncRetried={onSyncRetried}
          />
        </ConfirmProvider>
      );
    }

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(<Harness />));

    // Root comment shows Linear failure + Reconnect Linear link
    expect(host.textContent).toContain("Failed to sync to Linear: Reconnect Linear to grant comment access");
    const reconnect = [...host.querySelectorAll("a")].find((a) => a.textContent?.trim() === "Reconnect Linear");
    expect(reconnect?.getAttribute("href")).toBe(`/projects/${ISSUE.projectId}/settings?tab=destinations`);

    // Reply shows GitHub failure without Reconnect link
    expect(host.textContent).toContain("Failed to sync to GitHub: GitHub returned 502");
    expect([...host.querySelectorAll("a")].some((a) => a.textContent?.includes("Reconnect GitHub"))).toBe(false);

    // Clicking Retry on the GitHub reply calls retryIssueCommentSync and clears the error
    const ghRetry = host.querySelector<HTMLButtonElement>('button[aria-label="Retry syncing comment to GitHub"]')!;
    expect(ghRetry).not.toBeNull();
    await act(async () => {
      ghRetry.click();
    });
    await flush();

    expect(retryMock).toHaveBeenCalledWith(ISSUE.id, failedReply.id, "dest-gh");
    expect(onSyncRetried).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain("Failed to sync to GitHub");
    expect(host.textContent).toContain("Failed to sync to Linear");
  });

  const FAILED: IssueComment = {
    ...SAMPLE_COMMENT,
    visibility: "public",
    outboundSyncs: [
      {
        destinationId: "dest-gh",
        provider: "github",
        status: "failed",
        error: "GitHub returned 502",
        attempts: 1,
        updatedAt: "2026-07-01T11:05:00.000Z",
      },
    ],
  };
  const syncedAgain: IssueComment = {
    ...FAILED,
    outboundSyncs: [
      {
        destinationId: "dest-gh",
        provider: "github",
        status: "synced",
        attempts: 2,
        updatedAt: "2026-07-01T11:06:00.000Z",
      },
    ],
  };

  function mountFailed(destinations: ProjectDestination[] = []) {
    const added: { comment?: (comment: IssueComment) => void } = {};
    function Harness() {
      const [comments, setComments] = useState<IssueComment[]>([FAILED]);
      useEffect(() => {
        added.comment = (comment) => setComments((prev) => [...prev, comment]);
      }, []);
      return (
        <ConfirmProvider>
          <IssueDiscussionPanel
            issue={ISSUE}
            comments={comments}
            events={[]}
            members={MEMBERS}
            currentUserId="u1"
            teamAdmin
            collaborationOn
            destinations={destinations}
            onCommentsChange={setComments}
          />
        </ConfirmProvider>
      );
    }
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(<Harness />));
    const retry = () => host.querySelector<HTMLButtonElement>('button[aria-label="Retry syncing comment to GitHub"]');
    return { host, retry, addComment: (comment: IssueComment) => act(() => added.comment!(comment)) };
  }

  it("keeps a comment that arrived while a retry was out, and moves focus off the button that goes", async () => {
    let answer: (comment: IssueComment) => void = () => {};
    vi.spyOn(api, "retryIssueCommentSync").mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const { host, retry, addComment } = mountFailed();
    act(() => {
      retry()!.focus();
      retry()!.click();
    });
    addComment({ ...SAMPLE_COMMENT, id: "c-later", body: "Posted while it retried" });
    retry()!.blur(); // a browser drops focus from a disabled button; jsdom doesn't
    await act(async () => answer(syncedAgain));
    await flush();

    expect(retry()).toBeNull();
    expect(host.textContent).toContain("Posted while it retried");
    expect(document.activeElement?.getAttribute("role")).toBe("tab");
  });

  it("offers no retry once comment sync is off for the destination", () => {
    const destination = (syncComments: boolean): ProjectDestination => ({
      id: "dest-gh",
      projectId: "p1",
      connectionId: "c-gh",
      provider: "github",
      connectionStatus: "active",
      config: { owner: "acme", repo: "web", labels: [], syncComments },
      enabled: true,
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    expect(mountFailed([destination(true)]).retry()).not.toBeNull();
    expect(mountFailed([destination(false)]).retry()).toBeNull();
  });
});

function LivePanelHarness({ initialComments = [] }: { initialComments?: IssueComment[] }) {
  const [comments, setComments] = useState<IssueComment[]>(initialComments);
  return (
    <LiveAnnouncerProvider>
      <ConfirmProvider>
        <IssueDiscussionPanel
          issue={ISSUE}
          comments={comments}
          events={[]}
          members={MEMBERS}
          currentUserId="u1"
          teamAdmin
          collaborationOn
          onCommentsChange={setComments}
        />
      </ConfirmProvider>
    </LiveAnnouncerProvider>
  );
}

describe("IssueDiscussionPanel live-region announcements", () => {
  it("announces comment post, public reply, thread reply, resolve/reopen, edit, and delete politely without stealing focus", async () => {
    vi.spyOn(api, "getPublicReplyAudience").mockResolvedValue({
      reporterEmail: "user@example.com",
      onShareLink: false,
    });
    const createComment = vi
      .spyOn(api, "createIssueComment")
      .mockResolvedValueOnce({
        ...ROOT_COMMENT,
        id: "c_new_internal",
        body: "Investigating now",
        visibility: "internal",
      })
      .mockResolvedValueOnce({
        ...ROOT_COMMENT,
        id: "c_new_public",
        body: "We are looking into this",
        visibility: "public",
      })
      .mockResolvedValueOnce({
        ...REPLY_COMMENT,
        id: "c_new_reply",
        parentCommentId: "c_new_internal",
        body: "Found the root cause",
        visibility: "internal",
      });
    vi.spyOn(api, "resolveIssueComment")
      .mockResolvedValueOnce({
        ...ROOT_COMMENT,
        id: "c_new_internal",
        body: "Investigating now",
        resolvedAt: "2026-07-01T04:00:00.000Z",
      })
      .mockResolvedValueOnce({
        ...ROOT_COMMENT,
        id: "c_new_internal",
        body: "Investigating now",
        resolvedAt: undefined,
      });
    vi.spyOn(api, "updateIssueComment")
      .mockResolvedValueOnce({
        ...ROOT_COMMENT,
        id: "c_new_internal",
        body: "Updated root",
      })
      .mockResolvedValueOnce({
        ...REPLY_COMMENT,
        id: "c_new_reply",
        parentCommentId: "c_new_internal",
        body: "Updated reply",
      });
    vi.spyOn(api, "deleteIssueComment").mockResolvedValue({ ok: true });

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(<LivePanelHarness />);
    });

    const polite = () => host.querySelector('[data-live-announcer="polite"]')?.textContent?.trim() ?? "";

    // Post internal root comment
    const composer = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="New comment"]');
    expect(composer).not.toBeNull();
    if (!composer || !composer.form) throw new Error("Composer missing");
    act(() => composer.focus());
    setFieldValue(composer, "Investigating now");
    await act(async () => {
      composer.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(polite()).toBe("Comment posted");
    expect(document.activeElement).toBe(composer);

    // Switch to Discussion tab so threads are visible
    const discussionTab = host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[0];
    activateTab(discussionTab);

    // Post public root reply
    const publicRadio = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find(
      (r) => r.textContent?.trim() === "Public reply",
    );
    expect(publicRadio).toBeDefined();
    act(() => publicRadio?.click());
    await flush();
    const publicComposer = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Public reply"]');
    expect(publicComposer).not.toBeNull();
    if (!publicComposer || !publicComposer.form) throw new Error("Public composer missing");
    setFieldValue(publicComposer, "We are looking into this");
    await act(async () => {
      publicComposer.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(polite()).toBe("Public reply posted");

    // Post internal reply
    const replyInput = host.querySelector<HTMLInputElement>('input[aria-label="Reply to thread"]');
    expect(replyInput).not.toBeNull();
    if (!replyInput || !replyInput.form) throw new Error("Reply input missing");
    act(() => replyInput.focus());
    setFieldValue(replyInput, "Found the root cause");
    await act(async () => {
      replyInput.form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await flush();
    expect(polite()).toBe("Reply posted");
    expect(document.activeElement).toBe(replyInput);
    expect(createComment).toHaveBeenCalledTimes(3);

    // Resolve and reopen thread
    const resolveBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Resolve thread"]');
    expect(resolveBtn).not.toBeNull();
    await act(async () => {
      resolveBtn?.click();
    });
    await flush();
    expect(polite()).toBe("Thread resolved");

    const reopenBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Reopen thread"]');
    expect(reopenBtn).not.toBeNull();
    await act(async () => {
      reopenBtn?.click();
    });
    await flush();
    expect(polite()).toBe("Thread reopened");

    // Edit root comment
    const editCommentBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Edit comment"]');
    act(() => editCommentBtn?.click());
    const editCommentArea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit comment"]');
    expect(editCommentArea).not.toBeNull();
    if (editCommentArea) setFieldValue(editCommentArea, "Updated root");
    const saveCommentBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Save",
    );
    await act(async () => {
      saveCommentBtn?.click();
    });
    await flush();
    expect(polite()).toBe("Comment updated");

    // Edit reply
    const editReplyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Edit reply"]');
    act(() => editReplyBtn?.click());
    const editReplyArea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Edit reply"]');
    expect(editReplyArea).not.toBeNull();
    if (editReplyArea) setFieldValue(editReplyArea, "Updated reply");
    const saveReplyBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Save",
    );
    await act(async () => {
      saveReplyBtn?.click();
    });
    await flush();
    expect(polite()).toBe("Reply updated");

    // Delete reply
    const deleteReplyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Delete reply"]');
    act(() => deleteReplyBtn?.click());
    const confirmDeleteReply = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent === "Delete reply",
    );
    await act(async () => {
      confirmDeleteReply?.click();
    });
    await flush();
    expect(polite()).toBe("Reply deleted");

    // Delete standalone comment (now has 0 replies)
    const deleteCommentBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Delete thread"]');
    act(() => deleteCommentBtn?.click());
    const confirmDeleteComment = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent === "Delete comment",
    );
    await act(async () => {
      confirmDeleteComment?.click();
    });
    await flush();
    expect(polite()).toBe("Comment deleted");
  });

  it("gives focus back to what was disabled while it saved, unless it has moved on", async () => {
    const pending: Array<(comment: IssueComment) => void> = [];
    const later = () => new Promise<IssueComment>((resolve) => pending.push(resolve));
    vi.spyOn(api, "createIssueComment").mockImplementation(later);
    vi.spyOn(api, "resolveIssueComment").mockImplementation(later);

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(<LivePanelHarness initialComments={[ROOT_COMMENT]} />));

    const composer = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="New comment"]');
    const reply = host.querySelector<HTMLInputElement>('input[aria-label="Reply to thread"]');
    const resolve = host.querySelector<HTMLButtonElement>('button[aria-label="Resolve thread"]');
    if (!composer?.form || !reply?.form || !resolve) throw new Error("Controls missing");

    // jsdom leaves focus on a disabled control, and won't blur() it either.
    const elsewhere = host.appendChild(document.createElement("button"));
    /** Starts a save, drops focus as a browser does, and lets the save through. */
    const save = async (control: HTMLElement, start: () => void, saved: IssueComment, movedTo?: HTMLElement) => {
      act(() => control.focus());
      await act(async () => start());
      expect(control.matches(":disabled")).toBe(true);
      act(() => {
        elsewhere.focus();
        elsewhere.blur();
      });
      expect(document.activeElement).toBe(document.body);
      act(() => movedTo?.focus());
      await act(async () => pending.shift()?.(saved));
      await flush();
    };
    const submit = (form: HTMLFormElement) => () =>
      void form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));

    setFieldValue(composer, "On it");
    await save(composer, submit(composer.form), { ...ROOT_COMMENT, id: "c_a", body: "On it" });
    expect(document.activeElement).toBe(composer);

    setFieldValue(reply, "Found it");
    await save(reply, submit(reply.form), { ...REPLY_COMMENT, id: "c_b", body: "Found it" });
    expect(document.activeElement).toBe(reply);

    await save(resolve, () => resolve.click(), { ...ROOT_COMMENT, resolvedAt: "2026-07-01T04:00:00.000Z" });
    expect(document.activeElement).toBe(resolve);

    const tab = host.querySelector<HTMLButtonElement>('[role="tab"]');
    if (!tab) throw new Error("Tab missing");
    setFieldValue(composer, "One more");
    await save(composer, submit(composer.form), { ...ROOT_COMMENT, id: "c_c", body: "One more" }, tab);
    expect(document.activeElement).toBe(tab);
  });

  it("announces Thread deleted when deleting a root comment with replies, and does not announce politely on failure", async () => {
    vi.spyOn(api, "resolveIssueComment").mockRejectedValueOnce(new Error("Resolve failed"));
    vi.spyOn(api, "deleteIssueComment").mockResolvedValueOnce({ ok: true });

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(<LivePanelHarness initialComments={[ROOT_COMMENT, REPLY_COMMENT]} />);
    });

    const polite = () => host.querySelector('[data-live-announcer="polite"]')?.textContent?.trim() ?? "";

    // Failed resolve shows role="alert" error banner without duplicate polite announcement
    const resolveBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Resolve thread"]');
    await act(async () => {
      resolveBtn?.click();
    });
    await flush();
    expect(host.querySelector('[role="alert"]:not([data-live-announcer])')?.textContent).toContain("Resolve failed");
    expect(polite()).toBe("");

    // Deleting root comment with a reply announces "Thread deleted"
    const deleteThreadBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Delete thread"]');
    act(() => deleteThreadBtn?.click());
    const confirmDeleteThread = [...host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (b) => b.textContent === "Delete thread",
    );
    await act(async () => {
      confirmDeleteThread?.click();
    });
    await flush();
    expect(polite()).toBe("Thread deleted");
  });

  it("renders inline loading notices with role='status' and aria-live='polite' without moving focus", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <LiveAnnouncerProvider>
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
          />
        </LiveAnnouncerProvider>,
      );
    });

    const inlineStatuses = () => [...host.querySelectorAll('[role="status"]:not([data-live-announcer])')];
    const activityStatuses = inlineStatuses();
    expect(activityStatuses.map((el) => el.textContent?.trim())).toEqual([
      "Loading activity...",
      "Loading discussion...",
    ]);
    for (const el of activityStatuses) {
      expect(el.getAttribute("aria-live")).toBe("polite");
    }

    // Trigger @mention loading notice while keeping focus on composer textarea
    const textarea = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="New comment"]');
    expect(textarea).not.toBeNull();
    if (textarea) {
      act(() => textarea.focus());
      setFieldValue(textarea, "Hey @s");
    }
    const mentionStatus = inlineStatuses().find((el) => el.textContent?.trim() === "Loading teammates...");
    expect(mentionStatus).toBeDefined();
    expect(mentionStatus?.getAttribute("aria-live")).toBe("polite");
    expect(document.activeElement).toBe(textarea);

    // Switch to Discussion tab and verify its Loading discussion... banner
    const discussionTab = host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[0];
    activateTab(discussionTab);
    const discussionStatus = inlineStatuses().find((el) => el.textContent?.trim() === "Loading discussion...");
    expect(discussionStatus).toBeDefined();
    expect(discussionStatus?.getAttribute("aria-live")).toBe("polite");
  });
});
