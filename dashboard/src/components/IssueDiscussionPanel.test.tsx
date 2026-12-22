import { act } from "react";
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
  status: "new",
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
    name: "Alex Rivera",
    email: "alex@acme.io",
    image: null,
    role: "owner",
    joinedAt: "2026-01-01T00:00:00.000Z",
  },
];

const COMMENTS: IssueComment[] = [
  {
    id: "c_root",
    issueId: "iss_1",
    authorId: "u1",
    author: { id: "u1", name: "Alex Rivera", email: "alex@acme.io" },
    body: "Investigating this now",
    mentionedUserIds: [],
    createdAt: "2026-07-01T00:05:00.000Z",
    updatedAt: "2026-07-01T00:05:00.000Z",
  },
  {
    id: "c_reply",
    issueId: "iss_1",
    parentCommentId: "c_root",
    authorId: "u1",
    author: { id: "u1", name: "Alex Rivera", email: "alex@acme.io" },
    body: "Found the root cause",
    mentionedUserIds: [],
    createdAt: "2026-07-01T00:06:00.000Z",
    updatedAt: "2026-07-01T00:06:00.000Z",
  },
];

function mountPanel(onCommentsChange = vi.fn()) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(
      <IssueDiscussionPanel
        issue={ISSUE}
        comments={COMMENTS}
        events={[]}
        members={MEMBERS}
        currentUserId="u1"
        teamAdmin
        collaborationOn
        onCommentsChange={onCommentsChange}
      />,
    );
  });
  return { host, onCommentsChange };
}

describe("IssueDiscussionPanel", () => {
  it("renders comment and reply Edit/Delete buttons with 24x24px minimum targets and gap-1 spacing", () => {
    const { host } = mountPanel();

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
    const { host, onCommentsChange } = mountPanel();

    const editReplyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Edit reply"]');
    act(() => editReplyBtn?.click());
    const editArea = host.querySelector<HTMLTextAreaElement>("textarea");
    expect(editArea?.value).toBe("Found the root cause");

    const deleteReplyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Delete reply"]');
    await act(async () => {
      deleteReplyBtn?.click();
      await Promise.resolve();
    });

    expect(deleteSpy).toHaveBeenCalledWith("iss_1", "c_reply");
    expect(onCommentsChange).toHaveBeenCalledWith([COMMENTS[0]]);
  });
});
