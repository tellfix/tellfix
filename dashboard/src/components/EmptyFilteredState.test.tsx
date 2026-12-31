import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EmptyFilteredState, type EmptyFilteredStateProps } from "./EmptyFilteredState";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function mount(props: EmptyFilteredStateProps) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(<EmptyFilteredState {...props} />);
  });
  return host;
}

describe("EmptyFilteredState", () => {
  it("renders only the message when onReset is omitted", () => {
    const host = mount({ message: "Inbox zero." });

    expect(host.textContent).toBe("Inbox zero.");
    expect(host.querySelector("button")).toBeNull();
  });

  it("renders the default Clear filters button and invokes onReset on click", () => {
    const onReset = vi.fn();
    const host = mount({ message: "No reports match.", onReset });

    const button = host.querySelector<HTMLButtonElement>("button");
    expect(button).not.toBeNull();
    expect(button?.type).toBe("button");
    expect(button?.textContent).toBe("Clear filters");
    expect(button?.className).toContain("focus-ring");

    act(() => {
      button?.click();
    });
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("supports custom resetLabel and compact variant", () => {
    const onReset = vi.fn();
    const host = mount({
      variant: "compact",
      message: "No matching events",
      resetLabel: "Show all events",
      onReset,
    });

    const p = host.querySelector("p");
    expect(p?.textContent).toBe("No matching events");
    expect(p?.className).toContain("text-xs");

    const button = host.querySelector<HTMLButtonElement>("button");
    expect(button?.textContent).toBe("Show all events");
    expect(button?.className).toContain("text-xs");

    act(() => {
      button?.click();
    });
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
