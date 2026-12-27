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
  it("defines ungated :active rules for launcher and status action buttons", () => {
    expect(launcherCss).toContain("\n[data-tellfix-launcher]:active{background-color:var(--bg-brand-hover)}");
    expect(launcherCss).toContain(
      '\n[data-tellfix-status] button[data-tellfix-action="retry"]:active{color:var(--text-default)}',
    );
    expect(launcherCss).toContain(
      '\n[data-tellfix-status] button[data-tellfix-action="dismiss"]:active{color:var(--text-emphasis)}',
    );
  });
});
