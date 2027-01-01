import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { launcherMessages } from "./i18n/launcher-messages.ts";
import { CORNER_KEY } from "./launcher-corner.ts";
import type { Position } from "./position.ts";
import { createVanillaLauncher, type VanillaLauncherHandle } from "./vanilla-launcher.ts";

// The script tag's own launcher, drawn by widget.js before the React UI is
// fetched: a click opens, a drag moves it to the nearest corner without
// opening, and the corner is remembered for the UI that takes over.

let container: HTMLDivElement;
let handle: VanillaLauncherHandle | null = null;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  localStorage.clear();
});

afterEach(() => {
  handle?.destroy();
  handle = null;
  container.remove();
  localStorage.clear();
});

const button = () => container.querySelector<HTMLButtonElement>("button[data-tellfix-launcher]")!;

// jsdom has no PointerEvent: a MouseEvent carrying the pointer fields read.
function pointer(type: string, target: Element, x: number, y: number) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button: 0,
    buttons: type === "pointermove" ? 1 : 0,
  });
  Object.assign(event, { pointerId: 1, isPrimary: true });
  target.dispatchEvent(event);
}

/** jsdom lays nothing out: put the button where its corner would be in a
 *  1024x768 window. */
function placeAt(el: Element, p: Position) {
  const [v, h] = p.split("-");
  const left = h === "left" ? 20 : 1024 - 68;
  const top = v === "top" ? 20 : 768 - 68;
  el.getBoundingClientRect = () => DOMRect.fromRect({ x: left, y: top, width: 48, height: 48 });
}

function launch(draggable = true) {
  const onClick = vi.fn();
  handle = createVanillaLauncher({ container, position: "bottom-right", draggable, onClick });
  handle.show();
  placeAt(button(), "bottom-right");
  return onClick;
}

describe("widget.js's own launcher", () => {
  it("takes the project's colour, shape and label, and gives them up again", () => {
    launch();
    expect(button().getAttribute("aria-label")).toBe("Send feedback");

    handle!.setBranding({ color: "#FACC15", style: "tab", label: "Report a bug" });
    expect(button().getAttribute("data-shape")).toBe("tab");
    expect(button().textContent).toBe("Report a bug");
    expect(button().hasAttribute("aria-label")).toBe(false);
    expect(container.querySelector("style[data-tellfix-brand-style]")?.textContent).toContain("--bg-brand:#FACC15");

    // an icon alone: the label is its accessible name
    handle!.setBranding({ label: "Report a bug" });
    expect(button().hasAttribute("data-shape")).toBe(false);
    expect(button().textContent).toBe("");
    expect(button().getAttribute("aria-label")).toBe("Report a bug");
    expect(container.querySelector("style[data-tellfix-brand-style]")).toBeNull();
  });

  it("speaks another language, down to its popover, and keeps a label the project wrote", () => {
    launch();
    handle!.setStatus({ kind: "error", onRetry: () => {}, onDismiss: () => {} });
    handle!.setMessages(launcherMessages("fr"));
    expect(button().getAttribute("aria-label")).toBe("Envoyer un retour");
    const popover = container.querySelector("[data-tellfix-status]")!;
    expect(popover.textContent).toBe("Impossible de charger le formulaire de retour.RéessayerFermer");

    button().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(container.querySelector("[aria-live=polite]")?.textContent).toBe(
      "Bouton de retour déplacé : En haut à droite",
    );

    // the project's own panel title names the button too, and its launcher label wins over both
    handle!.setMessages(launcherMessages("fr", { panelTitle: "Un souci ?" }));
    handle!.setBranding({ style: "pill" });
    expect(button().textContent).toBe("Un souci ?");
    handle!.setBranding({ style: "pill", label: "Aide" });
    expect(button().textContent).toBe("Aide");
  });

  it("opens on a click, and on a press that moves less than the threshold", () => {
    const onClick = launch();
    button().click();
    pointer("pointerdown", button(), 980, 740);
    pointer("pointermove", button(), 978, 740);
    pointer("pointerup", button(), 978, 740);
    button().click();
    expect(onClick).toHaveBeenCalledTimes(2);
    expect(button().dataset.position).toBe("bottom-right");
  });

  it("snaps a drag to the nearest corner without opening, remembers it, and opens on the next click", async () => {
    vi.stubGlobal("innerWidth", 1024);
    vi.stubGlobal("innerHeight", 768);
    const onClick = launch();
    pointer("pointerdown", button(), 980, 740);
    pointer("pointermove", button(), 680, 540);
    expect(button().style.transform).toBe("translate(-300px, -200px)");
    expect(button().dataset.dragging).toBe("true");
    pointer("pointermove", button(), 100, 100);
    pointer("pointerup", button(), 100, 100);
    // the click the browser sends after the release is the drag's, not an open
    button().click();
    expect(onClick).not.toHaveBeenCalled();
    expect(button().dataset.position).toBe("top-left");
    expect(button().style.transform).toBe("");
    expect(localStorage.getItem(CORNER_KEY)).toBe("top-left");
    // handed to the UI bundle when it takes over
    expect(handle?.corner()).toBe("top-left");

    await new Promise((resolve) => setTimeout(resolve, 0));
    button().click();
    expect(onClick).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("starts in the remembered corner, and forgets it when dropped back on the tag's own", () => {
    vi.stubGlobal("innerWidth", 1024);
    vi.stubGlobal("innerHeight", 768);
    localStorage.setItem(CORNER_KEY, "top-left");
    launch();
    expect(button().dataset.position).toBe("top-left");
    placeAt(button(), "top-left");
    pointer("pointerdown", button(), 44, 44);
    pointer("pointermove", button(), 1000, 744);
    pointer("pointerup", button(), 1000, 744);
    expect(button().dataset.position).toBe("bottom-right");
    expect(localStorage.getItem(CORNER_KEY)).toBeNull();
    expect(handle?.corner()).toBeNull();
    vi.unstubAllGlobals();
  });

  it("stays put, and ignores a remembered corner, when dragging is off", () => {
    localStorage.setItem(CORNER_KEY, "top-left");
    const onClick = launch(false);
    expect(button().dataset.position).toBe("bottom-right");
    pointer("pointerdown", button(), 980, 740);
    pointer("pointermove", button(), 100, 100);
    pointer("pointerup", button(), 100, 100);
    button().click();
    expect(button().dataset.position).toBe("bottom-right");
    expect(button().style.transform).toBe("");
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("moves a corner at a time with the arrow keys, says where, and remembers it", () => {
    const onClick = launch();
    const status = () => container.querySelector("[aria-live]");
    const key = (k: string, init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init });
      button().dispatchEvent(event);
      return event;
    };
    expect(button().getAttribute("aria-keyshortcuts")).toBe("ArrowUp ArrowDown ArrowLeft ArrowRight");

    expect(key("ArrowUp").defaultPrevented).toBe(true);
    expect(button().dataset.position).toBe("top-right");
    expect(status()?.textContent).toBe("Feedback button moved to Top right");
    expect(handle?.corner()).toBe("top-right");
    expect(localStorage.getItem(CORNER_KEY)).toBe("top-right");

    // Already at the top: nothing moves, nothing new is said.
    key("ArrowUp");
    expect(button().dataset.position).toBe("top-right");
    key("ArrowLeft");
    expect(button().dataset.position).toBe("top-left");
    expect(status()?.textContent).toBe("Feedback button moved to Top left");

    // A modifier leaves the key to the page; back on the tag's own corner it forgets.
    expect(key("ArrowDown", { altKey: true }).defaultPrevented).toBe(false);
    key("ArrowDown");
    key("ArrowRight");
    expect(button().dataset.position).toBe("bottom-right");
    expect(localStorage.getItem(CORNER_KEY)).toBeNull();
    expect(onClick).not.toHaveBeenCalled();
  });

  it("takes no arrow keys and has no live region when dragging is off", () => {
    launch(false);
    button().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(button().dataset.position).toBe("bottom-right");
    expect(button().hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(container.querySelector("[aria-live]")).toBeNull();
  });

  it("comes and goes with show() and hide(), and is gone for good after destroy()", () => {
    launch();
    expect(button()).not.toBeNull();
    handle?.hide();
    expect(button()).toBeNull();
    handle?.show();
    expect(button()).not.toBeNull();
    handle?.destroy();
    handle?.show();
    expect(button()).toBeNull();
  });

  it("sets aria-busy immediately and delays the Opening... popover by 150ms without flickering on repeat calls", () => {
    vi.useFakeTimers();
    try {
      launch();
      handle?.setStatus({ kind: "loading" });
      expect(button().getAttribute("aria-busy")).toBe("true");
      expect(container.querySelector("[data-tellfix-status]")).toBeNull();

      vi.advanceTimersByTime(149);
      expect(container.querySelector("[data-tellfix-status]")).toBeNull();

      // Repeat loading call while pending keeps the same timer without restarting.
      handle?.setStatus({ kind: "loading" });
      vi.advanceTimersByTime(1);

      const popover = container.querySelector<HTMLElement>('[data-tellfix-status="loading"]');
      expect(popover).not.toBeNull();
      expect(popover?.dataset.position).toBe("bottom-right");
      expect(popover?.dataset.aboveLauncher).toBe("true");
      const status = popover?.querySelector("p");
      expect(status?.getAttribute("role")).toBe("status");
      expect(status?.getAttribute("aria-live")).toBe("polite");
      expect(status?.textContent).toBe("Opening...");

      // Repeat loading call while visible keeps the exact same DOM node.
      handle?.setStatus({ kind: "loading" });
      expect(container.querySelector('[data-tellfix-status="loading"]')).toBe(popover);

      // Moving the launcher moves the popover to the same corner.
      button().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
      expect(popover?.dataset.position).toBe("top-right");

      // Returning to idle clears aria-busy and removes the popover.
      handle?.setStatus({ kind: "idle" });
      expect(button().hasAttribute("aria-busy")).toBe(false);
      expect(container.querySelector("[data-tellfix-status]")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels pending loading timer on error and renders alert with Try again and Dismiss actions", () => {
    vi.useFakeTimers();
    try {
      launch();
      handle?.setStatus({ kind: "loading" });
      vi.advanceTimersByTime(50);

      const onRetry = vi.fn();
      const onDismiss = vi.fn();
      handle?.setStatus({ kind: "error", onRetry, onDismiss });

      expect(button().hasAttribute("aria-busy")).toBe(false);
      const popover = container.querySelector<HTMLElement>('[data-tellfix-status="error"]');
      expect(popover).not.toBeNull();
      const alert = popover?.querySelector('[role="alert"]');
      expect(alert?.getAttribute("aria-live")).toBe("assertive");
      expect(alert?.textContent).toBe("Couldn't load feedback widget.");

      // Advancing past 150ms must not overwrite the error popover with Opening...
      vi.advanceTimersByTime(200);
      expect(container.querySelector('[data-tellfix-status="error"]')).toBe(popover);

      popover?.querySelector<HTMLButtonElement>('[data-tellfix-action="retry"]')?.click();
      expect(onRetry).toHaveBeenCalledTimes(1);

      popover?.querySelector<HTMLButtonElement>('[data-tellfix-action="dismiss"]')?.click();
      expect(onDismiss).toHaveBeenCalledTimes(1);

      handle?.destroy();
      expect(container.querySelector("[data-tellfix-status]")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
