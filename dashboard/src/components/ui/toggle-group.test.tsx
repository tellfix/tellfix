import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { FilterToggleGroup, FilterToggleItem, ToggleGroup, ToggleGroupItem } from "./toggle-group";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function DemoFilterBar() {
  const [value, setValue] = useState<"open" | "shipped" | "all">("open");
  return (
    <FilterToggleGroup aria-label="Filter features by status" value={value} onValueChange={setValue}>
      <FilterToggleItem value="open">Open 2</FilterToggleItem>
      <FilterToggleItem value="shipped">Shipped 1</FilterToggleItem>
      <FilterToggleItem value="all">All 3</FilterToggleItem>
    </FilterToggleGroup>
  );
}

describe("FilterToggleGroup", () => {
  it("renders a named group with single-selection aria-pressed buttons and roving focus", async () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() => root.render(<DemoFilterBar />));

    const group = host.querySelector('[role="group"]');
    expect(group?.getAttribute("aria-label")).toBe("Filter features by status");

    const buttons = [...host.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];
    expect(buttons.map((b) => b.textContent)).toEqual(["Open 2", "Shipped 1", "All 3"]);
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);

    // Clicking the already active filter keeps it pressed (single selection cannot be cleared)
    act(() => buttons[0]?.click());
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);

    // Clicking another filter moves the pressed state exclusively to it
    act(() => buttons[1]?.click());
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);

    // ArrowRight moves roving focus across group buttons
    await act(async () => {
      buttons[1]?.focus();
      await Promise.resolve();
    });
    await act(async () => {
      buttons[1]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(document.activeElement).toBe(buttons[2]);
  });

  it("defines semantic pressed states on ToggleGroupItem and FilterToggleItem", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        <>
          <ToggleGroup type="single" defaultValue="a" aria-label="View">
            <ToggleGroupItem value="a">A</ToggleGroupItem>
            <ToggleGroupItem value="b">B</ToggleGroupItem>
          </ToggleGroup>
          <DemoFilterBar />
        </>,
      ),
    );

    const items = [...host.querySelectorAll<HTMLButtonElement>("button")];
    expect(items.length).toBe(5);
    for (const item of items) {
      const classes = item.className.split(/\s+/);
      expect(classes).toEqual(
        expect.arrayContaining([
          "active:bg-interactive-hover",
          "active:text-emphasis",
          "data-[state=on]:active:opacity-80",
        ]),
      );
      // Only while off: on a selected item it would outrank a caller's own selected text color.
      expect(classes).toContain("enabled:data-[state=off]:hover:text-emphasis");
      expect(classes).not.toContain("enabled:hover:text-emphasis");
    }
  });
});
