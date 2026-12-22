import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, IssueComment } from "@tellfix/shared";

import { api } from "../lib/api";
import { ConfirmProvider } from "./ConfirmProvider";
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
  id: "iss-1",
  projectId: "p1",
  kind: "bug",
  status: "new",
  priority: "none",
  text: "Checkout fails",
  metadata: {
    url: "https://app.example.com/checkout",
    title: "Checkout",
    viewport: { width: 1280, height: 800 },
    devicePixelRatio: 1,
    userAgent: "Chrome",
    language: "en-US",
    timezone: "UTC",
    consoleErrors: [],
  },
  createdAt: "2026-07-01T00:00:00.000Z",
};

const COMMENTS: IssueComment[] = [
  {
    id: "c-root",
    issueId: "iss-1",
    authorId: "u1",
    body: "Root comment",
    mentionedUserIds: [],
    createdAt: "2026-07-01T01:00:00.000Z",
    updatedAt: "2026-07-01T01:00:00.000Z",
    author: { id: "u1", name: "Ada", email: "ada@example.com" },
  },
  {
    id: "c-reply-1",
    issueId: "iss-1",
    parentCommentId: "c-root",
    authorId: "u1",
    body: "First reply",
    mentionedUserIds: [],
    createdAt: "2026-07-01T01:05:00.000Z",
    updatedAt: "2026-07-01T01:05:00.000Z",
    author: { id: "u1", name: "Ada", email: "ada@example.com" },
  },
  {
    id: "c-reply-2",
    issueId: "iss-1",
    parentCommentId: "c-root",
    authorId: "u1",
    body: "Second reply",
    mentionedUserIds: [],
    createdAt: "2026-07-01T01:10:00.000Z",
    updatedAt: "2026-07-01T01:10:00.000Z",
    author: { id: "u1", name: "Ada", email: "ada@example.com" },
  },
];

function renderPanel(onCommentsChange = vi.fn()) {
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
          members={[]}
          currentUserId="u1"
          teamAdmin
          collaborationOn
          onCommentsChange={onCommentsChange}
        />
      </ConfirmProvider>,
    );
  });
  return { host, onCommentsChange };
}

describe("IssueDiscussionPanel confirmations", () => {
  it("confirms before deleting a root thread and includes the reply count", async () => {
    const deleteSpy = vi.spyOn(api, "deleteIssueComment").mockResolvedValue({ ok: true });
    const { host, onCommentsChange } = renderPanel();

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
    expect(deleteSpy).toHaveBeenCalledWith("iss-1", "c-root");
    expect(onCommentsChange).toHaveBeenCalledWith([]);
  });

  it("confirms before deleting a reply", async () => {
    const deleteSpy = vi.spyOn(api, "deleteIssueComment").mockResolvedValue({ ok: true });
    const { host, onCommentsChange } = renderPanel();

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
    expect(deleteSpy).toHaveBeenCalledWith("iss-1", "c-reply-1");
    expect(onCommentsChange).toHaveBeenCalledWith([COMMENTS[0], COMMENTS[2]]);
  });
});
