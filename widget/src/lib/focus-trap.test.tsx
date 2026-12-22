import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";

import { useFocusTrap } from "./modal-focus.ts";

let root: Root;
let container: HTMLElement;

function Card() {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref, () => null);
  return (
    <div ref={ref}>
      <button type="button">Close</button>
      {/* Stands in for a box that scrolls, which Chrome lets Tab stop on. */}
      <p tabIndex={-1}>Long comment</p>
      <button type="button">Remove pin</button>
      <p tabIndex={-1}>Long footnote</p>
    </div>
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root.render(<Card />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

/** Presses Tab on `el`; true when the browser is left to move focus. */
function tabFrom(el: HTMLElement, shiftKey = false): boolean {
  el.focus();
  return el.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey, bubbles: true, cancelable: true }));
}

it("lets Tab go on from a scrolling box to the control after it", () => {
  const [comment, footnote] = container.querySelectorAll("p");
  expect(tabFrom(comment!)).toBe(true);
  expect(tabFrom(comment!, true)).toBe(true);
  expect(tabFrom(footnote!, true)).toBe(true);
});

it("still keeps Tab inside when nothing follows the box", () => {
  const [, footnote] = container.querySelectorAll("p");
  expect(tabFrom(footnote!)).toBe(false);
  expect(document.activeElement?.textContent).toBe("Close");
});
