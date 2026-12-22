import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button } from "./button";

describe("Button interactive states", () => {
  it.each([
    ["default", ["active:bg-brand-hover"]],
    ["secondary", ["active:bg-interactive-hover"]],
    ["ghost", ["active:bg-interactive-hover", "active:text-emphasis"]],
    ["outline", ["active:bg-interactive-hover", "active:text-emphasis"]],
    ["link", ["hover:opacity-80", "active:opacity-80"]],
  ] as const)("applies pressed and hover state classes for %s variant", (variant, expectedClasses) => {
    const html = renderToStaticMarkup(<Button variant={variant}>Action</Button>);
    const host = document.createElement("div");
    host.innerHTML = html;
    const classes = host.querySelector("button")?.className.split(/\s+/) ?? [];
    for (const cls of expectedClasses) {
      expect(classes).toContain(cls);
    }
  });
});
