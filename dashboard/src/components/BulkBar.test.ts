import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BulkBar } from "./BulkBar";
import { TooltipProvider } from "./ui/tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function mount(returnFocus: () => HTMLElement | null = () => null) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  const render = (count: number) =>
    act(() =>
      root.render(
        // under the app's tooltip provider, as in main.tsx
        createElement(
          TooltipProvider,
          null,
          createElement(BulkBar, { count, busy: false, error: null, onApply: vi.fn(), onClear: vi.fn(), returnFocus }),
        ),
      ),
    );
  const bar = () => host.querySelector('[role="toolbar"]');
  return { render, bar };
}

describe("bulk bar", () => {
  it("is fixed to the viewport, out of the page's flow", () => {
    const { render, bar } = mount();
    render(2);
    // so opening it takes no room: the rows stay where the pointer is
    expect(bar()?.parentElement?.className).toContain("fixed");
  });

  it("is there to use only while rows are ticked", () => {
    const { render, bar } = mount();
    render(0);
    expect(bar()?.getAttribute("data-state")).toBe("closed");
    expect(bar()?.hasAttribute("inert")).toBe(true);
    expect(bar()?.className).toContain("invisible");
    render(2);
    expect(bar()?.getAttribute("data-state")).toBe("open");
    expect(bar()?.hasAttribute("inert")).toBe(false);
    expect(bar()?.className).not.toContain("invisible");
  });

  it("keeps saying how many it had once hidden", () => {
    const { render, bar } = mount();
    render(3);
    render(0);
    expect(bar()?.textContent).toContain("3 selected");
    expect(bar()?.hasAttribute("inert")).toBe(true);
  });

  it("hands focus back to the list when it closes with focus on it", () => {
    const row = document.body.appendChild(document.createElement("input"));
    const { render, bar } = mount(() => row);
    render(1);
    const clear = [...(bar()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "Clear");
    act(() => clear?.focus());
    render(0);
    expect(document.activeElement).toBe(row);
  });

  it("leaves focus alone when it was elsewhere", () => {
    const row = document.body.appendChild(document.createElement("input"));
    const search = document.body.appendChild(document.createElement("input"));
    const { render } = mount(() => row);
    render(1);
    act(() => search.focus());
    render(0);
    expect(document.activeElement).toBe(search);
  });

  it("wraps controls cleanly on narrow viewports and renders errors without clipping", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(
          TooltipProvider,
          null,
          createElement(BulkBar, {
            count: 2,
            total: 5,
            busy: false,
            error: "Couldn't update reports",
            onApply: vi.fn(),
            onSelectAll: vi.fn(),
            onClear: vi.fn(),
            returnFocus: () => null,
          }),
        ),
      ),
    );
    const toolbar = host.querySelector('[role="toolbar"]');
    expect(toolbar?.className).toContain("flex-wrap");
    expect(toolbar?.className).toContain("w-full");
    expect(toolbar?.textContent).toContain("2 selected");
    expect(toolbar?.textContent).toContain("Set status");
    expect(toolbar?.textContent).toContain("Set priority");
    expect(toolbar?.textContent).toContain("Couldn't update reports");
    expect(toolbar?.textContent).toContain("Clear");
    // phones: the count, Select all and Clear share the first row, the menus the second
    const button = (text: string) =>
      [...(toolbar?.querySelectorAll("button") ?? [])].find((b) => b.textContent === text);
    expect(button("Select all")?.className.split(" ")).toContain("order-1");
    expect(button("Clear")?.className.split(" ")).toContain("order-2");
  });

  it("toggles between Select all and Deselect all based on total visible rows", () => {
    const onSelectAll = vi.fn();
    const onClear = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    const draw = (count: number, total: number) =>
      act(() =>
        root.render(
          createElement(
            TooltipProvider,
            null,
            createElement(BulkBar, {
              count,
              total,
              busy: false,
              error: null,
              onApply: vi.fn(),
              onSelectAll,
              onClear,
              returnFocus: () => null,
            }),
          ),
        ),
      );

    draw(2, 5);
    const selectAllBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Select all");
    expect(selectAllBtn).toBeDefined();
    act(() => selectAllBtn?.click());
    expect(onSelectAll).toHaveBeenCalledTimes(1);

    draw(5, 5);
    const deselectAllBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Deselect all");
    expect(deselectAllBtn).toBeDefined();
    act(() => deselectAllBtn?.click());
    expect(onClear).toHaveBeenCalledTimes(1);
  });

  it("shows Delete button only when onDelete is provided and wires Assignee shortcut", () => {
    const onDelete = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    const members = [
      {
        userId: "u1",
        name: "Alex Rivera",
        email: "alex@acme.io",
        image: null,
        role: "owner" as const,
        joinedAt: "2026-07-01T00:00:00.000Z",
      },
    ];
    const draw = (withDelete: boolean) =>
      act(() =>
        root.render(
          createElement(
            TooltipProvider,
            null,
            createElement(BulkBar, {
              count: 2,
              busy: false,
              error: null,
              members,
              onApply: vi.fn(),
              onDelete: withDelete ? onDelete : undefined,
              onClear: vi.fn(),
              returnFocus: () => null,
            }),
          ),
        ),
      );

    draw(false);
    expect([...host.querySelectorAll("button")].find((b) => b.textContent === "Delete")).toBeUndefined();
    const assignBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Assign"));
    expect(assignBtn?.getAttribute("aria-keyshortcuts")).toBe("U");

    draw(true);
    const deleteBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Delete");
    expect(deleteBtn).toBeDefined();
    act(() => deleteBtn?.click());
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it("labels the export button with the selected count and supports independent disabled state", () => {
    const onExport = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    const draw = (props: { count: number; exporting?: boolean; exportDisabled?: boolean }) =>
      act(() =>
        root.render(
          createElement(
            TooltipProvider,
            null,
            createElement(BulkBar, {
              count: props.count,
              busy: false,
              error: null,
              onApply: vi.fn(),
              onExport,
              exporting: props.exporting,
              exportDisabled: props.exportDisabled,
              onClear: vi.fn(),
              returnFocus: () => null,
            }),
          ),
        ),
      );

    draw({ count: 3 });
    const exportBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Export 3 selected"));
    expect(exportBtn).toBeDefined();
    expect(exportBtn?.querySelector(".tabular-nums")?.textContent).toBe("3");
    expect(exportBtn?.getAttribute("aria-disabled")).toBe("false");
    act(() => exportBtn?.click());
    expect(onExport).toHaveBeenCalledTimes(1);

    // Blocked by another export without changing its label
    onExport.mockClear();
    draw({ count: 3, exporting: false, exportDisabled: true });
    expect(exportBtn?.textContent).toContain("Export 3 selected");
    expect(exportBtn?.getAttribute("aria-disabled")).toBe("true");
    act(() => exportBtn?.click());
    expect(onExport).not.toHaveBeenCalled();

    // Active bulk export switches label to Exporting…
    draw({ count: 3, exporting: true, exportDisabled: true });
    expect(exportBtn?.textContent).toContain("Exporting…");
    expect(exportBtn?.getAttribute("aria-disabled")).toBe("true");
  });
});
