import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { Select, type SelectOption } from "./select";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  // jsdom has no layout; Radix scrolls the chosen option into view on open
  Element.prototype.scrollIntoView = () => {};
});

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

const SORTS: SelectOption[] = [
  { value: "newest", label: "Newest" },
  { value: "priority", label: "Priority" },
];

function mount(value: string, options: SelectOption[], placeholder?: string, disabled?: boolean) {
  const onValueChange = vi.fn();
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() =>
    root.render(createElement(Select, { value, options, placeholder, disabled, onValueChange, "aria-label": "Sort" })),
  );
  const trigger = () => {
    const el = host.querySelector("button");
    if (!el) throw new Error("no trigger");
    return el;
  };
  const open = () =>
    act(() => void trigger().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  const pick = (label: string) => {
    const item = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === label);
    if (!item) throw new Error(`no option ${label}`);
    act(() => void item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  };
  return { trigger, open, pick, onValueChange };
}

describe("select", () => {
  it("is a button that says what is chosen, not the browser's own select", () => {
    const { trigger } = mount("priority", SORTS);
    expect(document.querySelector("select:not([aria-hidden])")).toBeNull();
    expect(trigger().getAttribute("role")).toBe("combobox");
    expect(trigger().getAttribute("aria-label")).toBe("Sort");
    expect(trigger().textContent).toBe("Priority");
    expect(trigger().className).toContain("min-h-6");
  });

  it("opens our menu, marks the current one, and hands back the one picked", () => {
    const { open, pick, onValueChange } = mount("newest", SORTS);
    open();
    const options = [...document.querySelectorAll('[role="option"]')];
    expect(options.map((o) => o.textContent)).toEqual(["Newest", "Priority"]);
    expect(options.map((o) => o.getAttribute("data-state"))).toEqual(["checked", "unchecked"]);
    pick("Priority");
    expect(onValueChange).toHaveBeenCalledWith("priority");
  });

  it("shows the placeholder for a value that isn't an option", () => {
    const { trigger } = mount("", SORTS, "Choose…");
    expect(trigger().textContent).toBe("Choose…");
    expect(trigger().hasAttribute("data-placeholder")).toBe(true);
  });

  it("takes an option meaning none, and gives it back as an empty value", () => {
    const options = [
      { value: "", label: "Waiting to be sorted" },
      { value: "f1", label: "Dark mode (3)" },
    ];
    const { trigger, open, pick, onValueChange } = mount("", options, "Waiting to be sorted");
    // chosen, not a placeholder
    expect(trigger().hasAttribute("data-placeholder")).toBe(false);
    open();
    pick("Waiting to be sorted");
    expect(onValueChange).not.toHaveBeenCalled(); // already chosen
    open();
    pick("Dark mode (3)");
    expect(onValueChange).toHaveBeenLastCalledWith("f1");
  });

  it("keeps a value that arrives with its options, inside a form", () => {
    // as the Azure DevOps area does: no board, then the board and its default at once
    const onValueChange = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    const render = (value: string, options: SelectOption[]) =>
      act(() =>
        root.render(
          createElement(
            "form",
            null,
            createElement(Select, { value, options, onValueChange, placeholder: "Pick a team first" }),
          ),
        ),
      );
    render("", []);
    render("Web Shop\\Checkout", [{ value: "Web Shop\\Checkout", label: "Web Shop\\Checkout" }]);
    expect(onValueChange).not.toHaveBeenCalledWith("");
    expect(host.querySelector("button")?.textContent).toBe("Web Shop\\Checkout");
  });

  it("forwards id, aria-labelledby, aria-describedby, and aria-invalid to the combobox trigger", () => {
    const onValueChange = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() =>
      root.render(
        createElement(
          "div",
          null,
          createElement("label", { id: "sort-label", htmlFor: "sort-select" }, "Sort order"),
          createElement(Select, {
            id: "sort-select",
            value: "newest",
            options: SORTS,
            onValueChange,
            "aria-labelledby": "sort-label",
            "aria-describedby": "sort-error",
            "aria-invalid": true,
          }),
          createElement("p", { id: "sort-error", role: "alert" }, "Pick a valid sort"),
        ),
      ),
    );

    const trigger = host.querySelector<HTMLButtonElement>('button[role="combobox"]');
    expect(trigger).not.toBeNull();
    expect(trigger?.id).toBe("sort-select");
    expect(trigger?.getAttribute("aria-labelledby")).toBe("sort-label");
    expect(trigger?.getAttribute("aria-describedby")).toBe("sort-error");
    expect(trigger?.getAttribute("aria-invalid")).toBe("true");

    const label = host.querySelector<HTMLLabelElement>('label[for="sort-select"]');
    expect(label?.control).toBe(trigger);
  });

  it("applies shared interactive, disabled, and open state classes on the trigger", () => {
    const { trigger, open } = mount("newest", SORTS);
    const classes = trigger().className.split(/\s+/);
    expect(classes).toEqual(
      expect.arrayContaining([
        "focus-ring",
        "open-ring",
        "disabled:cursor-not-allowed",
        "disabled:bg-elevated",
        "disabled:text-muted",
        "enabled:hover:bg-interactive-hover",
        "enabled:active:bg-interactive-hover",
        "data-[state=open]:bg-interactive-hover",
      ]),
    );
    expect(trigger().getAttribute("data-state")).toBe("closed");
    open();
    expect(trigger().getAttribute("data-state")).toBe("open");
  });

  it("exposes the disabled attribute on disabled triggers and keeps the menu closed", () => {
    const { trigger, open } = mount("newest", SORTS, undefined, true);
    expect(trigger().disabled).toBe(true);
    expect(trigger().hasAttribute("disabled")).toBe(true);
    expect(trigger().hasAttribute("data-disabled")).toBe(true);
    open();
    expect(trigger().getAttribute("data-state")).toBe("closed");
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(0);
  });
});
