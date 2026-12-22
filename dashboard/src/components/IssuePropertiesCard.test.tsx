import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, ProjectTag, TeamMember } from "@tellfix/shared";

import { IssuePropertiesCard } from "./IssuePropertiesCard";
import { TooltipProvider } from "./ui/tooltip";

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

const SAMPLE_TAG: ProjectTag = {
  id: "tag1",
  projectId: "p1",
  name: "Billing",
  slug: "billing",
  createdAt: "2026-07-01T00:00:00.000Z",
};

const SAMPLE_MEMBER: TeamMember = {
  userId: "u2",
  email: "sam@acme.io",
  name: "Sam Lee",
  image: null,
  role: "member",
  joinedAt: "2026-07-01T00:00:00.000Z",
};

describe("IssuePropertiesCard and AssigneeMenu secondary states", () => {
  it("shows loading and inline retry states in the tag popover instead of No project tags yet", () => {
    const onRetryProjectTags = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    const renderCard = (props: Partial<React.ComponentProps<typeof IssuePropertiesCard>> = {}) => {
      act(() => {
        root.render(
          <TooltipProvider>
            <MemoryRouter>
              <IssuePropertiesCard
                issue={makeIssue()}
                projectId="p1"
                members={[]}
                projectTags={[]}
                busy={false}
                collaborationOn
                canManageTags
                onTriage={vi.fn()}
                onProjectTagCreated={vi.fn()}
                {...props}
              />
            </MemoryRouter>
          </TooltipProvider>,
        );
      });
    };

    renderCard({ projectTagsLoading: true });
    const addTagsBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Add tags"));
    expect(addTagsBtn).toBeDefined();
    act(() => {
      addTagsBtn?.click();
    });

    expect(host.textContent).toContain("Loading tags...");
    expect(host.textContent).not.toContain("No project tags yet.");

    renderCard({ projectTagsLoading: false, projectTagsError: "Tags 503", onRetryProjectTags });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Tags 503");
    expect(host.textContent).not.toContain("No project tags yet.");

    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Retry");
    expect(retry).toBeDefined();
    act(() => {
      retry?.click();
    });
    expect(onRetryProjectTags).toHaveBeenCalledTimes(1);

    // Loaded empty shows real empty copy.
    renderCard({ projectTagsLoading: false, projectTagsError: null, projectTags: [] });
    expect(host.textContent).toContain("No project tags yet.");

    // Loaded with tags shows the tag list.
    renderCard({ projectTagsLoading: false, projectTagsError: null, projectTags: [SAMPLE_TAG] });
    expect(host.textContent).toContain("Billing");
  });

  it("shows loading and inline retry states inside AssigneeMenu when members are pending or failed", () => {
    const onRetryMembers = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    const renderCard = (props: Partial<React.ComponentProps<typeof IssuePropertiesCard>> = {}) => {
      act(() => {
        root.render(
          <TooltipProvider>
            <MemoryRouter>
              <IssuePropertiesCard
                issue={makeIssue()}
                projectId="p1"
                members={[]}
                projectTags={[]}
                busy={false}
                collaborationOn={false}
                canManageTags={false}
                onTriage={vi.fn()}
                onProjectTagCreated={vi.fn()}
                {...props}
              />
            </MemoryRouter>
          </TooltipProvider>,
        );
      });
    };

    renderCard({ membersLoading: true });
    const trigger = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Unassigned"));
    expect(trigger).toBeDefined();
    act(() => {
      trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    expect(document.body.textContent).toContain("Loading teammates...");

    renderCard({ membersLoading: false, membersError: "Members 500", onRetryMembers });
    const alert = document.body.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Members 500");

    const retry = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Retry");
    expect(retry).toBeDefined();
    act(() => {
      retry?.click();
    });
    expect(onRetryMembers).toHaveBeenCalledTimes(1);

    renderCard({ membersLoading: false, membersError: null, members: [SAMPLE_MEMBER] });
    expect(document.body.textContent).toContain("Sam Lee");
  });
});
