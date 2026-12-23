import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ScrollRegion } from "./ScrollRegion.tsx";

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((root) => root.unmount()));
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

/** Rendered in a box 100px high, with `height` px of content. */
function region(content: React.ReactNode, height: number) {
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(100);
  const scrollHeight = vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(height);
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  roots.push(root);
  const render = (next: React.ReactNode) =>
    act(async () =>
      root.render(
        <ScrollRegion label="Stack" className="max-h-20 overflow-auto">
          {next}
        </ScrollRegion>,
      ),
    );
  const el = () => document.querySelector(".max-h-20");
  const state = () => [el()?.getAttribute("tabindex"), el()?.getAttribute("role"), el()?.getAttribute("aria-label")];
  return { ready: render(content), render, scrollHeight, state };
}

describe("ScrollRegion", () => {
  it("is a named Tab stop while its content doesn't fit, and only then", async () => {
    const { ready, render, scrollHeight, state } = region("short", 100);
    await ready;
    expect(state()).toEqual([null, null, null]);

    scrollHeight.mockReturnValue(300);
    await render("much longer");
    expect(state()).toEqual(["0", "group", "Stack"]);

    scrollHeight.mockReturnValue(100);
    await render("short again");
    expect(state()).toEqual([null, null, null]);
  });

  it("adds no Tab stop when its content already has one", async () => {
    const { ready, state } = region(<button type="button">Row</button>, 300);
    await ready;
    expect(state()).toEqual([null, null, null]);
  });
});
