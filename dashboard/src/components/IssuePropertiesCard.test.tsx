import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue, ProjectTag } from "@tellfix/shared";

import { IssuePropertiesCard } from "./IssuePropertiesCard";
import { TooltipProvider } from "./ui/tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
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

function getTagDialog(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Manage issue tags"]');
}

function getTrigger(host: HTMLElement): HTMLButtonElement {
  const btn = Array.from(host.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === "Add tags" || b.textContent?.trim() === "Add",
  );
  if (!btn) throw new Error("Add tags trigger button not found");
  return btn;
}

// Radix FocusScope schedules onUnmountAutoFocus (which returns focus to the trigger) in setTimeout(..., 0).
async function flushMacrotask(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

describe("IssuePropertiesCard tag picker focus restoration", () => {
  it("focuses the search input on open and returns focus to Add tags on Escape from the input", async () => {
    const { host } = renderCard();
    const trigger = getTrigger(host);
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    await act(async () => {
      trigger.click();
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const dialog = getTagDialog();
    expect(dialog).not.toBeNull();

    const input = dialog?.querySelector<HTMLInputElement>("input");
    if (!input) throw new Error("Tag search input not found");
    expect(document.activeElement).toBe(input);

    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await flushMacrotask();
    expect(getTagDialog()).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });

  it("returns focus to Add tags when Escape is pressed from a tag item button", async () => {
    const { host } = renderCard();
    const trigger = getTrigger(host);

    await act(async () => {
      trigger.click();
    });
    const dialog = getTagDialog();
    const tagButton = Array.from(dialog?.querySelectorAll("button") ?? []).find(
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
    await flushMacrotask();
    expect(getTagDialog()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("returns focus to Add tags when closed via the Done button", async () => {
    const { host } = renderCard();
    const trigger = getTrigger(host);

    await act(async () => {
      trigger.click();
    });
    const dialog = getTagDialog();
    const doneButton = Array.from(dialog?.querySelectorAll("button") ?? []).find(
      (b) => b.textContent?.trim() === "Done",
    );
    if (!doneButton) throw new Error("Done button not found");

    await act(async () => {
      doneButton.click();
    });
    await flushMacrotask();
    expect(getTagDialog()).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
  });
});
