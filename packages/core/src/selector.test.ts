import { afterEach, describe, expect, it } from "vitest";
import { componentPath, cssPath, elementAt } from "./selector.ts";

describe("cssPath", () => {
  it("returns undefined for null", () => {
    expect(cssPath(null)).toBeUndefined();
  });

  it("uses the id when present (and stops there)", () => {
    document.body.innerHTML = `<div><span id="target">x</span></div>`;
    const el = document.getElementById("target");
    expect(cssPath(el)).toBe("span#target");
  });

  it("disambiguates same-tag siblings with :nth-of-type", () => {
    document.body.innerHTML = `<ul><li>a</li><li>b</li></ul>`;
    const second = document.querySelectorAll("li")[1]!;
    expect(cssPath(second)).toContain("li:nth-of-type(2)");
  });

  it("caps the path depth", () => {
    document.body.innerHTML = `<a><b><c><d><e><f><span>deep</span></f></e></d></c></b></a>`;
    const el = document.querySelector("span");
    const parts = cssPath(el)!.split(" > ");
    expect(parts.length).toBeLessThanOrEqual(5);
  });
});

// Fibers shaped like the ones React keeps on DOM nodes: only the fields
// componentPath reads.
type FakeFiber = Record<string, unknown>;

function attach(el: Element, fiber: FakeFiber, key = "__reactFiber$abc123"): void {
  (el as unknown as Record<string, unknown>)[key] = fiber;
}

function named<T extends (...args: never[]) => unknown>(fn: T, displayName?: string): T {
  if (displayName) (fn as unknown as { displayName: string }).displayName = displayName;
  return fn;
}

function SettingsPage() {}
function BillingCard() {}
function SaveButton() {}

describe("componentPath", () => {
  it("returns undefined for null and for a page React didn't render", () => {
    expect(componentPath(null)).toBeUndefined();
    document.body.innerHTML = `<main><button>Save</button></main>`;
    expect(componentPath(document.querySelector("button"))).toBeUndefined();
  });

  it("reads the owner chain and _debugSource of a React 16 to 18 dev build", () => {
    document.body.innerHTML = `<div><button>Save</button></div>`;
    const page = { type: SettingsPage, _debugOwner: null };
    const card = { type: BillingCard, _debugOwner: page };
    const save = { type: SaveButton, _debugOwner: card };
    attach(document.querySelector("button")!, {
      type: "button",
      _debugOwner: save,
      _debugSource: { fileName: "/Users/dev/acme/src/billing/Card.tsx", lineNumber: 42, columnNumber: 7 },
    });

    expect(componentPath(document.querySelector("button"))).toEqual({
      stack: ["SettingsPage", "BillingCard", "SaveButton"],
      source: { file: "src/billing/Card.tsx", line: 42, column: 7 },
    });
  });

  it("parses the first app frame of _debugStack in a React 19 dev build", () => {
    document.body.innerHTML = `<div><button>Save</button></div>`;
    const card = { type: BillingCard, _debugOwner: null };
    const save = { type: SaveButton, _debugOwner: card };
    const stack = [
      "Error: react-stack-top-frame",
      "    at exports.jsxDEV (http://localhost:5173/node_modules/.vite/deps/react_jsx-dev-runtime.js?v=1a2b:250:30)",
      "    at SaveButton (http://localhost:5173/src/billing/Card.tsx?t=1765600000000:42:7)",
      "    at react-stack-bottom-frame (http://localhost:5173/node_modules/.vite/deps/react-dom_client.js:17424:20)",
    ].join("\n");
    attach(document.querySelector("button")!, { type: "button", _debugOwner: save, _debugStack: { stack } });

    expect(componentPath(document.querySelector("button"))).toEqual({
      stack: ["BillingCard", "SaveButton"],
      source: { file: "src/billing/Card.tsx", line: 42, column: 7 },
    });
  });

  it("reads Firefox and Safari frames, and webpack's dev addresses", () => {
    document.body.innerHTML = `<p>x</p>`;
    const stack = [
      "jsxDEV@http://localhost:3000/_next/static/chunks/node_modules_react_jsx-dev-runtime.js:10:5",
      "Home@webpack-internal:///(app-pages-browser)/./app/page.tsx:12:9",
    ].join("\n");
    attach(document.querySelector("p")!, {
      type: "p",
      _debugOwner: { type: named(() => null, "Home") },
      _debugStack: { stack },
    });

    expect(componentPath(document.querySelector("p"))?.source).toEqual({ file: "app/page.tsx", line: 12, column: 9 });
  });

  it("names memo and forwardRef components, and walks up from a node React didn't render", () => {
    document.body.innerHTML = `<div><span><i>icon</i></span></div>`;
    const memoed = {
      $$typeof: Symbol.for("react.memo"),
      type: { $$typeof: Symbol.for("react.forward_ref"), render: SaveButton },
    };
    const withDisplayName = { $$typeof: Symbol.for("react.memo"), type: BillingCard, displayName: "Billing" };
    const outer = { type: withDisplayName, _debugOwner: null };
    // React 16's key, on the parent: the <i> came from innerHTML.
    attach(
      document.querySelector("span")!,
      { type: "span", _debugOwner: { type: memoed, _debugOwner: outer } },
      "__reactInternalInstance$x",
    );

    expect(componentPath(document.querySelector("i"))).toEqual({ stack: ["Billing", "SaveButton"] });
  });

  it("falls back to the tree in a production build, skipping DOM and context fibers", () => {
    document.body.innerHTML = `<button>Save</button>`;
    const root = { type: null, return: null };
    const app = { type: named(function a() {}), return: root };
    const provider = { type: { $$typeof: Symbol.for("react.context"), _context: {} }, return: app };
    const div = { type: "div", return: provider };
    const card = { type: named(function b() {}), return: div };
    attach(document.querySelector("button")!, { type: "button", return: card });

    // Minified names are all a production build has.
    expect(componentPath(document.querySelector("button"))).toEqual({ stack: ["a", "b"] });
  });

  it("follows a React 19 server component's owner", () => {
    document.body.innerHTML = `<button>Save</button>`;
    const server = { name: "ServerPage", owner: null };
    attach(document.querySelector("button")!, {
      type: "button",
      _debugOwner: { type: SaveButton, _debugOwner: server },
    });

    expect(componentPath(document.querySelector("button"))?.stack).toEqual(["ServerPage", "SaveButton"]);
  });

  it("keeps the innermost names, and survives a loop in the owner chain", () => {
    document.body.innerHTML = `<button>Save</button>`;
    const fibers = Array.from({ length: 10 }, (_, i) => ({
      type: named(() => null, `C${i}`),
      _debugOwner: null as unknown,
    }));
    fibers.forEach((fiber, i) => (fiber._debugOwner = fibers[i + 1] ?? fibers[0]));
    attach(document.querySelector("button")!, { type: "button", _debugOwner: fibers[0] });

    expect(componentPath(document.querySelector("button"))?.stack).toEqual(["C5", "C4", "C3", "C2", "C1", "C0"]);
  });

  it("never throws on fibers it doesn't understand", () => {
    document.body.innerHTML = `<button>Save</button>`;
    const hostile = {
      type: "button",
      get _debugOwner(): never {
        throw new Error("boom");
      },
    };
    attach(document.querySelector("button")!, hostile);
    expect(componentPath(document.querySelector("button"))).toBeUndefined();

    attach(document.querySelector("button")!, {
      type: "button",
      _debugSource: { fileName: 1 },
      _debugStack: { stack: 5 },
    });
    expect(componentPath(document.querySelector("button"))).toBeUndefined();
  });
});

describe("elementAt", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "elementsFromPoint");
  });

  it("reads past the excluded host and anything inside it", () => {
    document.body.innerHTML = `<main id="page"></main><div id="host"><span id="inner"></span></div>`;
    const page = document.getElementById("page")!;
    const host = document.getElementById("host")!;
    const inner = document.getElementById("inner")!;
    document.elementsFromPoint = () => [inner, host, page, document.body];
    expect(elementAt(10, 10, host)).toBe(page);
    // never touches the host's style, which the widget pins anyway
    expect(host.getAttribute("style")).toBeNull();
  });

  it("is null when nothing but the host is under the point", () => {
    document.body.innerHTML = `<div id="host"></div>`;
    const host = document.getElementById("host")!;
    document.elementsFromPoint = () => [host];
    expect(elementAt(10, 10, host)).toBeNull();
  });
});
