import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, IssueComment, IssueEvent, TeamMember } from "@tellfix/shared";

import { api } from "../lib/api";
import { ConfirmProvider } from "./ConfirmProvider";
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

const COMMENTS: IssueComment[] = [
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

const TWO_REPLY_COMMENTS: IssueComment[] = [
  ...COMMENTS,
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
          comments={COMMENTS}
          events={[]}
          members={MEMBERS}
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

function setTextareaValue(el: HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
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
      retryButtons[0]?.click();
    });
    expect(onRetryEvents).toHaveBeenCalledTimes(1);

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
    if (textarea) setTextareaValue(textarea, "Hey @s");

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
    expect(onCommentsChange).toHaveBeenCalledWith([COMMENTS[0]]);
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
    setTextareaValue(textarea, "Hey @");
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
    setTextareaValue(textarea, "Hey @bob and @");
    expect(host.querySelector('[role="listbox"]')).not.toBeNull();
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(textarea.value).toBe("Hey @bob and @");

    // Editing again re-opens; ArrowUp wraps to the last option, Tab inserts it
    setTextareaValue(textarea, "Hey @bob and @a");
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
    setTextareaValue(textarea, draft);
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
