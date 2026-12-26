import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { launcherCss } from "../lib/launcher-css.ts";
import { CompactActionButton, IconButton } from "./Buttons.tsx";

function classesOf(element: React.ReactElement): string[] {
  const match = /class="([^"]*)"/.exec(renderToStaticMarkup(element));
  return match?.[1]?.split(/\s+/) ?? [];
}

describe("widget shared button primitives", () => {
  it("gives IconButton a semantic pressed surface", () => {
    expect(classesOf(<IconButton aria-label="Close">×</IconButton>)).toContain("active:bg-interactive-hover");
  });

  it("gives CompactActionButton a semantic pressed surface", () => {
    expect(classesOf(<CompactActionButton>Cancel</CompactActionButton>)).toContain("active:bg-interactive-hover");
  });
});

describe("pre-hydration launcher CSS pressed states", () => {
  it("pairs launcher and status action :hover selectors with :active", () => {
    expect(launcherCss).toContain("[data-tellfix-launcher]:hover,[data-tellfix-launcher]:active");
    expect(launcherCss).toContain(
      '[data-tellfix-status] button[data-tellfix-action="retry"]:hover,[data-tellfix-status] button[data-tellfix-action="retry"]:active',
    );
    expect(launcherCss).toContain(
      '[data-tellfix-status] button[data-tellfix-action="dismiss"]:hover,[data-tellfix-status] button[data-tellfix-action="dismiss"]:active',
    );
  });
});
