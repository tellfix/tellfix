import { afterEach, describe, expect, it } from "vitest";
import { HOST_CSS, createShadowHost } from "./shadow-host.ts";

afterEach(() => {
  document.body.replaceChildren();
});

/** The declarations of HOST_CSS's first rule, the pin, by property. */
function declarations(): Map<string, string> {
  const body = /^:host\{([^}]*)\}/.exec(HOST_CSS)?.[1] ?? "";
  return new Map(
    body
      .split(";")
      .filter(Boolean)
      .map((d) => {
        const [prop = "", value = ""] = d.split(":");
        return [prop, value];
      }),
  );
}

describe("createShadowHost", () => {
  it("pins the host element in its shadow root before anything renders", () => {
    const { element, container } = createShadowHost();
    const root = element.shadowRoot;
    expect(root?.firstElementChild?.tagName).toBe("STYLE");
    expect(root?.firstElementChild?.textContent).toBe(HOST_CSS);
    // the container the UI renders into comes after the pin
    expect(root?.lastElementChild).toBe(container);
  });

  it("sets no inline style a page rule could fight: the pin holds the box", () => {
    const { element } = createShadowHost({ id: "x" });
    expect(element.getAttribute("style")).toBeNull();
  });

  it("resets everything, then gives back only the box the widget needs", () => {
    const pin = declarations();
    expect([...pin.keys()]).toEqual(["all", "display", "position", "z-index"]);
    expect(pin.get("all")).toBe("initial!important");
    // every declaration is important, or a page's plain `div {}` rule beats it
    for (const value of pin.values()) expect(value).toMatch(/!important$/);
  });

  it("parses as a stylesheet a browser applies to the host", () => {
    const style = document.createElement("style");
    style.textContent = HOST_CSS;
    document.head.appendChild(style);
    const rules = Array.from(style.sheet?.cssRules ?? []) as CSSStyleRule[];
    expect(rules.map((r) => r.selectorText)).toEqual([":host", ":host([hidden])"]);
    style.remove();
  });

  it("still lets the page hide the widget with the hidden attribute", () => {
    expect(HOST_CSS).toContain(":host([hidden]){display:none!important}");
  });
});
