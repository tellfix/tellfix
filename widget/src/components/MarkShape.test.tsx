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

  it("renders a framed monochrome surface and clamps coordinates inside the viewport at all four edges", () => {
    const origWidth = window.innerWidth;
    const origHeight = window.innerHeight;
    try {
      Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });

      const renderAt = (x: number, y: number) => {
        act(() => {
          root.render(
            <MarkTextInput
              at={{ x, y, value: "Edge note" }}
              color="#dc2626"
              onChange={() => {}}
              onCommit={() => {}}
              onCancel={() => {}}
            />,
          );
        });
        const input = container.querySelector("input");
        if (!input) throw new Error("input missing");
        return input;
      };

      const px = (value: string) => Number(value.replace("px", ""));

      // Top-left edge
      const topLeft = renderAt(0, 2);
      expect(topLeft.className).toContain("bg-elevated");
      expect(topLeft.className).toContain("border-default");
      expect(topLeft.className).toContain("rounded-md");
      expect(topLeft.className).toContain("focus-ring");
      expect(px(topLeft.style.left)).toBeGreaterThanOrEqual(8);
      expect(px(topLeft.style.top)).toBeGreaterThanOrEqual(8);

      // Bottom-right edge
      const bottomRight = renderAt(388, 842);
      const rightEdge = px(bottomRight.style.left) + px(bottomRight.style.width);
      expect(rightEdge).toBeLessThanOrEqual(390 - 8);
      expect(px(bottomRight.style.top)).toBeLessThanOrEqual(844 - 40 - 8);
    } finally {
      Object.defineProperty(window, "innerWidth", { value: origWidth, configurable: true });
      Object.defineProperty(window, "innerHeight", { value: origHeight, configurable: true });
    }
  });
});
