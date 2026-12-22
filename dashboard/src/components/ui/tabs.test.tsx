import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { Tabs, TabsList, TabsTrigger } from "./tabs";

it("fires a single change for a new tab and none for the selected tab", () => {
  const change = vi.fn();
  function Demo() {
    const [value, setValue] = useState("one");
    return (
      <Tabs
        value={value}
        onValueChange={(next) => {
          change(next);
          setValue(next);
        }}
      >
        <TabsList aria-label="Demo">
          <TabsTrigger value="one">First</TabsTrigger>
          <TabsTrigger value="two">Second</TabsTrigger>
        </TabsList>
      </Tabs>
    );
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() => root.render(<Demo />));
    const second = host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    for (let i = 0; i < 2; i++) {
      act(() => {
        second.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      });
      act(() => second.click());
    }
    expect(second.getAttribute("aria-selected")).toBe("true");
    expect(change.mock.calls).toEqual([["two"]]);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("keeps regular font weight across active and inactive tab states", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  try {
    act(() =>
      root.render(
        <Tabs defaultValue="one">
          <TabsList aria-label="Demo">
            <TabsTrigger value="one">First</TabsTrigger>
            <TabsTrigger value="two">Second</TabsTrigger>
          </TabsList>
        </Tabs>,
      ),
    );
    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    expect(tabs).toHaveLength(2);
    for (const tab of tabs) {
      expect(tab.className).toContain("font-normal");
      expect(tab.className).not.toContain("font-bold");
      expect(tab.className).toContain("data-[state=active]:bg-interactive-hover");
      expect(tab.className).toContain("data-[state=active]:text-emphasis");
      expect(tab.className).toContain("focus-ring");
    }
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});

it("focuses a clicked tab without asking for the keyboard's focus ring", () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  try {
    act(() =>
      root.render(
        <Tabs defaultValue="one">
          <TabsList aria-label="Demo">
            <TabsTrigger value="one">First</TabsTrigger>
            <TabsTrigger value="two">Second</TabsTrigger>
          </TabsList>
        </Tabs>,
      ),
    );
    const second = host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]!;
    act(() => {
      second.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    });
    expect(focus.mock.calls[0]).toEqual([{ focusVisible: false }]);
    expect(second.getAttribute("aria-selected")).toBe("true");
  } finally {
    focus.mockRestore();
    act(() => root.unmount());
    host.remove();
  }
});
