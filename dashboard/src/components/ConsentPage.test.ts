import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ConsentActions, ConsentMessage, ConsentRow, ConsentShell } from "./ConsentPage";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function render(node: ReactNode) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

describe("ConsentPage", () => {
  it("renders ConsentShell with the Wordmark header and centered container", () => {
    const host = render(
      createElement(MemoryRouter, null, createElement(ConsentShell, null, createElement("p", null, "Body copy"))),
    );
    const header = host.querySelector("header");
    expect(header?.querySelector('a[href="/"]')?.textContent).toBe("tellfix");
    const content = host.querySelector(".max-w-sm");
    expect(content?.className).toContain("text-center");
    expect(content?.textContent).toBe("Body copy");
  });

  it("renders ConsentMessage with a heading and muted body", () => {
    const host = render(createElement(ConsentMessage, { title: "All done" }, "You can close this tab."));
    expect(host.querySelector("h1")?.textContent).toBe("All done");
    expect(host.querySelector("div.text-muted")?.textContent).toBe("You can close this tab.");
  });

  it("renders ConsentRow with label and value inside a definition list", () => {
    const host = render(createElement("dl", null, createElement(ConsentRow, { label: "Device" }, "MacBook Pro")));
    expect(host.querySelector("dt")?.textContent).toBe("Device");
    expect(host.querySelector("dd")?.textContent).toBe("MacBook Pro");
  });

  it("invokes onAnswer with deny or approve when idle", () => {
    const onAnswer = vi.fn();
    const host = render(createElement(ConsentActions, { busy: null, error: null, onAnswer }));
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.map((b) => b.textContent)).toEqual(["Deny", "Approve"]);
    expect(buttons.every((b) => !b.disabled)).toBe(true);
    expect(host.querySelector("p")).toBeNull();

    act(() => buttons[0]?.click());
    expect(onAnswer).toHaveBeenLastCalledWith("deny");

    act(() => buttons[1]?.click());
    expect(onAnswer).toHaveBeenLastCalledWith("approve");
    expect(onAnswer).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["deny", ["Denying…", "Approve"]],
    ["approve", ["Deny", "Approving…"]],
  ] as const)("disables both buttons and shows busy label while %s is in flight", (busy, labels) => {
    const onAnswer = vi.fn();
    const host = render(createElement(ConsentActions, { busy, error: null, onAnswer }));
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons.map((b) => b.textContent)).toEqual([...labels]);
    expect(buttons.every((b) => b.disabled)).toBe(true);

    act(() => {
      buttons[0]?.click();
      buttons[1]?.click();
    });
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("renders inline error text when error is set", () => {
    const host = render(
      createElement(ConsentActions, { busy: null, error: "Request timed out", onAnswer: vi.fn() }),
    );
    const errorText = host.querySelector("p.text-error");
    expect(errorText?.textContent).toBe("Request timed out");
  });
});
