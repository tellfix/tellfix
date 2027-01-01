import { describe, expect, it, vi } from "vitest";
import { createPinStore, pageOf, pinElement, visibleName, type CommentPin } from "./comment-pins.ts";
import { EN_MESSAGES } from "./i18n/en.ts";

const pin = (id: string, over: Partial<CommentPin> = {}): CommentPin => ({
  id,
  text: "Typo",
  comment: { element: "h1" },
  element: null,
  page: "https://shop.test/cart",
  ...over,
});

describe("the pin store", () => {
  it("keeps pins oldest first, one per report, and tells its listeners", () => {
    const store = createPinStore();
    const listener = vi.fn();
    store.subscribe(listener);
    store.add(pin("a"));
    store.add(pin("b"));
    store.add(pin("a", { text: "again" }));
    expect(store.list().map((p) => [p.id, p.text])).toEqual([
      ["b", "Typo"],
      ["a", "again"],
    ]);
    store.remove("b");
    expect(store.list().map((p) => p.id)).toEqual(["a"]);
    expect(listener).toHaveBeenCalledTimes(4);
  });
});

describe("pageOf", () => {
  it("is the address without its query or hash", () => {
    expect(pageOf(new URL("https://shop.test/cart?tab=2#top"))).toBe("https://shop.test/cart");
  });
});

describe("pinElement", () => {
  it("is the element while it is on the page, else what its selector finds", () => {
    document.body.innerHTML = `<h1 id="title">Cart</h1>`;
    const h1 = document.querySelector("h1")!;
    expect(pinElement({ element: h1, selector: "h1#nope" })).toBe(h1);

    // re-rendered: the old node is gone, a new one has its place
    h1.remove();
    document.body.innerHTML = `<h1 id="title">Cart</h1>`;
    expect(pinElement({ element: h1, selector: "h1#title" })).toBe(document.querySelector("h1"));
    expect(pinElement({ element: h1, selector: "[[bad" })).toBeNull();
    expect(pinElement({ element: null })).toBeNull();
  });
});

describe("visibleName", () => {
  it("keeps an element's words and drops its tag, which visitors don't read", () => {
    expect(visibleName('button "Buy nwo"', EN_MESSAGES)).toBe("On “Buy nwo”");
    expect(visibleName('div[role=tab] "Billing"', EN_MESSAGES)).toBe("On “Billing”");
    expect(visibleName("input", EN_MESSAGES)).toBeNull();
    expect(visibleName(undefined, EN_MESSAGES)).toBeNull();
  });
});
