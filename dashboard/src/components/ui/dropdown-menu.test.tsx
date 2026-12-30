import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "./dropdown-menu";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function mount(node: React.ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

describe("DropdownMenu interactive states", () => {
  it("defines semantic pressed states on menu, checkbox, and radio items", () => {
    mount(
      <DropdownMenu open>
        <DropdownMenuTrigger asChild>
          <button type="button" className="focus-ring">
            Open
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Edit</DropdownMenuItem>
          <DropdownMenuCheckboxItem checked>Pinned</DropdownMenuCheckboxItem>
          <DropdownMenuRadioGroup value="a">
            <DropdownMenuRadioItem value="a">Option A</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const items = [
      document.body.querySelector<HTMLElement>('[data-slot="dropdown-menu-item"]'),
      document.body.querySelector<HTMLElement>('[data-slot="dropdown-menu-checkbox-item"]'),
      document.body.querySelector<HTMLElement>('[data-slot="dropdown-menu-radio-item"]'),
    ];
    for (const item of items) {
      expect(item).not.toBeNull();
      const classes = item!.className.split(/\s+/);
      expect(classes).toEqual(expect.arrayContaining(["active:bg-interactive-hover", "active:opacity-80"]));
    }
  });

  it("keeps destructive red menu items red while pressed", () => {
    mount(
      <DropdownMenu open>
        <DropdownMenuTrigger asChild>
          <button type="button" className="focus-ring">
            Open
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem className="text-error focus:text-error">Delete</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );

    const item = document.body.querySelector<HTMLElement>('[data-slot="dropdown-menu-item"]')!;
    const classes = item.className.split(/\s+/);
    expect(classes).toEqual(
      expect.arrayContaining(["text-error", "focus:text-error", "active:bg-interactive-hover", "active:opacity-80"]),
    );
    expect(classes.filter((name) => name.startsWith("active:text-"))).toEqual([]);
  });
});
