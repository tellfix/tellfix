import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MarkTextInput } from "./MarkShape.tsx";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r(null)));

describe("MarkTextInput", () => {
  it("takes focus back from the click that placed it, so typing works straight away", async () => {
    act(() => {
      root.render(
        <MarkTextInput
          at={{ x: 10, y: 40, value: "" }}
          color="#f00"
          onChange={() => {}}
          onCommit={() => {}}
          onCancel={() => {}}
        />,
      );
    });
    const input = container.querySelector("input");
    // what the same click's mousedown does right after autoFocus
    input?.blur();
    expect(document.activeElement).not.toBe(input);

    await act(nextFrame);
    expect(document.activeElement).toBe(input);
  });

  it("types the text where the mark will put it", () => {
    act(() => {
      root.render(
        <MarkTextInput
          at={{ x: 100, y: 200, value: "Edge note" }}
          color="#dc2626"
          onChange={() => {}}
          onCommit={() => {}}
          onCancel={() => {}}
        />,
      );
    });
    const { style } = container.querySelector("input")!;
    const px = (value: string) => Number(value.replace("px", ""));
    // The text starts a padding in from the box, at the x the mark gets.
    expect(px(style.left) + px(style.paddingLeft)).toBe(100);
    expect(px(style.top)).toBeLessThan(200);
    expect(px(style.top) + px(style.height)).toBeGreaterThan(200);
  });
});
