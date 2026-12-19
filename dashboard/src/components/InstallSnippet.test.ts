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

function mount(projectId?: string) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(createElement(InstallSnippet, { projectKey: "pk_abc123", projectId })));
  return host;
}

describe("InstallSnippet", () => {
  it("shows the project's tag first, open, with a tab per channel the self-hosted server can take", () => {
    // Tests run against a local API: the hosted-only WordPress plugin is left out.
    const host = mount("p-1");
    const tabs = [...host.querySelectorAll('[role="tab"]')].map((el) => el.textContent);
    expect(tabs).toEqual(["HTML", "CLI", "Shopify", "GTM"]);
    const first = host.querySelector("code");
    expect(first?.textContent).toContain('data-project="pk_abc123"');
    expect(first?.closest("details")).toBeNull();
  });

  it("switches to CLI and other channel tabs and hides early-errors outside HTML", () => {
    const host = mount("p-1");
    const tab = (label: string) =>
      [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === label);
    act(() => tab("CLI")?.click());
    const cli = host.querySelector("code")?.textContent ?? "";
    expect(cli).toContain("npx -y @tellfix/cli login --url ");
    expect(cli).toContain("npx -y @tellfix/cli init --project p-1 --url ");
    expect(host.querySelector("details")).toBeNull();

    act(() => tab("GTM")?.click());
    expect(host.querySelector("code")?.textContent).toContain("project=pk_abc123");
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
