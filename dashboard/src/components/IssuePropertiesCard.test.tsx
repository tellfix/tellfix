import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { expect, it, vi } from "vitest";
import type { Issue, ProjectTag } from "@tellfix/shared";

import { IssuePropertiesCard } from "./IssuePropertiesCard";
import { TooltipProvider } from "./ui/tooltip";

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

it("gives a tag's remove button a 24px target without widening the tag", () => {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(
    <TooltipProvider>
      <MemoryRouter>
        <IssuePropertiesCard
          issue={ISSUE}
          projectId="p1"
          members={[]}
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
  const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove tag checkout"]');
  const classes = remove?.className.split(/\s+/) ?? [];
  // 24px around a 12px icon: the margins (8px + 4px) take back the 12px it adds.
  expect(classes).toEqual(expect.arrayContaining(["size-6", "-mr-2", "-ml-1", "-my-1"]));
});
