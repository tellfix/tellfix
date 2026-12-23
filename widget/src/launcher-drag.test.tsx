import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TellfixProvider } from "@tellfix/react";
import { Launcher } from "./ui.ts";
import { useEffect } from "react";
import { TellfixWidget, useTellfixWidget } from "./index.ts";
import { CORNER_KEY } from "./lib/launcher-corner.ts";
import { posClass, type Position } from "./lib/position.ts";
import { DRAG_THRESHOLD } from "./components/Launcher.tsx";

// Dragging the floating launcher to another corner: the threshold that keeps
// a click a click, the snap on release, and the corner remembered per site.

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  localStorage.clear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
});

/** A host that opens the widget from its own code as soon as it mounts. */
function OpenNow() {
  const { open } = useTellfixWidget();
  useEffect(() => open(), [open]);
  return null;
}

const render = (node: React.ReactNode) => act(() => root.render(node));
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

// jsdom has no PointerEvent: a MouseEvent carrying the pointer fields React reads.
function pointer(type: string, target: Element, x: number, y: number, buttons = type === "pointermove" ? 1 : 0) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons });
  Object.assign(event, { pointerId: 1, isPrimary: true });
  act(() => {
    target.dispatchEvent(event);
  });
}

/** Press at (x, y), move through each point, release at the last, then the
 *  click the browser sends after a pointerup on the same button. */
function press(target: Element, [x, y]: [number, number], ...path: [number, number][]) {
  pointer("pointerdown", target, x, y);
  for (const [px, py] of path) pointer("pointermove", target, px, py);
  const [ux, uy] = path.at(-1) ?? [x, y];
  pointer("pointerup", target, ux, uy);
  act(() => (target as HTMLElement).click());
}

/** jsdom lays nothing out: put the button where its corner would be in a
 *  1024x768 window. */
function placeAt(el: Element, p: Position) {
  const [v, h] = p.split("-");
  const left = h === "left" ? 20 : 1024 - 68;
  const top = v === "top" ? 20 : 768 - 68;
  el.getBoundingClientRect = () => DOMRect.fromRect({ x: left, y: top, width: 48, height: 48 });
}

describe("the Launcher on its own", () => {
  const launcher = () => container.querySelector("button")!;

  it("is a click while the press moves less than the threshold", () => {
    const onClick = vi.fn();
    const onMove = vi.fn();
    render(<Launcher position="bottom-right" onClick={onClick} onMove={onMove} />);
    placeAt(launcher(), "bottom-right");
    const nudge = DRAG_THRESHOLD - 2;
    press(launcher(), [980, 740], [980 - nudge, 740]);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("past the threshold, follows the pointer, then snaps to the nearest corner without opening", () => {
    const onClick = vi.fn();
    const onMove = vi.fn();
    render(<Launcher position="bottom-right" onClick={onClick} onMove={onMove} />);
    placeAt(launcher(), "bottom-right");
    pointer("pointerdown", launcher(), 980, 740);
    pointer("pointermove", launcher(), 680, 540);
    expect(launcher().style.transform).toBe("translate(-300px, -200px)");
    pointer("pointermove", launcher(), 100, 100);
    pointer("pointerup", launcher(), 100, 100);
    act(() => launcher().click());
    expect(onMove).toHaveBeenCalledWith("top-left");
    expect(onClick).not.toHaveBeenCalled();
    // back in its corner's place, with no offset left over
    expect(launcher().style.transform).toBe("");
  });

  it("opens on the next real click after a drag", async () => {
    const onClick = vi.fn();
    render(<Launcher position="bottom-right" onClick={onClick} onMove={() => {}} />);
    placeAt(launcher(), "bottom-right");
    // a drag the browser ends with no click, e.g. released off the button
    pointer("pointerdown", launcher(), 980, 740);
    pointer("pointermove", launcher(), 900, 740);
    pointer("pointerup", launcher(), 900, 740);
    await settle();
    // a keyboard press sends a click with no pointer before it
    act(() => launcher().click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not follow a hover after a drag whose release it never saw", () => {
    const onMove = vi.fn();
    render(<Launcher position="bottom-right" onClick={() => {}} onMove={onMove} />);
    placeAt(launcher(), "bottom-right");
    pointer("pointerdown", launcher(), 980, 740);
    // the release went to a context menu; later the mouse passes over, no button held
    pointer("pointermove", launcher(), 900, 700, 0);
    expect(launcher().style.transform).toBe("");
    pointer("pointermove", launcher(), 800, 600, 0);
    pointer("pointerup", launcher(), 800, 600);
    expect(launcher().style.transform).toBe("");
    expect(onMove).not.toHaveBeenCalled();
  });

  it("drops the drag when it loses the pointer", () => {
    const onMove = vi.fn();
    render(<Launcher position="bottom-right" onClick={() => {}} onMove={onMove} />);
    placeAt(launcher(), "bottom-right");
    pointer("pointerdown", launcher(), 980, 740);
    pointer("pointermove", launcher(), 500, 500);
    expect(launcher().style.transform).not.toBe("");
    pointer("lostpointercapture", launcher(), 500, 500);
    expect(launcher().style.transform).toBe("");
    pointer("pointerup", launcher(), 100, 100);
    expect(onMove).not.toHaveBeenCalled();
  });

  it("stays put without onMove", () => {
    const onClick = vi.fn();
    render(<Launcher position="bottom-right" onClick={onClick} />);
    placeAt(launcher(), "bottom-right");
    pointer("pointerdown", launcher(), 980, 740);
    pointer("pointermove", launcher(), 100, 100);
    expect(launcher().style.transform).toBe("");
    pointer("pointerup", launcher(), 100, 100);
    act(() => launcher().click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("drops a cancelled drag where it started", () => {
    const onMove = vi.fn();
    render(<Launcher position="bottom-right" onClick={() => {}} onMove={onMove} />);
    placeAt(launcher(), "bottom-right");
    pointer("pointerdown", launcher(), 980, 740);
    pointer("pointermove", launcher(), 100, 100);
    pointer("pointercancel", launcher(), 100, 100);
    expect(launcher().style.transform).toBe("");
    expect(onMove).not.toHaveBeenCalled();
  });

  it("keeps the pinned corner, safe areas included, while it is not being dragged", () => {
    render(<Launcher position="top-left" onClick={() => {}} onMove={() => {}} />);
    for (const c of posClass("top-left").split(" ")) expect(launcher().classList).toContain(c);
    expect(posClass("top-left")).toContain("env(safe-area-inset-top,0px)");
    expect(posClass("top-left")).toContain("env(safe-area-inset-left,0px)");
  });
});

describe("dragging the widget's launcher", () => {
  const shadow = () => document.getElementById("tellfix-widget")?.shadowRoot ?? null;
  const launcher = () => shadow()?.querySelector<HTMLButtonElement>('button[aria-label="Send feedback"]') ?? null;
  const transport = { send: async () => ({ id: "r1" }) };

  type Props = { position?: Position; draggable?: boolean; trigger?: "floating" | "manual" };
  async function renderWidget(props: Props = {}) {
    render(
      <TellfixProvider transport={transport}>
        <TellfixWidget trigger="floating" {...props} />
      </TellfixProvider>,
    );
    await act(async () => {
      await import("./widget-ui.tsx");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    for (let i = 0; !launcher() && i < 50; i++) await settle();
    return launcher()!;
  }

  function dragTo(button: HTMLButtonElement, from: Position, [x, y]: [number, number]) {
    placeAt(button, from);
    const r = button.getBoundingClientRect();
    press(button, [r.left + 24, r.top + 24], [x, y]);
  }

  it("moves to the corner it is dropped in, opens its panels there, and remembers it", async () => {
    const button = await renderWidget();
    expect(button.dataset.position).toBe("bottom-right");
    dragTo(button, "bottom-right", [60, 60]);
    expect(launcher()?.dataset.position).toBe("top-left");
    expect(localStorage.getItem(CORNER_KEY)).toBe("top-left");
    // the drag did not open anything
    expect(shadow()?.textContent).not.toContain("Screenshot");

    act(() => launcher()?.click());
    await act(async () => {
      await import("./widget-ui.tsx");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const panel = shadow()?.querySelector(".w-72");
    for (const c of posClass("top-left").split(" ")) expect(panel?.classList).toContain(c);
  });

  it("starts where the end user left it on an earlier visit, over the host's position", async () => {
    localStorage.setItem(CORNER_KEY, "bottom-left");
    const button = await renderWidget({ position: "top-right" });
    expect(button.dataset.position).toBe("bottom-left");
  });

  it("forgets the choice when dropped back on the host's corner", async () => {
    localStorage.setItem(CORNER_KEY, "top-left");
    const button = await renderWidget({ position: "bottom-right" });
    dragTo(button, "top-left", [1000, 740]);
    expect(launcher()?.dataset.position).toBe("bottom-right");
    expect(localStorage.getItem(CORNER_KEY)).toBeNull();
  });

  it("does not save a drag that lands where it started, away from the host's corner", async () => {
    const button = await renderWidget({ position: "bottom-right" });
    dragTo(button, "bottom-right", [960, 700]);
    expect(localStorage.getItem(CORNER_KEY)).toBeNull();
  });

  it("opens a manual trigger's panels at the host's position, whatever corner was dragged to", async () => {
    localStorage.setItem(CORNER_KEY, "top-left");
    render(
      <TellfixProvider transport={transport}>
        <OpenNow />
        <TellfixWidget trigger="manual" position="bottom-right" />
      </TellfixProvider>,
    );
    // The panels are a lazy chunk; under a loaded parallel run its first
    // import can outlast the polling below, so wait for it first.
    await act(async () => {
      await import("./widget-ui.tsx");
    });
    let panel: Element | null | undefined = null;
    for (let i = 0; !panel && i < 100; i++) {
      await settle();
      panel = shadow()?.querySelector(".w-72");
    }
    for (const c of posClass("bottom-right").split(" ")) expect(panel?.classList).toContain(c);
  });

  it("takes up the remembered corner when dragging is turned on later", async () => {
    localStorage.setItem(CORNER_KEY, "top-left");
    const button = await renderWidget({ draggable: false });
    expect(button.dataset.position).toBe("bottom-right");
    await renderWidget({ draggable: true });
    expect(launcher()?.dataset.position).toBe("top-left");
  });

  it("stays at the host's position, and ignores a stored corner, with draggable off", async () => {
    localStorage.setItem(CORNER_KEY, "bottom-left");
    const button = await renderWidget({ position: "top-right", draggable: false });
    expect(button.dataset.position).toBe("top-right");
    // no drag: the press is a click, and the chooser opens at the host's corner
    dragTo(button, "top-right", [60, 700]);
    await act(async () => {
      await import("./widget-ui.tsx");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    const panel = shadow()?.querySelector(".w-72");
    for (const c of posClass("top-right").split(" ")) expect(panel?.classList).toContain(c);
    expect(localStorage.getItem(CORNER_KEY)).toBe("bottom-left");
  });

  const mover = () =>
    Array.from(shadow()?.querySelectorAll("button") ?? []).find((b) => b.textContent === "Move feedback button");

  it("moves corners via single-pointer clicks in Chooser, persists to localStorage, and resets on default corner", async () => {
    const button = await renderWidget({ position: "bottom-right" });
    act(() => button.click());
    await act(async () => {
      await import("./widget-ui.tsx");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    act(() => mover()!.click());
    const group = shadow()?.querySelector('[role="group"]');
    expect(group).not.toBeNull();
    const cornerBtn = (label: string) =>
      Array.from(group!.querySelectorAll("button")).find((b) => b.textContent?.trim() === label)!;

    expect(cornerBtn("Bottom right").getAttribute("aria-pressed")).toBe("true");
    expect(cornerBtn("Top left").getAttribute("aria-pressed")).toBe("false");

    // Move to top-left with a single click
    act(() => cornerBtn("Top left").click());
    const panel = shadow()?.querySelector(".w-72");
    for (const c of posClass("top-left").split(" ")) expect(panel?.classList).toContain(c);
    expect(localStorage.getItem(CORNER_KEY)).toBe("top-left");
    expect(cornerBtn("Top left").getAttribute("aria-pressed")).toBe("true");
    expect(cornerBtn("Bottom right").getAttribute("aria-pressed")).toBe("false");

    // Closing Chooser leaves Launcher at the newly chosen corner
    const closeBtn = shadow()?.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
    act(() => closeBtn?.click());
    expect(launcher()?.dataset.position).toBe("top-left");

    // Reopen and reset back to the host's default corner clears CORNER_KEY
    act(() => launcher()?.click());
    act(() => mover()!.click());
    const reopenedGroup = shadow()?.querySelector('[role="group"]');
    const bottomRightBtn = Array.from(reopenedGroup!.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Bottom right",
    )!;
    act(() => bottomRightBtn.click());
    for (const c of posClass("bottom-right").split(" ")) {
      expect(shadow()?.querySelector(".w-72")?.classList).toContain(c);
    }
    expect(localStorage.getItem(CORNER_KEY)).toBeNull();
  });

  it("hides the Chooser corner selector when draggable is false, trigger is manual, or the launcher is the host's own", async () => {
    const button = await renderWidget({ draggable: false });
    act(() => button.click());
    await act(async () => {
      await import("./widget-ui.tsx");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mover()).toBeUndefined();

    render(
      <TellfixProvider transport={transport}>
        <OpenNow />
        <TellfixWidget trigger="manual" position="bottom-right" />
      </TellfixProvider>,
    );
    await act(async () => {
      await import("./widget-ui.tsx");
    });
    let panel: Element | null | undefined = null;
    for (let i = 0; !panel && i < 100; i++) {
      await settle();
      panel = shadow()?.querySelector(".w-72");
    }
    expect(panel).not.toBeNull();
    expect(mover()).toBeUndefined();

    // Its own launcher may stay put, and the panel would open away from it.
    render(
      <TellfixProvider key="own" transport={transport}>
        <OpenNow />
        <TellfixWidget components={{ Launcher: () => <button>Mine</button> }} />
      </TellfixProvider>,
    );
    panel = null;
    for (let i = 0; !panel && i < 100; i++) {
      await settle();
      panel = shadow()?.querySelector(".w-72");
    }
    expect(panel).not.toBeNull();
    expect(mover()).toBeUndefined();
  });
});
