import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Switch } from "./switch";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function mount(node: React.ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

function getSwitch(host: HTMLElement): HTMLButtonElement {
  const el = host.querySelector<HTMLButtonElement>('button[role="switch"]');
  if (!el) throw new Error("Switch button not found");
  return el;
}

describe("Switch", () => {
  it("renders unchecked state with high-contrast bg-control-off track, hit-target-y-sm, and bg-background thumb", () => {
    const host = mount(<Switch checked={false} onCheckedChange={vi.fn()} aria-label="Include reporter details" />);
    const el = getSwitch(host);
    const thumb = el.querySelector("span");

    expect(el.type).toBe("button");
    expect(el.dataset.slot).toBe("switch");
    expect(el.dataset.state).toBe("unchecked");
    expect(el.getAttribute("aria-checked")).toBe("false");
    expect(el.getAttribute("aria-label")).toBe("Include reporter details");
    expect(el.disabled).toBe(false);
    expect(el.getAttribute("aria-disabled")).toBeNull();

    const trackClasses = el.className.split(/\s+/);
    expect(trackClasses).toEqual(
      expect.arrayContaining([
        "hit-target-y-sm",
        "h-5",
        "w-9",
        "rounded-full",
        "p-0.5",
        "focus-ring",
        "justify-start",
        "bg-control-off",
      ]),
    );
    expect(trackClasses).not.toContain("bg-brand");

    const thumbClasses = thumb?.className.split(/\s+/) ?? [];
    expect(thumb?.getAttribute("aria-hidden")).toBe("true");
    expect(thumbClasses).toEqual(expect.arrayContaining(["h-4", "w-4", "rounded-full", "bg-background"]));
  });

  it("renders checked state with bg-brand track and bg-background thumb", () => {
    const host = mount(
      <div>
        <span id="switch-label">Send receipt email</span>
        <Switch checked onCheckedChange={vi.fn()} aria-labelledby="switch-label" />
      </div>,
    );
    const el = getSwitch(host);
    const thumb = el.querySelector("span");

    expect(el.dataset.state).toBe("checked");
    expect(el.getAttribute("aria-checked")).toBe("true");
    expect(el.getAttribute("aria-labelledby")).toBe("switch-label");

    const trackClasses = el.className.split(/\s+/);
    expect(trackClasses).toEqual(expect.arrayContaining(["justify-end", "bg-brand"]));
    expect(trackClasses).not.toContain("bg-control-off");

    expect(thumb?.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["h-4", "w-4", "rounded-full", "bg-background"]),
    );
  });

  it("keeps the track and thumb visible in forced colors", () => {
    const el = getSwitch(mount(<Switch checked={false} onCheckedChange={vi.fn()} aria-label="Toggle" />));
    // The hit area starts inside the 1px edge, so it needs 3px a side to stay 24px tall.
    expect(el.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["forced-colors:border", "forced-colors:p-px", "forced-colors:after:-inset-y-[3px]"]),
    );
    expect(el.querySelector("span")?.className.split(/\s+/)).toContain("forced-colors:bg-[ButtonText]");
  });

  it("toggles on click activation", () => {
    const onCheckedChange = vi.fn();
    const host = mount(<Switch checked={false} onCheckedChange={onCheckedChange} aria-label="Toggle" />);
    act(() => getSwitch(host).click());
    expect(onCheckedChange).toHaveBeenCalledWith(true);

    onCheckedChange.mockClear();
    const hostChecked = mount(<Switch checked onCheckedChange={onCheckedChange} aria-label="Toggle" />);
    act(() => getSwitch(hostChecked).click());
    expect(onCheckedChange).toHaveBeenCalledWith(false);
  });

  it("sets native disabled and ignores clicks when disabled", () => {
    const onCheckedChange = vi.fn();
    const host = mount(<Switch checked={false} disabled onCheckedChange={onCheckedChange} aria-label="Toggle" />);
    const el = getSwitch(host);

    expect(el.disabled).toBe(true);
    expect(el.getAttribute("aria-disabled")).toBeNull();
    act(() => el.click());
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it("sets aria-disabled, preserves focus, and ignores clicks when busy", () => {
    const onCheckedChange = vi.fn();
    const host = mount(<Switch checked={false} busy onCheckedChange={onCheckedChange} aria-label="Toggle" />);
    const el = getSwitch(host);

    expect(el.disabled).toBe(false);
    expect(el.getAttribute("aria-disabled")).toBe("true");

    act(() => el.focus());
    expect(document.activeElement).toBe(el);

    act(() => el.click());
    expect(onCheckedChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(el);
  });

  it("uses full-opacity bg-control-off track and bg-elevated thumb when checked and disabled or busy", () => {
    for (const props of [{ disabled: true }, { busy: true }]) {
      const host = mount(<Switch checked {...props} onCheckedChange={vi.fn()} aria-label="Toggle" />);
      const el = getSwitch(host);
      const thumb = el.querySelector("span");

      const trackClasses = el.className.split(/\s+/);
      expect(trackClasses).toEqual(
        expect.arrayContaining([
          "justify-end",
          "bg-control-off",
          "disabled:cursor-not-allowed",
          "aria-disabled:cursor-not-allowed",
        ]),
      );
      expect(trackClasses).not.toContain("bg-brand");
      expect(trackClasses.filter((name) => /^(?:disabled|aria-disabled):opacity-/.test(name))).toEqual([]);

      const thumbClasses = thumb?.className.split(/\s+/) ?? [];
      expect(thumbClasses).toContain("bg-elevated");
      expect(thumbClasses).not.toContain("bg-background");
    }
  });

  it("keeps full-opacity bg-control-off track and bg-background thumb when unchecked and disabled", () => {
    const host = mount(<Switch checked={false} disabled onCheckedChange={vi.fn()} aria-label="Toggle" />);
    const el = getSwitch(host);
    const thumb = el.querySelector("span");

    const trackClasses = el.className.split(/\s+/);
    expect(trackClasses).toEqual(
      expect.arrayContaining(["justify-start", "bg-control-off", "disabled:cursor-not-allowed"]),
    );
    expect(thumb?.className.split(/\s+/)).toContain("bg-background");
  });
});
