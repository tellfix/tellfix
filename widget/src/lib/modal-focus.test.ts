import { afterEach, describe, expect, it } from "vitest";
import { deepActiveElement, findInitialFocusTarget, getTabbableElements } from "./modal-focus.ts";

afterEach(() => {
  document.body.innerHTML = "";
});

describe("modal-focus helpers", () => {
  it("walks nested open shadow roots in deepActiveElement", () => {
    const outer = document.createElement("div");
    const outerShadow = outer.attachShadow({ mode: "open" });
    const inner = document.createElement("div");
    const innerShadow = inner.attachShadow({ mode: "open" });
    const button = document.createElement("button");
    button.textContent = "Nested trigger";
    innerShadow.appendChild(button);
    outerShadow.appendChild(inner);
    document.body.appendChild(outer);

    button.focus();
    expect(deepActiveElement()).toBe(button);
  });

  it("leaves comment pins out, so opening, Tab and closing never land on one", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <div data-tellfix-pins><button id="pin">Comment 1</button></div>
      <button id="launcher">Send feedback</button>
      <div><button id="close">Close</button></div>
    `;
    document.body.appendChild(root);

    expect(getTabbableElements(root).map((el) => el.id)).toEqual(["launcher", "close"]);
    expect(findInitialFocusTarget(root)?.id).toBe("launcher");

    // When the container itself sits inside [data-tellfix-pins] (e.g. PinCard),
    // its own tabbables are included.
    const pinCard = document.createElement("div");
    pinCard.setAttribute("role", "dialog");
    pinCard.innerHTML = `<button id="pin-close">Close</button><button id="pin-remove">Remove</button>`;
    root.querySelector("[data-tellfix-pins]")!.appendChild(pinCard);
    expect(getTabbableElements(pinCard).map((el) => el.id)).toEqual(["pin-close", "pin-remove"]);
    expect(findInitialFocusTarget(pinCard)?.id).toBe("pin-close");
  });

  it("filters disabled, hidden, negative-tabindex, and display:none elements", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <button id="first">First</button>
      <button id="disabled" disabled>Disabled</button>
      <div hidden><button id="in-hidden">In hidden</button></div>
      <div style="display: none"><button id="in-display-none">Display none</button></div>
      <button id="neg" tabindex="-1">Negative</button>
      <button id="pos" tabindex="1">Positive</button>
      <a id="link" href="https://example.com">Link</a>
      <a id="no-href">No href</a>
    `;
    document.body.appendChild(root);

    expect(getTabbableElements(root).map((el) => el.id)).toEqual(["pos", "first", "link"]);
  });

  it("prefers data-autofocus, then first tabbable, then tabindex=-1 fallback", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <button id="close">Close</button>
      <textarea id="field" data-autofocus></textarea>
    `;
    document.body.appendChild(root);
    expect(findInitialFocusTarget(root)?.id).toBe("field");

    root.innerHTML = `
      <div id="loading" tabindex="-1"><p>Sending…</p></div>
    `;
    expect(findInitialFocusTarget(root)?.id).toBe("loading");
  });
});
