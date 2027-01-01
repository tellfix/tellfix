import { describe, expect, it } from "vitest";
import { elementName, pointAt, QUOTE_MAX, textHidden } from "./comment.ts";

const select = (node: Node, from = 0, to = node.textContent?.length ?? 0) => {
  const range = document.createRange();
  range.setStart(node, from);
  range.setEnd(node, to);
  return range;
};

describe("elementName", () => {
  it("names an element by its tag, role and what it says", () => {
    document.body.innerHTML = `<button>  Save
      changes </button><div role="tab">Billing</div><img alt="Logo">`;
    expect(elementName(document.querySelector("button")!)).toBe('button "Save changes"');
    expect(elementName(document.querySelector("div")!)).toBe('div[role=tab] "Billing"');
    expect(elementName(document.querySelector("img")!)).toBe('img "Logo"');
  });

  it("prefers the aria-label, and cuts long text short", () => {
    document.body.innerHTML = `<a aria-label="Close dialog">x</a><p>${"word ".repeat(30)}</p>`;
    expect(elementName(document.querySelector("a")!)).toBe('a "Close dialog"');
    const name = elementName(document.querySelector("p")!);
    expect(name.length).toBeLessThan(50);
    expect(name.endsWith('…"')).toBe(true);
  });

  it("says nothing of masked text, fields or what the host holds back", () => {
    document.body.innerHTML = `
      <div class="rr-mask" aria-label="Balance">£1,234</div>
      <input value="secret" aria-label="Card">
      <section class="private">Diagnosis</section>
      <p>Hello <span class="rr-mask">Ada</span></p>`;
    expect(elementName(document.querySelector(".rr-mask")!)).toBe("div");
    expect(elementName(document.querySelector("input")!)).toBe("input");
    expect(elementName(document.querySelector("section")!, { maskTextSelector: ".private" })).toBe("section");
    expect(elementName(document.querySelector("p")!)).toBe('p "Hello"');
    expect(elementName(document.querySelector("p")!, { maskAllText: true })).toBe("p");
  });
});

it("takes secrets out of a name and a quote", () => {
  document.body.innerHTML = `<button>${["sk", "live", "51MadeUpKeyForThisTest"].join("_")}</button><p>Open https://app.test/invite/X7K2P9 now</p>`;
  const [button, p] = [document.querySelector("button"), document.querySelector("p")];
  if (!button || !p) throw new Error("fixture");
  expect(elementName(button)).toBe('button "redacted"');
  const range = document.createRange();
  range.selectNodeContents(p);
  expect(pointAt(range)?.comment.quote).toBe("Open https://app.test/invite/redacted now");
});

describe("textHidden", () => {
  it("hides everything when the host's selector does not parse", () => {
    document.body.innerHTML = `<p>hi</p>`;
    expect(textHidden(document.querySelector("p")!, { maskTextSelector: "[[nope" })).toBe(true);
  });
});

describe("pointAt", () => {
  it("points at a clicked element: its box, CSS path and name", () => {
    document.body.innerHTML = `<main><button id="save">Save</button></main>`;
    const button = document.querySelector("button")!;
    button.getBoundingClientRect = () => ({ left: 10, top: 20, width: 80, height: 30 }) as DOMRect;
    const pointed = pointAt(button);
    expect(pointed?.element).toBe(button);
    expect(pointed?.region).toEqual({ x: 10, y: 20, width: 80, height: 30, selector: "button#save" });
    expect(pointed?.comment).toEqual({ element: 'button "Save"' });
  });

  it("quotes a selection, in the element that holds it", () => {
    document.body.innerHTML = `<p>The   total is wrong</p>`;
    const text = document.querySelector("p")!.firstChild!;
    const pointed = pointAt(select(text, 4));
    expect(pointed?.element).toBe(document.querySelector("p"));
    expect(pointed?.comment.quote).toBe("total is wrong");
  });

  it("cuts a long quote", () => {
    document.body.innerHTML = `<p>${"a".repeat(QUOTE_MAX * 2)}</p>`;
    const quote = pointAt(select(document.querySelector("p")!.firstChild!))?.comment.quote;
    expect(quote).toHaveLength(QUOTE_MAX);
  });

  it("never quotes a selection that runs through masked text", () => {
    document.body.innerHTML = `<p>Patient <span class="rr-mask">Ada Lovelace</span> is late</p>`;
    const p = document.querySelector("p")!;
    const range = document.createRange();
    range.selectNodeContents(p);
    const pointed = pointAt(range);
    expect(pointed?.comment.quote).toBeUndefined();
    // the selection is still pointed at
    expect(pointed?.element).toBe(p);
    // around the masked part it is quoted
    expect(pointAt(select(p.firstChild!))?.comment.quote).toBe("Patient");
  });

  it("never quotes text the host masks", () => {
    document.body.innerHTML = `<p class="private">Diagnosis</p>`;
    const text = document.querySelector("p")!.firstChild!;
    expect(pointAt(select(text), { maskTextSelector: ".private" })?.comment.quote).toBeUndefined();
    expect(pointAt(select(text), { maskAllText: true })?.comment.quote).toBeUndefined();
  });
});
