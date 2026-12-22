import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, IssueComment, ProjectTag, TeamMember } from "@tellfix/shared";

import { IssueDiscussionPanel } from "./IssueDiscussionPanel";
import { IssuePropertiesCard } from "./IssuePropertiesCard";
import { TooltipProvider } from "./ui/tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  document.body.innerHTML = "";
});

const TAG: ProjectTag = {
  id: "tag_1",
  projectId: "p1",
  name: "checkout",
  slug: "checkout",
  createdAt: "2026-07-01T00:00:00.000Z",
};

const ISSUE: Issue = {
  id: "iss_1",
  projectId: "p1",
  createdAt: "2026-07-01T00:00:00.000Z",
  status: "new",
  priority: "medium",
  kind: "bug",
  text: "Checkout button unresponsive",
  tags: [TAG],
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

const MEMBER: TeamMember = {
  userId: "u1",
  email: "alex@acme.io",
  name: "Alex Rivera",
  image: null,
  role: "owner",
  joinedAt: "2026-07-01T00:00:00.000Z",
};

const COMMENTS: IssueComment[] = [
  {
    id: "c_root",
    issueId: "iss_1",
    authorId: "u1",
    visibility: "internal",
    body: "Root comment",
    mentionedUserIds: [],
    createdAt: "2026-07-01T00:01:00.000Z",
    updatedAt: "2026-07-01T00:01:00.000Z",
    author: { id: "u1", name: "Alex Rivera", email: "alex@acme.io" },
  },
  {
    id: "c_reply",
    issueId: "iss_1",
    authorId: "u1",
    visibility: "internal",
    body: "Reply comment",
    parentCommentId: "c_root",
    mentionedUserIds: [],
    createdAt: "2026-07-01T00:02:00.000Z",
    updatedAt: "2026-07-01T00:02:00.000Z",
    author: { id: "u1", name: "Alex Rivera", email: "alex@acme.io" },
  },
];

describe("control target sizes (WCAG 2.2 SC 2.5.8)", () => {
  it("gives IssuePropertiesCard tag remove buttons a 24x24px hit area and focus-ring", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <TooltipProvider>
          <MemoryRouter>
            <IssuePropertiesCard
              issue={ISSUE}
              projectId="p1"
              members={[MEMBER]}
              projectTags={[TAG]}
              busy={false}
              collaborationOn
              canManageTags
              onTriage={vi.fn()}
              onProjectTagCreated={vi.fn()}
            />
          </MemoryRouter>
        </TooltipProvider>,
      );
    });

    const removeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Remove tag checkout"]');
    expect(removeBtn).not.toBeNull();
    expect(removeBtn?.className).toContain("size-6");
    expect(removeBtn?.className).toContain("-my-1");
    expect(removeBtn?.className).toContain("-mr-1.5");
    expect(removeBtn?.className).toContain("focus-ring");
  });

  it("gives IssueDiscussionPanel edit and delete buttons 24x24px hit areas and gap-1 reply spacing", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        <IssueDiscussionPanel
          issue={ISSUE}
          comments={COMMENTS}
          events={[]}
          members={[MEMBER]}
          currentUserId="u1"
          teamAdmin
          collaborationOn
          onCommentsChange={vi.fn()}
        />,
      );
    });

    for (const label of ["Edit comment", "Delete thread", "Edit reply", "Delete reply"]) {
      const btn = host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
      expect(btn, `missing button ${label}`).not.toBeNull();
      expect(btn?.className).toContain("size-6");
      expect(btn?.className).toContain("min-h-[24px]");
      expect(btn?.className).toContain("min-w-[24px]");
      expect(btn?.className).toContain("focus-ring");
      expect(btn?.className).toContain("disabled:opacity-50");
    }

    const editReplyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Edit reply"]');
    expect(editReplyBtn?.parentElement?.className).toContain("gap-1");
  });
});
