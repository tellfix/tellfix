import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, IssueComment, TeamMember } from "@tellfix/shared";

import { api } from "../lib/api";
import { IssueDiscussionPanel } from "./IssueDiscussionPanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const ISSUE: Issue = {
  id: "iss_1",
  projectId: "p1",
  createdAt: "2026-07-01T00:00:00.000Z",
  status: "open",
  priority: "medium",
  kind: "bug",
  text: "Checkout button unresponsive",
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
  body: "Follow-up reply",
  mentionedUserIds: [],
  createdAt: "2026-07-01T02:00:00.000Z",
  updatedAt: "2026-07-01T02:00:00.000Z",
};

function PanelHarness({ initialComments = [] }: { initialComments?: IssueComment[] }) {
  const [comments, setComments] = useState<IssueComment[]>(initialComments);
  return (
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

function setFieldValue(field: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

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

describe("IssueDiscussionPanel mention keyboard navigation", () => {
  it("navigates with ArrowDown/ArrowUp, selects with Enter/Tab, dismisses with Escape, and restores focus", () => {
    const host = renderPanel([ROOT_COMMENT]);
    const composer = host.querySelector<HTMLTextAreaElement>('textarea[aria-label="New comment"]')!;

    act(() => composer.focus());
    setFieldValue(composer, "Looping in @");

    const listbox = () => host.querySelector<HTMLUListElement>('ul[role="listbox"]');
    const options = () => [...(listbox()?.querySelectorAll<HTMLButtonElement>('[role="option"]') ?? [])];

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
    const option = host.querySelector<HTMLButtonElement>('ul[role="listbox"] [role="option"]')!;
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

    const options = [...replyForm.querySelectorAll<HTMLButtonElement>('[role="option"]')];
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

describe("IssueDiscussionPanel inline edit shortcuts", () => {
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

    // Escape cancels editing and clears edit state.
    setFieldValue(editArea()!, "Unsaved draft");
    pressKey(editArea()!, "Escape");
    expect(editArea()).toBeNull();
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

    finishSave();
    await flush();
    expect(editArea()).toBeNull();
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
