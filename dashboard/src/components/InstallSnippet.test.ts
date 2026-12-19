import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { EARLY_SNIPPET_HASH, EARLY_TAG } from "../lib/snippet";
import { InstallSnippet } from "./InstallSnippet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function mount() {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(createElement(InstallSnippet, { projectKey: "pk_abc123" })));
  return host;
}

describe("InstallSnippet", () => {
  it("shows the project's tag first, open", () => {
    const host = mount();
    const first = host.querySelector("code");
    expect(first?.textContent).toContain('data-project="pk_abc123"');
    expect(first?.closest("details")).toBeNull();
  });

  it("offers the early-errors snippet folded away, with the CSP hash that allows it", () => {
    const host = mount();
    const details = host.querySelector("details");
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toMatch(/errors from before the widget loads/i);
    const codes = [...(details?.querySelectorAll("code") ?? [])].map((c) => c.textContent);
    expect(codes).toContain(EARLY_TAG);
    expect(codes).toContain(EARLY_SNIPPET_HASH);
    expect(details?.textContent).toContain("script-src");
  });
});
