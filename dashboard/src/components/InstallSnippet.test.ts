import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { EARLY_SNIPPET_HASH, EARLY_TAG } from "../lib/snippet";
import { InstallSnippet, type InstallSnippetProps } from "./InstallSnippet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
});

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function mount(props: Partial<InstallSnippetProps> = {}) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(createElement(InstallSnippet, { projectKey: "pk_abc123", ...props })));
  return host;
}

function chooseOption(host: HTMLElement, ariaLabel: string, optionLabel: string) {
  const trigger = host.querySelector<HTMLButtonElement>(`button[role="combobox"][aria-label="${ariaLabel}"]`);
  if (!trigger) throw new Error(`Missing combobox: ${ariaLabel}`);
  act(() => void trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  const item = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === optionLabel);
  if (!item) throw new Error(`Missing option: ${optionLabel}`);
  act(() => void item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
}

describe("InstallSnippet", () => {
  it("renders all six shipped install tabs with HTML Script selected first", () => {
    const host = mount({ projectId: "p-1" });
    const tabs = [...host.querySelectorAll('[role="tab"]')].map((el) => el.textContent);
    expect(tabs).toEqual([
      "HTML Script",
      "React & Next.js",
      "Vue, Svelte & Vite",
      "CLI",
      "CMS & Tag Managers",
      "Browser Extension",
    ]);
    const first = host.querySelector("code");
    expect(first?.textContent).toContain('data-project="pk_abc123"');
    expect(first?.closest("details")).toBeNull();
  });

  it("updates HTML data-* attributes and React/framework SDK props when widget options change", () => {
    const host = mount({ projectId: "p-1" });

    chooseOption(host, "Position", "Top left");
    chooseOption(host, "Theme", "Light");
    chooseOption(host, "Trigger mode", "Manual trigger");
    chooseOption(host, "Console capture", "All console logs");

    const checkboxes = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    const [featureBox, networkBox] = checkboxes;
    expect(featureBox).toBeDefined();
    expect(networkBox).toBeDefined();

    act(() => {
      featureBox?.click();
      networkBox?.click();
    });

    const htmlCode = host.querySelector("code")?.textContent ?? "";
    expect(htmlCode).toContain('data-position="top-left"');
    expect(htmlCode).toContain('data-theme="light"');
    expect(htmlCode).toContain('data-mode="mount"');
    expect(htmlCode).toContain('data-feature-requests="off"');
    expect(htmlCode).toContain('data-network="off"');
    expect(htmlCode).toContain('data-console="all"');

    const tab = (label: string) =>
      [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === label);

    act(() => tab("React & Next.js")?.click());
    const reactCode = host.querySelector("code")?.textContent ?? "";
    expect(reactCode).toContain('position="top-left"');
    expect(reactCode).toContain('theme="light"');
    expect(reactCode).toContain('trigger="manual"');
    expect(reactCode).toContain("featureRequests={false}");
    expect(reactCode).toContain('trail={{ network: false, console: "all" }}');

    act(() => tab("Vue, Svelte & Vite")?.click());
    const frameworkCode = host.querySelector("code")?.textContent ?? "";
    expect(frameworkCode).toContain('position: "top-left"');
    expect(frameworkCode).toContain('theme: "light"');
    expect(frameworkCode).toContain('trigger: "manual"');
    expect(frameworkCode).toContain("featureRequests: false");
    expect(frameworkCode).toContain('trail: { network: false, console: "all" }');
  });

  it("switches to CLI, CMS sub-providers, and Browser Extension tabs and hides early-errors outside HTML", () => {
    const host = mount({ projectId: "p-1" });
    const tab = (label: string) =>
      [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === label);

    act(() => tab("CLI")?.click());
    const cli = host.querySelector("code")?.textContent ?? "";
    expect(cli).toContain("npx -y @tellfix/cli login --url ");
    expect(cli).toContain("npx -y @tellfix/cli init --project p-1 --url ");
    expect(host.querySelector("details")).toBeNull();

    act(() => tab("CMS & Tag Managers")?.click());
    expect(host.querySelector("code")?.textContent).toContain("project=pk_abc123");
    const radio = (label: string) =>
      [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.textContent === label);
    act(() => radio("Segment")?.click());
    expect(host.querySelector("code")?.textContent).toContain("Segment");

    act(() => tab("Browser Extension")?.click());
    expect(host.querySelector("code")?.textContent).toContain("browser extension");
  });

  it("shows allowed-domain prerequisites inline when allowedOrigins is provided", () => {
    const restricted = mount({ allowedOrigins: ["https://app.acme.com"] });
    expect(restricted.textContent).toContain("Allowed domains:");
    expect(restricted.textContent).toContain("https://app.acme.com");

    const open = mount({ allowedOrigins: [] });
    expect(open.textContent).toContain("Allowed domains:");
    expect(open.textContent).toContain("Any site can load the widget right now");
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
