import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Button } from "./button";

function classesOf(button: React.ReactElement): string[] {
  const host = document.createElement("div");
  host.innerHTML = renderToStaticMarkup(button);
  return host.querySelector("button")?.className.split(/\s+/) ?? [];
}

describe("Button interactive states", () => {
  it.each([
    ["default", ["active:bg-brand-hover"]],
    ["secondary", ["active:bg-interactive-hover"]],
    ["ghost", ["active:bg-interactive-hover"]],
    ["outline", ["active:bg-interactive-hover"]],
    ["link", ["hover:opacity-80", "active:opacity-80"]],
  ] as const)("shows a press on the %s variant", (variant, expected) => {
    expect(classesOf(<Button variant={variant}>Action</Button>)).toEqual(expect.arrayContaining([...expected]));
  });

  it.each(["ghost", "outline"] as const)("keeps a red %s button red while it is pressed", (variant) => {
    const classes = classesOf(
      <Button variant={variant} className="text-error hover:text-error">
        Delete
      </Button>,
    );
    expect(classes).toEqual(expect.arrayContaining(["text-error", "hover:text-error"]));
    expect(classes.filter((name) => name.startsWith("active:text-"))).toEqual([]);
  });

  it.each([
    [
      "default",
      [
        "disabled:inset-ring",
        "disabled:inset-ring-(--border-default)",
        "disabled:bg-elevated",
        "disabled:text-muted",
        "disabled:shadow-none",
      ],
    ],
    ["secondary", ["disabled:border-default", "disabled:bg-elevated", "disabled:text-muted"]],
    ["ghost", ["disabled:bg-transparent", "disabled:text-muted", "disabled:opacity-60"]],
    ["outline", ["disabled:border-default", "disabled:bg-elevated", "disabled:text-muted"]],
    ["link", ["disabled:text-muted", "disabled:no-underline"]],
  ] as const)("uses semantic tokens when %s is disabled", (variant, expected) => {
    const classes = classesOf(<Button variant={variant}>Action</Button>);
    expect(classes).toEqual(expect.arrayContaining([...expected]));
    expect(classes).toEqual(expect.arrayContaining(expected.map((name) => `aria-${name}`)));
    // A border only while disabled would make the button 2px wider.
    if (!classes.includes("border")) expect(classes).not.toContain("disabled:border");
  });
});
