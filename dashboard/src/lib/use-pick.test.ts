import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { type Picked, usePickRejection } from "./use-pick";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function Harness({ picks, onRejected }: { picks: readonly Picked<unknown>[]; onRejected: () => void }) {
  usePickRejection(picks, onRejected);
  return null;
}

function pick(rejected: boolean): Picked<string> {
  return { data: null, error: rejected ? "Token rejected" : null, rejected };
}

describe("usePickRejection", () => {
  it("fires onRejected once when any pick becomes rejected and does not refire on unrelated re-renders", () => {
    const onRejected = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => root.render(createElement(Harness, { picks: [pick(false), pick(false)], onRejected })));
    expect(onRejected).not.toHaveBeenCalled();

    // Unrelated re-render while still not rejected.
    act(() => root.render(createElement(Harness, { picks: [pick(false), pick(false)], onRejected })));
    expect(onRejected).not.toHaveBeenCalled();

    // One pick becomes rejected -> fires once.
    act(() => root.render(createElement(Harness, { picks: [pick(false), pick(true)], onRejected })));
    expect(onRejected).toHaveBeenCalledTimes(1);

    // Unrelated re-render, new callback reference, and another pick rejecting -> does not refire.
    const nextCallback = vi.fn();
    act(() => root.render(createElement(Harness, { picks: [pick(true), pick(true)], onRejected: nextCallback })));
    expect(onRejected).toHaveBeenCalledTimes(1);
    expect(nextCallback).not.toHaveBeenCalled();

    // Reset to non-rejected and reject again -> fires the latest callback once.
    act(() => root.render(createElement(Harness, { picks: [pick(false), pick(false)], onRejected: nextCallback })));
    act(() => root.render(createElement(Harness, { picks: [pick(true), pick(false)], onRejected: nextCallback })));
    expect(nextCallback).toHaveBeenCalledTimes(1);
  });
});
