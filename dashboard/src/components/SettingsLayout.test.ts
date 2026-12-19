import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";

import {
  SettingsListCard,
  SettingsPage,
  SettingsSection,
  StandaloneSettingsShell,
} from "./SettingsLayout";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function mount(element: ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(element));
  return host;
}

describe("SettingsPage", () => {
  it("renders the scroll container, title, subtitle, and content stack", () => {
    const host = mount(
      createElement(
        SettingsPage,
        { title: "Team", subtitle: "Everyone here sees every project." },
        createElement("div", { "data-testid": "body" }, "Page body"),
      ),
    );

    const outer = host.firstElementChild;
    expect(outer?.className).toContain("min-h-0");
    expect(outer?.className).toContain("flex-1");
    expect(outer?.className).toContain("lg:overflow-y-auto");

    const container = outer?.firstElementChild;
    expect(container?.className).toContain("max-w-2xl");

    const heading = host.querySelector("h1");
    expect(heading?.textContent).toBe("Team");
    expect(host.querySelector("p")?.textContent).toBe("Everyone here sees every project.");

    const body = host.querySelector('[data-testid="body"]');
    expect(body?.textContent).toBe("Page body");
    expect(body?.parentElement?.className).toContain("mt-8");
  });
});

describe("StandaloneSettingsShell", () => {
  it("renders the standalone header with wordmark, link home, and children", () => {
    const host = mount(
      createElement(
        MemoryRouter,
        null,
        createElement(
          StandaloneSettingsShell,
          null,
          createElement("main", null, "Standalone content"),
        ),
      ),
    );

    const shell = host.firstElementChild;
    expect(shell?.className).toContain("min-h-dvh");
    expect(shell?.className).toContain("flex-col");

    const header = host.querySelector("header");
    expect(header).not.toBeNull();
    expect(header?.firstElementChild?.className).toContain("h-14");
    expect(header?.textContent).toContain("tellfix");

    const links = [...(header?.querySelectorAll("a") ?? [])];
    const projectsLink = links.find((a) => a.textContent === "Your projects");
    expect(projectsLink?.getAttribute("href")).toBe("/");
    expect(host.querySelector("main")?.textContent).toBe("Standalone content");
  });
});

describe("SettingsSection", () => {
  it("renders the eyebrow variant by default with ReactNode hint", () => {
    const host = mount(
      createElement(
        SettingsSection,
        {
          label: "New token",
          hint: createElement("span", null, "Run ", createElement("code", null, "tellfix login")),
        },
        createElement("div", { "data-testid": "content" }, "Body"),
      ),
    );

    const section = host.querySelector("section");
    expect(section?.className).toContain("mt-8");
    expect(section?.className).toContain("first:mt-0");
    expect(section?.querySelector("h2")).toBeNull();

    const eyebrow = section?.firstElementChild;
    expect(eyebrow?.tagName).toBe("SPAN");
    expect(eyebrow?.textContent).toBe("New token");
    expect(eyebrow?.className).toContain("block");

    expect(section?.querySelector("p code")?.textContent).toBe("tellfix login");
    expect(host.querySelector('[data-testid="content"]')?.parentElement?.className).toContain("mt-3");
  });

  it("renders the heading variant with bold h2 and mt-10 / mt-4 spacing", () => {
    const host = mount(
      createElement(
        SettingsSection,
        {
          variant: "heading",
          label: "Install",
          hint: "Paste before </body>.",
        },
        createElement("div", { "data-testid": "content" }, "Snippet"),
      ),
    );

    const section = host.querySelector("section");
    expect(section?.className).toContain("mt-10");
    expect(section?.className).toContain("first:mt-0");

    const heading = section?.querySelector("h2");
    expect(heading?.textContent).toBe("Install");
    expect(heading?.className).toContain("font-bold");

    expect(section?.querySelector("p")?.textContent).toBe("Paste before </body>.");
    expect(host.querySelector('[data-testid="content"]')?.parentElement?.className).toContain("mt-4");
  });
});

describe("SettingsListCard", () => {
  it("renders the loading state inside an elevated card", () => {
    const host = mount(
      createElement(SettingsListCard, { loading: true }, createElement("li", null, "Hidden")),
    );

    const card = host.firstElementChild;
    expect(card?.className).toContain("rounded-xl");
    expect(card?.className).toContain("bg-elevated");
    expect(card?.querySelector('[data-slot="loading"]')).not.toBeNull();
    expect(card?.querySelector("ul")).toBeNull();
  });

  it("renders error state with precedence over loading", () => {
    const host = mount(
      createElement(
        SettingsListCard,
        { loading: true, error: "Could not load items" },
        createElement("li", null, "Hidden"),
      ),
    );

    const error = host.querySelector("p");
    expect(error?.textContent).toBe("Could not load items");
    expect(error?.className).toContain("text-error");
    expect(host.querySelector('[data-slot="loading"]')).toBeNull();
    expect(host.querySelector("ul")).toBeNull();
  });

  it("renders empty text when empty and emptyText is provided", () => {
    const host = mount(
      createElement(SettingsListCard, {
        loading: false,
        empty: true,
        emptyText: "No tokens yet.",
      }),
    );

    const empty = host.querySelector("p");
    expect(empty?.textContent).toBe("No tokens yet.");
    expect(empty?.className).toContain("text-muted");
    expect(host.querySelector("ul")).toBeNull();
  });

  it("renders list items and optional actionError footer outside the card", () => {
    const host = mount(
      createElement(
        SettingsListCard,
        { actionError: "Could not revoke token" },
        createElement("li", null, "CI token"),
      ),
    );

    const card = host.firstElementChild;
    expect(card?.querySelector("ul li")?.textContent).toBe("CI token");

    const footer = host.children[1];
    expect(footer?.tagName).toBe("P");
    expect(footer?.textContent).toBe("Could not revoke token");
    expect(footer?.className).toContain("text-error");
  });
});
