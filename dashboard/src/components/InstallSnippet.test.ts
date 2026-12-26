import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { setAnalyticsClientForTest } from "../lib/analytics";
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
  setAnalyticsClientForTest(null);
});

function mount(props: Partial<InstallSnippetProps> = {}, initialEntry = "/") {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() =>
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [initialEntry] },
        createElement(InstallSnippet, { projectKey: "pk_abc123", ...props }),
      ),
    ),
  );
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

function selectTab(tab: HTMLButtonElement | undefined) {
  if (!tab) throw new Error("Missing install tab");
  act(() => {
    tab.dispatchEvent(new MouseEvent("mousedown", { button: 0, bubbles: true }));
    tab.click();
  });
}

describe("InstallSnippet", () => {
  it("renders all shipped install tabs with HTML Script selected first", () => {
    const host = mount({ projectId: "p-1" });
    const tabs = [...host.querySelectorAll('[role="tab"]')].map((el) => el.textContent);
    expect(tabs).toEqual([
      "HTML Script",
      "React & Next.js",
      "Vue & Nuxt",
      "Svelte & SvelteKit",
      "Angular",
      "CLI",
      "CMS & Tag Managers",
      "Browser Extension",
      "iOS",
      "Android",
      "React Native & Expo",
      "Flutter",
    ]);
    const first = host.querySelector("code");
    expect(first?.textContent).toContain('data-project="pk_abc123"');
    expect(first?.closest("details")).toBeNull();
  });

  it("updates HTML data-* attributes and React, Vue, Svelte, and Angular SDK snippets when widget options change", () => {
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

    selectTab(tab("React & Next.js"));
    const reactCode = host.querySelector("code")?.textContent ?? "";
    expect(reactCode).toContain('position="top-left"');
    expect(reactCode).toContain('theme="light"');
    expect(reactCode).toContain('trigger="manual"');
    expect(reactCode).toContain("featureRequests={false}");
    expect(reactCode).toContain('trail={{ network: false, console: "all" }}');

    selectTab(tab("Vue & Nuxt"));
    expect(host.querySelector('[aria-label="Widget options"]')).not.toBeNull();
    const vueCode = host.querySelector("code")?.textContent ?? "";
    expect(vueCode).toContain('import { Tellfix, useTellfix } from "@tellfix/web/vue";');
    expect(vueCode).toContain('position="top-left"');
    expect(vueCode).toContain('theme="light"');
    expect(vueCode).toContain('trigger="manual"');
    expect(vueCode).toContain(':feature-requests="false"');
    expect(vueCode).toContain(":trail=\"{ network: false, console: 'all' }\"");

    selectTab(tab("Svelte & SvelteKit"));
    expect(host.querySelector('[aria-label="Widget options"]')).not.toBeNull();
    const svelteCode = host.querySelector("code")?.textContent ?? "";
    expect(svelteCode).toContain('import { initTellfix, useTellfix } from "@tellfix/web/svelte";');
    expect(svelteCode).toContain('position: "top-left"');
    expect(svelteCode).toContain('theme: "light"');
    expect(svelteCode).toContain('trigger: "manual"');
    expect(svelteCode).toContain("featureRequests: false");
    expect(svelteCode).toContain('trail: { network: false, console: "all" }');

    selectTab(tab("Angular"));
    expect(host.querySelector('[aria-label="Widget options"]')).not.toBeNull();
    const angularCode = host.querySelector("code")?.textContent ?? "";
    expect(angularCode).toContain('import { provideTellfix } from "@tellfix/web/angular";');
    expect(angularCode).toContain('import { injectTellfix } from "@tellfix/web/angular";');
    expect(angularCode).toContain('position: "top-left"');
    expect(angularCode).toContain('theme: "light"');
    expect(angularCode).toContain('trigger: "manual"');
    expect(angularCode).toContain("featureRequests: false");
    expect(angularCode).toContain('trail: { network: false, console: "all" }');
  });

  it("tracks install_snippet_copied with vue, svelte, and angular platform IDs", async () => {
    const capture = vi.fn();
    setAnalyticsClientForTest({
      capture,
      identify: vi.fn(),
      reset: vi.fn(),
      get_distinct_id: vi.fn(() => "anon"),
    });
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const host = mount({ projectId: "p-1" });
    const tab = (label: string) =>
      [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === label);

    for (const [label, platform] of [
      ["Vue & Nuxt", "vue"],
      ["Svelte & SvelteKit", "svelte"],
      ["Angular", "angular"],
    ] as const) {
      selectTab(tab(label));
      const copyButton = host.querySelector<HTMLButtonElement>('button[aria-label="Copy snippet"]');
      expect(copyButton).not.toBeNull();
      await act(async () => {
        copyButton?.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(capture).toHaveBeenCalledWith("install_snippet_copied", { platform }, undefined);
    }
  });

  it("switches to CLI, CMS sub-providers, and Browser Extension tabs and hides early-errors outside HTML", () => {
    const host = mount({ projectId: "p-1" });
    const tab = (label: string) =>
      [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === label);

    selectTab(tab("CLI"));
    const cli = host.querySelector("code")?.textContent ?? "";
    expect(cli).toContain("npx -y @tellfix/cli login --url ");
    expect(cli).toContain("npx -y @tellfix/cli init --project p-1 --url ");
    expect(host.querySelector("details")).toBeNull();

    selectTab(tab("CMS & Tag Managers"));
    expect(host.querySelector("code")?.textContent).toContain("project=pk_abc123");
    const radio = (label: string) =>
      [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')].find((b) => b.textContent === label);
    act(() => radio("Segment")?.click());
    expect(host.querySelector("code")?.textContent).toContain("Segment");

    selectTab(tab("Browser Extension"));
    expect(host.querySelector("code")?.textContent).toContain("browser extension");
  });

  it("offers a Flutter snippet for the project without web settings", () => {
    const host = mount({ allowedOrigins: [] });
    selectTab([...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === "Flutter"));
    expect(host.textContent).toContain('projectKey: "pk_abc123"');
    expect(host.textContent).toContain('endpoint: "http://localhost:8787/ingest"');
    expect(host.textContent).toContain("TellfixScope");
    expect(host.querySelector('a[href="/install/flutter"]')).not.toBeNull();
    expect(host.textContent).not.toContain("Allowed domains:");
    expect(host.textContent).not.toContain("Widget options");
  });

  it("offers a React Native snippet with both install paths and no browser prerequisites", () => {
    const host = mount({ allowedOrigins: [] });
    selectTab(
      [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
        (b) => b.textContent === "React Native & Expo",
      ),
    );
    expect(host.textContent).toContain('projectKey: "pk_abc123"');
    expect(host.textContent).toContain('endpoint: "http://localhost:8787/ingest"');
    expect(host.querySelector('a[href="/install/react-native"]')).not.toBeNull();
    expect(host.querySelector('a[href="/install/expo"]')).not.toBeNull();
    expect(host.textContent).not.toContain("Allowed domains:");
    expect(host.textContent).not.toContain("Widget options");
  });

  it("offers Android from source with the configured endpoint and package prerequisites", () => {
    const host = mount({ allowedOrigins: [] });
    selectTab([...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === "Android"));
    expect(host.textContent).toContain('Tellfix.start(this, projectKey = "pk_abc123"');
    expect(host.textContent).toContain('endpoint = "http://localhost:8787/ingest"');
    expect(host.textContent).toContain("package name");
    expect(host.querySelector('a[href="/install/android"]')).not.toBeNull();
    expect(host.textContent).not.toContain("Allowed domains:");
    expect(host.textContent).not.toContain("Widget options");
  });

  it("offers SwiftPM with the project key, custom endpoint and app prerequisites", () => {
    const host = mount({ allowedOrigins: [] });
    selectTab([...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === "iOS"));
    expect(host.textContent).toContain('Tellfix.start(projectKey: "pk_abc123"');
    expect(host.textContent).toContain('URL(string: "http://localhost:8787/ingest")');
    expect(host.textContent).toContain("bundle ID");
    expect(host.textContent).not.toContain("Allowed domains:");
    expect(host.textContent).not.toContain("Widget options");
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

  it("links tabs to tabpanels with ARIA attributes, roving tabIndex, and arrow/Home/End navigation", async () => {
    const host = mount({ projectId: "p-1" });
    const tablist = host.querySelector('[role="tablist"]');
    expect(tablist?.getAttribute("aria-label")).toBe("Choose an install channel");

    const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const [htmlTab, reactTab] = tabs;
    const [previousTab, lastTab] = tabs.slice(-2);
    if (!htmlTab || !reactTab || !previousTab || !lastTab) throw new Error("Missing install tabs");

    // Active tab has aria-selected="true" and aria-controls matches active tabpanel id
    expect(htmlTab.getAttribute("aria-selected")).toBe("true");

    const activePanel = host.querySelector<HTMLElement>('[role="tabpanel"][data-state="active"]');
    expect(activePanel).not.toBeNull();
    expect(htmlTab.getAttribute("aria-controls")).toBe(activePanel?.id);
    expect(activePanel?.getAttribute("aria-labelledby")).toBe(htmlTab.id);

    const press = async (target: HTMLElement, key: string) => {
      await act(async () => {
        target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
        await new Promise((r) => setTimeout(r, 0));
      });
    };

    await act(async () => {
      htmlTab.focus();
      await Promise.resolve();
    });
    expect(htmlTab.tabIndex).toBe(0);
    expect(reactTab.tabIndex).toBe(-1);

    await press(htmlTab, "ArrowRight");
    expect(document.activeElement).toBe(reactTab);
    expect(reactTab.getAttribute("aria-selected")).toBe("true");
    expect(reactTab.tabIndex).toBe(0);
    expect(htmlTab.tabIndex).toBe(-1);

    await press(reactTab, "End");
    expect(document.activeElement).toBe(lastTab);
    expect(lastTab.getAttribute("aria-selected")).toBe("true");

    await press(lastTab, "ArrowLeft");
    expect(document.activeElement).toBe(previousTab);
    expect(previousTab.getAttribute("aria-selected")).toBe("true");

    await press(previousTab, "Home");
    expect(document.activeElement).toBe(htmlTab);
    expect(htmlTab.getAttribute("aria-selected")).toBe("true");
  });

  it("uses roving tabIndex and Arrow-key navigation for the CMS provider radiogroup", () => {
    const host = mount({ projectId: "p-1" });
    const cmsTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find(
      (b) => b.textContent === "CMS & Tag Managers",
    );
    selectTab(cmsTab);

    const group = host.querySelector('[role="radiogroup"][aria-label="Choose a CMS or tag manager"]');
    expect(group).not.toBeNull();
    const radios = [...(group?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])];
    expect(radios.length).toBeGreaterThan(1);
    expect(radios[0]?.tabIndex).toBe(0);
    expect(radios.slice(1).every((r) => r.tabIndex === -1)).toBe(true);

    act(() => radios[0]?.focus());
    act(() => {
      radios[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(radios[1]);
    expect(radios[1]?.getAttribute("aria-checked")).toBe("true");
    expect(radios[1]?.tabIndex).toBe(0);
    expect(radios[0]?.tabIndex).toBe(-1);
  });

  it("navigates to mobile install guides client-side with ?project and router state (never putting projectKey in URL)", () => {
    function CaptureLocation() {
      const loc = useLocation();
      return createElement(
        "output",
        null,
        JSON.stringify({ pathname: loc.pathname, search: loc.search, state: loc.state }),
      );
    }

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ["/projects/p-1/settings?tab=install"] },
          createElement(
            Routes,
            null,
            createElement(Route, {
              path: "/projects/:projectId/settings",
              element: createElement(InstallSnippet, {
                projectKey: "pk_live_secret",
                projectId: "p-1",
                projectName: "Acme iOS",
              }),
            }),
            createElement(Route, { path: "/install/*", element: createElement(CaptureLocation) }),
          ),
        ),
      ),
    );

    selectTab([...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => b.textContent === "iOS"));
    const link = host.querySelector<HTMLAnchorElement>('a[href="/install/ios?project=p-1"]');
    expect(link).not.toBeNull();
    expect(link?.getAttribute("href")).not.toContain("pk_live_secret");

    act(() => {
      link?.dispatchEvent(new MouseEvent("click", { button: 0, bubbles: true, cancelable: true }));
    });

    expect(JSON.parse(host.querySelector("output")?.textContent ?? "null")).toEqual({
      pathname: "/install/ios",
      search: "?project=p-1",
      state: {
        projectId: "p-1",
        projectKey: "pk_live_secret",
        projectName: "Acme iOS",
        returnTo: "/projects/p-1/settings?tab=install",
        returnLabel: "Back to Settings",
      },
    });
  });
});
