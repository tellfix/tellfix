import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, ProjectTag, TeamMember } from "@tellfix/shared";

import { api } from "../lib/api";
import { IssuePropertiesCard } from "./IssuePropertiesCard";
import { TooltipProvider } from "./ui/tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

const TAGS: ProjectTag[] = [
  { id: "tag_1", projectId: "p1", name: "Checkout", slug: "checkout", createdAt: "2026-07-01T00:00:00.000Z" },
  { id: "tag_2", projectId: "p1", name: "Mobile", slug: "mobile", createdAt: "2026-07-01T00:00:00.000Z" },
];

function makeIssue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: "iss_tags",
    projectId: "p1",
    createdAt: "2026-07-01T00:00:00.000Z",
    status: "new",
    priority: "medium",
    kind: "bug",
    text: "Checkout button unresponsive",
    tags: [],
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
    ...overrides,
  };
}

function renderCard(overrides: Partial<Issue> = {}) {
  const onTriage = vi.fn();
  const onProjectTagCreated = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(
      <TooltipProvider>
        <MemoryRouter>
          <IssuePropertiesCard
            issue={makeIssue(overrides)}
            projectId="p1"
            members={[]}
            projectTags={TAGS}
            busy={false}
            collaborationOn
            canManageTags
            onTriage={onTriage}
            onProjectTagCreated={onProjectTagCreated}
          />
        </MemoryRouter>
      </TooltipProvider>,
    );
  });
  return { host, onTriage };
}

function getTagPicker(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="region"][aria-label="Manage issue tags"]');
}

function getTrigger(host: HTMLElement): HTMLButtonElement {
  const btn = Array.from(host.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === "Add tags" || b.textContent?.trim() === "Add",
  );
  if (!btn) throw new Error("Add tags trigger button not found");
  return btn;
}

describe("IssuePropertiesCard tag picker focus restoration", () => {
  it("focuses the search input on open and returns focus to Add tags on Escape from the input", async () => {
    const { host } = renderCard();
    const trigger = getTrigger(host);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      trigger.click();
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const picker = getTagPicker();
    expect(picker).not.toBeNull();

    const input = picker?.querySelector<HTMLInputElement>("input");
    if (!input) throw new Error("Tag search input not found");
    expect(document.activeElement).toBe(input);

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(getTagPicker()).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("returns focus to Add tags when Escape is pressed from a tag item button", async () => {
    const { host } = renderCard();
    const trigger = getTrigger(host);

    await act(async () => {
      trigger.click();
    });
    const picker = getTagPicker();
    const tagButton = Array.from(picker?.querySelectorAll("button") ?? []).find(
      (b) => b.textContent?.trim() === "Checkout",
    );
    if (!tagButton) throw new Error("Tag button not found");

    act(() => {
      tagButton.focus();
    });
    expect(document.activeElement).toBe(tagButton);

    await act(async () => {
      tagButton.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(getTagPicker()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("moves focus to the search input once a tag is created by key", async () => {
    let finish!: (tag: ProjectTag) => void;
    vi.spyOn(api, "createProjectTag").mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { host } = renderCard();
    await act(async () => getTrigger(host).click());
    const input = getTagPicker()?.querySelector<HTMLInputElement>("input");
    if (!input) throw new Error("Tag search input not found");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "Billing");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const create = Array.from(getTagPicker()?.querySelectorAll("button") ?? []).find((b) =>
      b.textContent?.includes('Create "Billing"'),
    );
    if (!create) throw new Error("Create button not found");

    act(() => create.focus());
    await act(async () => create.click());
    expect(create.disabled).toBe(false);
    expect(document.activeElement).toBe(create);

    await act(async () => finish({ ...TAGS[0]!, id: "tag_3", name: "Billing", slug: "billing" }));
    expect(create.isConnected).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  it("returns focus to Add tags when closed via the Done button", async () => {
    const { host } = renderCard();
    const trigger = getTrigger(host);

    await act(async () => {
      trigger.click();
    });
    const picker = getTagPicker();
    const doneButton = Array.from(picker?.querySelectorAll("button") ?? []).find(
      (b) => b.textContent?.trim() === "Done",
    );
    if (!doneButton) throw new Error("Done button not found");

    await act(async () => {
      doneButton.click();
    });
    expect(getTagPicker()).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps focus in the picker, and gives it back, while a tag picked by key is saved", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    function Saving() {
      const [busy, setBusy] = useState(false);
      return (
        <TooltipProvider>
          <MemoryRouter>
            <IssuePropertiesCard
              issue={makeIssue()}
              projectId="p1"
              members={[]}
              projectTags={TAGS}
              busy={busy}
              collaborationOn
              canManageTags
              onTriage={() => setBusy(true)}
              onProjectTagCreated={() => {}}
            />
          </MemoryRouter>
        </TooltipProvider>
      );
    }
    act(() => root.render(<Saving />));
    const trigger = getTrigger(host);
    act(() => trigger.click());
    const tagButton = [...(getTagPicker()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Checkout");
    act(() => tagButton?.focus());
    // What Enter or Space on a button sends: a click with no detail.
    act(() => tagButton?.click());
    expect(tagButton?.disabled).toBe(true);
    const input = getTagPicker()?.querySelector("input");
    expect(document.activeElement).toBe(input ?? null);

    act(() => {
      input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(getTagPicker()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

it("gives a tag's remove button a 24px target without widening the tag", () => {
  const { host } = renderCard({ tags: TAGS.slice(0, 1) });
  const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove tag Checkout"]');
  // 24px around a 12px icon: the margins (8px + 4px) take back the 12px it adds.
  expect(remove?.className.split(/\s+/)).toEqual(expect.arrayContaining(["size-6", "-mr-2", "-ml-1", "-my-1"]));
});

it("exposes aria-pressed toggle state and decorative aria-hidden check icon on tag buttons", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);

  function ToggleHarness() {
    const [tags, setTags] = useState<ProjectTag[]>(TAGS.slice(0, 1));
    return (
      <TooltipProvider>
        <MemoryRouter>
          <IssuePropertiesCard
            issue={makeIssue({ tags })}
            projectId="p1"
            members={[]}
            projectTags={TAGS}
            busy={false}
            collaborationOn
            canManageTags
            onTriage={(patch) => {
              if (patch.tagIds) {
                setTags(TAGS.filter((t) => patch.tagIds?.includes(t.id)));
              }
            }}
            onProjectTagCreated={() => {}}
          />
        </MemoryRouter>
      </TooltipProvider>
    );
  }

  act(() => root.render(<ToggleHarness />));
  act(() => getTrigger(host).click());

  const picker = getTagPicker();
  expect(picker).not.toBeNull();
  const findTagBtn = (name: string) =>
    [...(picker?.querySelectorAll<HTMLButtonElement>("li button") ?? [])].find((b) => b.textContent?.trim() === name);

  const checkoutBtn = findTagBtn("Checkout");
  const mobileBtn = findTagBtn("Mobile");
  expect(checkoutBtn?.getAttribute("aria-pressed")).toBe("true");
  expect(mobileBtn?.getAttribute("aria-pressed")).toBe("false");

  // Attached checkmark is purely decorative (aria-hidden="true", no aria-label)
  expect(picker?.querySelector('[aria-label="Attached"]')).toBeNull();
  const svgs = [...(checkoutBtn?.querySelectorAll("svg") ?? [])];
  expect(svgs.length).toBe(2);
  for (const svg of svgs) {
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.hasAttribute("aria-label")).toBe(false);
  }

  // Toggling Mobile updates aria-pressed to "true" and toggling Checkout updates it to "false"
  act(() => mobileBtn?.click());
  expect(findTagBtn("Mobile")?.getAttribute("aria-pressed")).toBe("true");
  act(() => checkoutBtn?.click());
  expect(findTagBtn("Checkout")?.getAttribute("aria-pressed")).toBe("false");
});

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

    const renderWith = (props: Partial<React.ComponentProps<typeof IssuePropertiesCard>> = {}) => {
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

    renderWith({ projectTagsLoading: true });
    const addTagsBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Add tags"));
    expect(addTagsBtn).toBeDefined();
    act(() => {
      addTagsBtn?.click();
    });

    expect(host.textContent).toContain("Loading tags...");
    expect(host.textContent).not.toContain("No project tags yet.");

    renderWith({ projectTagsLoading: false, projectTagsError: "Tags 503", onRetryProjectTags });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Tags 503");
    expect(host.textContent).not.toContain("No project tags yet.");

    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Retry");
    expect(retry).toBeDefined();
    act(() => {
      retry?.click();
    });
    expect(onRetryProjectTags).toHaveBeenCalledTimes(1);
    // Retry goes away; the next letters belong in the search box, not to the page.
    expect(document.activeElement).toBe(getTagPicker()?.querySelector("input"));

    // Loaded empty shows real empty copy.
    renderWith({ projectTagsLoading: false, projectTagsError: null, projectTags: [] });
    expect(host.textContent).toContain("No project tags yet.");

    // Loaded with tags shows the tag list.
    renderWith({ projectTagsLoading: false, projectTagsError: null, projectTags: [SAMPLE_TAG] });
    expect(host.textContent).toContain("Billing");
  });

  it("shows loading and inline retry states inside AssigneeMenu when members are pending or failed", () => {
    const onRetryMembers = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    const renderWith = (props: Partial<React.ComponentProps<typeof IssuePropertiesCard>> = {}) => {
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

    renderWith({ membersLoading: true });
    const trigger = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Unassigned"));
    expect(trigger).toBeDefined();
    act(() => {
      trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });

    expect(document.body.textContent).toContain("Loading teammates...");

    renderWith({ membersLoading: false, membersError: "Members 500", onRetryMembers });
    const alert = document.body.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Members 500");

    // An item, so the arrow keys reach it.
    const menu = document.body.querySelector<HTMLElement>('[role="menu"]');
    const retry = [...(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])].find(
      (item) => item.textContent === "Retry",
    );
    expect(retry).toBeDefined();
    act(() => {
      retry?.focus();
      retry?.click();
    });
    // The menu stays open, and keeps the arrow keys once Retry is gone.
    expect(document.body.querySelector('[role="menu"]')).toBe(menu);
    expect(menu?.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(retry);
    expect(onRetryMembers).toHaveBeenCalledTimes(1);

    renderWith({ membersLoading: false, membersError: null, members: [SAMPLE_MEMBER] });
    expect(document.body.textContent).toContain("Sam Lee");
  });

  it("renders the Properties section label as an h2 heading", () => {
    const { host } = renderCard();
    expect(host.querySelector("h2")?.textContent?.trim()).toBe("Properties");
  });
});
