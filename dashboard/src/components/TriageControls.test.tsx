import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { IssueCloseReason, IssuePriority, IssueStatus, IssueTriagePatch, TeamMember } from "@tellfix/shared";

import { AssigneeMenu, PriorityIcon, PriorityMenu, StatusDot, StatusMenu } from "./TriageControls";
import { TooltipProvider } from "./ui/tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function render(node: React.ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(createElement(TooltipProvider, null, node)));
  return host;
}

function openMenu(host: HTMLElement): HTMLElement {
  const trigger = host.querySelector<HTMLButtonElement>('button[data-slot="dropdown-menu-trigger"]');
  if (!trigger) throw new Error("Dropdown trigger not found");
  act(() => {
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  const menu = document.body.querySelector<HTMLElement>('[role="menu"]');
  if (!menu) throw new Error("Dropdown menu did not open");
  return menu;
}

const MEMBERS: TeamMember[] = [
  {
    userId: "u1",
    email: "ada@acme.io",
    name: "Ada Lovelace",
    image: null,
    role: "admin",
    joinedAt: "2026-07-01T00:00:00.000Z",
  },
  {
    userId: "u2",
    email: "sam@acme.io",
    name: "Sam Lee",
    image: null,
    role: "member",
    joinedAt: "2026-07-01T00:00:00.000Z",
  },
];

describe("TriageControls screen-reader helpers", () => {
  it("keeps StatusDot decorative by default and renders sr-only text when srLabel is enabled", () => {
    const decorative = render(createElement(StatusDot, { status: "new" }));
    expect(decorative.querySelector(".sr-only")).toBeNull();
    expect(decorative.querySelector('[aria-hidden="true"]')).not.toBeNull();

    const labeled = render(createElement(StatusDot, { status: "in_progress", srLabel: true }));
    expect(labeled.querySelector(".sr-only")?.textContent).toBe("Status: In progress");

    const custom = render(createElement(StatusDot, { status: "resolved", srLabel: "Resolved issue" }));
    expect(custom.querySelector(".sr-only")?.textContent).toBe("Resolved issue");
  });

  it("keeps PriorityIcon decorative by default and renders sr-only text when srLabel is enabled", () => {
    const decorative = render(createElement(PriorityIcon, { priority: "urgent" }));
    expect(decorative.querySelector(".sr-only")).toBeNull();
    expect(decorative.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

    const labeled = render(createElement(PriorityIcon, { priority: "urgent", srLabel: true }));
    expect(labeled.querySelector(".sr-only")?.textContent).toBe("Urgent priority");

    const custom = render(createElement(PriorityIcon, { priority: "high", srLabel: "Priority: High" }));
    expect(custom.querySelector(".sr-only")?.textContent).toBe("Priority: High");
  });

  it("calls onPickDuplicate when Duplicate is chosen in StatusMenu and onChange for other close reasons", async () => {
    const onChange = vi.fn();
    // what a dialog opened here would find, and give the focus back to
    const found: { menu: Element | null; focused: Element | null }[] = [];
    const onPickDuplicate = vi.fn(() => {
      const menu = document.querySelector('[role="menu"]');
      queueMicrotask(() => found.push({ menu, focused: document.activeElement }));
    });
    const host = render(
      createElement(TooltipProvider, null, createElement(StatusMenu, { status: "open", onChange, onPickDuplicate })),
    );
    const trigger = host.querySelector("button")!;

    act(() => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const dupItem = [...document.querySelectorAll('[role^="menuitem"]')].find((el) =>
      el.textContent?.includes("Duplicate"),
    );
    expect(dupItem).toBeDefined();
    await act(async () => {
      dupItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onPickDuplicate).toHaveBeenCalledTimes(1);
    expect(found).toEqual([{ menu: null, focused: trigger }]);
    expect(onChange).not.toHaveBeenCalled();

    act(() => {
      trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const spamItem = [...document.querySelectorAll('[role^="menuitem"]')].find((el) =>
      el.textContent?.includes("Spam"),
    );
    act(() => {
      spamItem?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(onChange).toHaveBeenCalledWith({ status: "closed", closeReason: "spam" });
    expect(onPickDuplicate).toHaveBeenCalledTimes(1);
  });
});

describe("TriageControls radio menu semantics and bulk mode", () => {
  it("exposes menuitemradio state in single-issue StatusMenu, updates on selection, and supports digit keys", () => {
    const onChange = vi.fn();
    function Harness() {
      const [status, setStatus] = useState<IssueStatus>("open");
      const [closeReason, setCloseReason] = useState<IssueCloseReason | undefined>(undefined);
      return createElement(StatusMenu, {
        status,
        closeReason,
        onChange: (patch: IssueTriagePatch) => {
          onChange(patch);
          if (patch.status) setStatus(patch.status);
          setCloseReason(patch.status === "closed" ? (patch.closeReason ?? undefined) : undefined);
        },
      });
    }

    const host = render(createElement(Harness));
    const menu = openMenu(host);
    expect(menu.querySelector('[role="group"]')).not.toBeNull();
    expect(menu.querySelectorAll('[role="menuitem"]').length).toBe(0);

    const radios = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(radios.length).toBe(8);
    expect(radios.filter((el) => el.getAttribute("aria-checked") === "true").map((el) => el.textContent)).toEqual([
      "Open2",
    ]);
    expect(radios.filter((el) => el.getAttribute("aria-checked") === "false").length).toBe(7);
    expect(menu.querySelector('[aria-label="Current"]')).toBeNull();

    const checkedIcon = radios[1]?.querySelector("svg");
    expect(checkedIcon?.getAttribute("aria-hidden")).toBe("true");

    // Digit key 6 selects the 2nd close reason ("Duplicate")
    act(() => {
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "6", bubbles: true, cancelable: true }));
    });
    expect(onChange).toHaveBeenCalledWith({ status: "closed", closeReason: "duplicate" });

    // Reopen and verify checked state moved to Duplicate only
    const reopened = openMenu(host);
    const updatedRadios = [...reopened.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(
      updatedRadios.filter((el) => el.getAttribute("aria-checked") === "true").map((el) => el.textContent),
    ).toEqual(["Duplicate6"]);
    expect(updatedRadios.filter((el) => el.getAttribute("aria-checked") === "false").length).toBe(7);
  });

  it("keeps bulk StatusMenu as plain menuitem options without aria-checked and supports digit keys", () => {
    const onChange = vi.fn();
    const host = render(createElement(StatusMenu, { label: "Set status", onChange }));
    const menu = openMenu(host);

    const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.length).toBe(8);
    expect(menu.querySelectorAll('[role="menuitemradio"]').length).toBe(0);
    for (const item of items) {
      expect(item.hasAttribute("aria-checked")).toBe(false);
    }

    act(() => {
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "3", bubbles: true, cancelable: true }));
    });
    expect(onChange).toHaveBeenCalledWith({ status: "in_progress" });
  });

  it("exposes menuitemradio state in single-issue PriorityMenu and supports digit keys", () => {
    const onChange = vi.fn();
    function Harness() {
      const [priority, setPriority] = useState<IssuePriority>("high");
      return createElement(PriorityMenu, {
        priority,
        onChange: (patch: IssueTriagePatch) => {
          onChange(patch);
          if (patch.priority) setPriority(patch.priority);
        },
      });
    }

    const host = render(createElement(Harness));
    const menu = openMenu(host);
    const radios = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(radios.length).toBe(5);
    expect(menu.querySelectorAll('[role="menuitem"]').length).toBe(0);
    expect(radios.filter((el) => el.getAttribute("aria-checked") === "true").map((el) => el.textContent)).toEqual([
      "High2",
    ]);
    expect(radios.filter((el) => el.getAttribute("aria-checked") === "false").length).toBe(4);
    expect(menu.querySelector('[aria-label="Current"]')).toBeNull();

    // Digit key 1 selects Urgent
    act(() => {
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "1", bubbles: true, cancelable: true }));
    });
    expect(onChange).toHaveBeenCalledWith({ priority: "urgent" });

    const reopened = openMenu(host);
    const updatedRadios = [...reopened.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(
      updatedRadios.filter((el) => el.getAttribute("aria-checked") === "true").map((el) => el.textContent),
    ).toEqual(["Urgent1"]);
  });

  it("keeps bulk PriorityMenu as plain menuitem options without aria-checked and supports digit keys", () => {
    const onChange = vi.fn();
    const host = render(createElement(PriorityMenu, { label: "Set priority", onChange }));
    const menu = openMenu(host);

    const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.length).toBe(5);
    expect(menu.querySelectorAll('[role="menuitemradio"]').length).toBe(0);
    for (const item of items) {
      expect(item.hasAttribute("aria-checked")).toBe(false);
    }

    act(() => {
      menu.dispatchEvent(new KeyboardEvent("keydown", { key: "4", bubbles: true, cancelable: true }));
    });
    expect(onChange).toHaveBeenCalledWith({ priority: "low" });
  });

  it("exposes menuitemradio state in single-issue AssigneeMenu for unassigned and members while keeping Retry as menuitem", () => {
    const onChange = vi.fn();
    const onRetryMembers = vi.fn();
    function Harness() {
      const [assigneeId, setAssigneeId] = useState<string | null>(null);
      return createElement(AssigneeMenu, {
        assigneeId,
        members: MEMBERS,
        membersError: "Timeout",
        onRetryMembers,
        onChange: (patch: IssueTriagePatch) => {
          onChange(patch);
          if (patch.assigneeId !== undefined) setAssigneeId(patch.assigneeId);
        },
      });
    }

    const host = render(createElement(Harness));
    const menu = openMenu(host);

    const radios = [...menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(radios.map((el) => el.textContent?.trim())).toEqual(["Unassigned", "Ada Lovelace", "Sam Lee"]);
    expect(radios.map((el) => el.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(menu.querySelector('[aria-label="Current"]')).toBeNull();

    // Retry remains a plain menuitem outside the radio group and preserves focus on click
    const actionItems = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(actionItems.map((el) => el.textContent?.trim())).toEqual(["Retry"]);
    expect(actionItems[0]?.hasAttribute("aria-checked")).toBe(false);
    act(() => {
      actionItems[0]?.focus();
      actionItems[0]?.click();
    });
    expect(onRetryMembers).toHaveBeenCalledTimes(1);
    expect(menu.contains(document.activeElement)).toBe(true);

    // Selecting a member moves aria-checked="true" to that member
    act(() => {
      radios[2]?.click();
    });
    expect(onChange).toHaveBeenCalledWith({ assigneeId: "u2" });

    const reopened = openMenu(host);
    const updatedRadios = [...reopened.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    expect(updatedRadios.map((el) => el.getAttribute("aria-checked"))).toEqual(["false", "false", "true"]);
  });

  it("keeps bulk AssigneeMenu as plain menuitem options without aria-checked", () => {
    const onChange = vi.fn();
    const host = render(createElement(AssigneeMenu, { label: "Assign", members: MEMBERS, onChange }));
    const menu = openMenu(host);

    const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.map((el) => el.textContent?.trim())).toEqual(["Unassigned", "Ada Lovelace", "Sam Lee"]);
    expect(menu.querySelectorAll('[role="menuitemradio"]').length).toBe(0);
    for (const item of items) {
      expect(item.hasAttribute("aria-checked")).toBe(false);
    }
  });
});
