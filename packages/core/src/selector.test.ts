import { afterEach, describe, expect, it } from "vitest";
import { componentPath, cssPath, elementAt, elementIn } from "./selector.ts";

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

type Box = [x: number, y: number, w: number, h: number];

/** jsdom does no layout: give elements the client rects a browser would, and
 *  hit-test a point the way a browser would on a page where nothing overlaps:
 *  the smallest laid-out element under it. */
function layout(rects: Record<string, Box>) {
  for (const el of document.querySelectorAll("*")) {
    const [x, y, width, height] = (el.id && rects[el.id]) || [0, 0, 0, 0];
    el.getBoundingClientRect = () =>
      ({ x, y, left: x, top: y, width, height, right: x + width, bottom: y + height }) as DOMRect;
  }
  document.elementFromPoint = (px, py) => {
    let best: Element | null = null;
    let bestArea = Infinity;
    for (const [id, [x, y, w, h]] of Object.entries(rects)) {
      const el = document.getElementById(id);
      if (el && px >= x && px < x + w && py >= y && py < y + h && w * h < bestArea) {
        best = el;
        bestArea = w * h;
      }
    }
    return best ?? document.body;
  };
}

describe("elementIn", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "elementFromPoint");
    Reflect.deleteProperty(document, "elementsFromPoint");
    for (const el of [document.documentElement, document.body]) {
      Reflect.deleteProperty(el, "getBoundingClientRect");
    }
  });

  // #312: example.com's "Learn more" is an inline link straight in <body>. A
  // box drawn around it has its middle just off the glyphs, on <body>.
  it("names the link a box is drawn around, though its middle misses it", () => {
    document.body.innerHTML = `<p id="p">Text</p><a id="link" href="#">Learn more</a>`;
    layout({ p: [400, 300, 400, 80], link: [556, 429, 87, 22] });
    // the box's middle (599, 458) is below the link, on <body>

    const el = elementIn({ x: 532, y: 417, width: 135, height: 82 });
    expect(el?.id).toBe("link");
    expect(cssPath(el)).toBe("a#link");
  });

  it("takes the common ancestor of everything inside the box", () => {
    document.body.innerHTML = `<div id="card"><h2 id="title">T</h2><button id="buy">Buy</button></div><p id="other">x</p>`;
    layout({
      card: [100, 100, 300, 200],
      title: [120, 120, 200, 30],
      buy: [120, 240, 80, 30],
      other: [100, 400, 300, 40],
    });

    expect(elementIn({ x: 110, y: 110, width: 220, height: 170 })?.id).toBe("card");
  });

  it("ignores a neighbour the box only grazes", () => {
    document.body.innerHTML = `<nav id="nav"><a id="a" href="#">A</a><a id="b" href="#">B</a></nav>`;
    layout({ nav: [0, 0, 400, 40], a: [10, 10, 60, 20], b: [80, 10, 60, 20] });

    // all of a, a quarter of b
    expect(elementIn({ x: 5, y: 5, width: 90, height: 30 })?.id).toBe("a");
  });

  it("climbs from the middle to the smallest element covering a box that encloses nothing", () => {
    document.body.innerHTML = `<section id="s"><p id="p">Some <em id="em">long</em> paragraph</p></section>`;
    layout({ s: [0, 0, 1000, 500], p: [100, 100, 600, 60], em: [300, 100, 40, 20] });
    document.elementFromPoint = () => document.getElementById("em");

    // a third of the <em> is inside: not enclosed
    expect(elementIn({ x: 320, y: 105, width: 140, height: 40 })?.id).toBe("p");
  });

  it("leaves out what a fixed header covers", () => {
    document.body.innerHTML = `<header id="bar"><button id="signin">Sign in</button></header><main id="main"><a id="under" href="#">x</a></main>`;
    const rects: Record<string, Box> = {
      bar: [0, 0, 1000, 60],
      signin: [880, 15, 90, 30],
      main: [0, 0, 1000, 2000],
      under: [940, 20, 20, 16],
    };
    layout(rects);
    // the header is drawn over the content scrolled beneath it
    const hit = document.elementFromPoint;
    document.elementFromPoint = (x, y) => {
      const el = hit.call(document, x, y);
      return el?.id === "under" ? document.getElementById("signin") : el;
    };

    expect(elementIn({ x: 870, y: 10, width: 110, height: 40 })?.id).toBe("signin");
  });

  it("leaves out what a collapsed panel clips away", () => {
    document.body.innerHTML = `<div id="faq"><div id="panel"><p id="answer">a</p></div></div><div id="card"><h2 id="title">T</h2></div>`;
    layout({
      faq: [0, 0, 600, 40],
      panel: [0, 40, 600, 0],
      answer: [20, 120, 200, 30],
      card: [0, 100, 600, 200],
      title: [20, 110, 300, 60],
    });
    // the panel's overflow hides the answer: its centre shows the card's title
    const hit = document.elementFromPoint;
    document.elementFromPoint = (x, y) => {
      const el = hit.call(document, x, y);
      return el?.id === "answer" ? document.getElementById("title") : el;
    };

    expect(elementIn({ x: 10, y: 100, width: 340, height: 80 })?.id).toBe("title");
  });

  it("never answers with the widget, and stops at <body> on a blank page", () => {
    document.body.innerHTML = `<div id="host"><div id="inner">ui</div></div>`;
    layout({ host: [0, 0, 300, 300], inner: [10, 10, 50, 50] });
    const host = document.getElementById("host")!;
    document.elementFromPoint = () => (host.style.visibility === "hidden" ? document.body : host);

    expect(elementIn({ x: 0, y: 0, width: 100, height: 100 }, host)).toBe(document.body);
  });

  it("keeps getBoundingClientRect calls bounded on a large DOM and measures each candidate once", () => {
    document.body.innerHTML = `<div id="filler"></div><div id="card"><h2 id="title">T</h2><button id="buy">Buy</button></div>`;
    const filler = document.getElementById("filler")!;
    const frag = document.createDocumentFragment();
    for (let i = 0; i < 5000; i++) {
      frag.appendChild(document.createElement("div"));
    }
    filler.appendChild(frag);

    const rects: Record<string, Box> = {
      card: [100, 100, 300, 200],
      title: [120, 120, 200, 30],
      buy: [120, 240, 80, 30],
    };
    const perElementCalls = new Map<Element, number>();
    let totalRectCalls = 0;
    const origGetBCR = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      totalRectCalls++;
      perElementCalls.set(this, (perElementCalls.get(this) ?? 0) + 1);
      const [x, y, width, height] = (this.id && rects[this.id]) || [0, 2000, 100, 20];
      return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height } as DOMRect;
    };

    try {
      document.elementsFromPoint = (px, py) => {
        const hits: Element[] = [];
        for (const [id, [x, y, w, h]] of Object.entries(rects)) {
          const el = document.getElementById(id);
          if (el && px >= x && px < x + w && py >= y && py < y + h) hits.push(el);
        }
        hits.sort((a, b) => {
          const ra = rects[a.id]!;
          const rb = rects[b.id]!;
          return ra[2] * ra[3] - rb[2] * rb[3];
        });
        hits.push(document.body);
        return hits;
      };
      document.elementFromPoint = (px, py) => document.elementsFromPoint(px, py)[0] ?? null;

      expect(elementIn({ x: 110, y: 110, width: 220, height: 170 })?.id).toBe("card");
      expect(totalRectCalls).toBeLessThanOrEqual(64);
      expect(totalRectCalls).toBeGreaterThan(0);
      for (const count of perElementCalls.values()) {
        expect(count).toBe(1);
      }
    } finally {
      Element.prototype.getBoundingClientRect = origGetBCR;
    }
  });

  it("bounds hit-test samples on large boxes", () => {
    document.body.innerHTML = `<main id="main"></main>`;
    layout({ main: [0, 0, 1000, 700] });
    let hitCalls = 0;
    document.elementFromPoint = () => {
      hitCalls++;
      return document.body;
    };

    expect(elementIn({ x: 0, y: 0, width: 1000, height: 700 })).toBe(document.body);
    // At most 64 grid samples plus 1 center-point fallback lookup.
    expect(hitCalls).toBeLessThanOrEqual(65);
  });

  it("skips exclude via elementsFromPoint without mutating its style", () => {
    document.body.innerHTML = `<a id="link" href="#">Go</a><div id="host"><span id="inner">ui</span></div>`;
    layout({ link: [40, 40, 80, 24], host: [0, 0, 300, 300], inner: [10, 10, 50, 50] });
    const link = document.getElementById("link")!;
    const host = document.getElementById("host")!;
    const inner = document.getElementById("inner")!;
    document.elementsFromPoint = (px, py) => {
      const overLink = px >= 40 && px < 120 && py >= 40 && py < 64;
      return overLink ? [inner, host, link, document.body] : [host, document.body];
    };

    expect(elementIn({ x: 20, y: 20, width: 120, height: 70 }, host)).toBe(link);
    expect(host.getAttribute("style")).toBeNull();
  });

  it("hides exclude once around sampling when elementsFromPoint is unavailable", () => {
    document.body.innerHTML = `<a id="link" href="#">Go</a><div id="host"></div>`;
    layout({ link: [40, 40, 80, 24], host: [0, 0, 300, 300] });
    const link = document.getElementById("link")!;
    const host = document.getElementById("host")!;

    let currentVisibility = "";
    const writes: string[] = [];
    Object.defineProperty(host.style, "visibility", {
      configurable: true,
      get: () => currentVisibility,
      set: (value: string) => {
        writes.push(value);
        currentVisibility = value;
      },
    });

    const hit = document.elementFromPoint;
    document.elementFromPoint = (px, py) => (currentVisibility === "hidden" ? hit.call(document, px, py) : host);

    expect(elementIn({ x: 20, y: 20, width: 120, height: 70 }, host)).toBe(link);
    expect(writes).toEqual(["hidden", ""]);
    expect(currentVisibility).toBe("");
  });

  it("clamps grid sampling to the visible viewport", () => {
    document.body.innerHTML = `<a id="link" href="#">Go</a>`;
    layout({ link: [30, 30, 60, 20] });
    const sampled: Array<[number, number]> = [];
    const hit = document.elementFromPoint;
    document.elementFromPoint = (px, py) => {
      sampled.push([px, py]);
      return hit.call(document, px, py);
    };

    expect(elementIn({ x: -200, y: -100, width: 320, height: 200 })?.id).toBe("link");
    expect(sampled.length).toBeGreaterThan(0);
    for (const [px, py] of sampled) {
      expect(px).toBeGreaterThanOrEqual(0);
      expect(px).toBeLessThanOrEqual(window.innerWidth);
      expect(py).toBeGreaterThanOrEqual(0);
      expect(py).toBeLessThanOrEqual(window.innerHeight);
    }
  });

  it("reuses cached rects during the center-point fallback climb", () => {
    document.body.innerHTML = `<section id="s"><p id="p">Some <em id="em">long</em> paragraph</p></section>`;
    layout({ s: [0, 0, 1000, 500], p: [100, 100, 600, 60], em: [300, 100, 40, 20] });
    const counts = new Map<string, number>();
    for (const id of ["s", "p", "em"]) {
      const el = document.getElementById(id)!;
      const orig = el.getBoundingClientRect;
      el.getBoundingClientRect = () => {
        counts.set(id, (counts.get(id) ?? 0) + 1);
        return orig.call(el);
      };
    }
    document.elementFromPoint = () => document.getElementById("em");

    expect(elementIn({ x: 320, y: 105, width: 140, height: 40 })?.id).toBe("p");
    for (const count of counts.values()) {
      expect(count).toBe(1);
    }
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
