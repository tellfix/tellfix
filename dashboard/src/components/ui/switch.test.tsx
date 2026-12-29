import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Switch, SwitchRow } from "./switch";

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

  it("keeps the on track while disabled or busy, dimmed, so on and off still look different", () => {
    for (const props of [{ disabled: true }, { busy: true }]) {
      const trackOf = (checked: boolean) =>
        getSwitch(
          mount(<Switch checked={checked} {...props} onCheckedChange={vi.fn()} aria-label="Toggle" />),
        ).className.split(/\s+/);
      const dimmed = [
        "disabled:cursor-not-allowed",
        "disabled:opacity-60",
        "aria-disabled:cursor-not-allowed",
        "aria-disabled:opacity-60",
      ];
      const on = trackOf(true);
      expect(on).toEqual(expect.arrayContaining(["justify-end", "bg-brand", ...dimmed]));
      expect(on).not.toContain("bg-control-off");
      const off = trackOf(false);
      expect(off).toEqual(expect.arrayContaining(["justify-start", "bg-control-off", ...dimmed]));
      expect(off).not.toContain("bg-brand");
    }
  });
});

describe("SwitchRow", () => {
  it("links aria-labelledby to the visible label and aria-describedby to the description by default", () => {
    const onCheckedChange = vi.fn();
    const host = mount(
      <SwitchRow
        label="Enable public voting portal"
        description="Publish a guest-accessible roadmap and upvote board for features you mark public."
        checked={false}
        onCheckedChange={onCheckedChange}
      />,
    );

    const row = host.querySelector<HTMLDivElement>('[data-slot="switch-row"]');
    const el = getSwitch(host);
    const labelId = el.getAttribute("aria-labelledby");
    const descriptionId = el.getAttribute("aria-describedby");

    expect(labelId).toBeTruthy();
    expect(descriptionId).toBeTruthy();
    expect(el.getAttribute("aria-label")).toBeNull();

    const labelEl = document.getElementById(labelId!);
    const descriptionEl = document.getElementById(descriptionId!);
    expect(labelEl?.textContent).toBe("Enable public voting portal");
    expect(descriptionEl?.textContent).toBe(
      "Publish a guest-accessible roadmap and upvote board for features you mark public.",
    );

    expect(row?.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["flex", "items-center", "justify-between", "gap-4"]),
    );
    expect(labelEl?.className.split(/\s+/)).toEqual(expect.arrayContaining(["text-sm", "text-emphasis"]));
    expect(descriptionEl?.className.split(/\s+/)).toEqual(expect.arrayContaining(["mt-0.5", "text-xs", "text-muted"]));

    act(() => el.click());
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });

  it("supports compact density for popover layouts", () => {
    const host = mount(
      <SwitchRow
        density="compact"
        label="Include reporter details"
        description="Their identity, custom fields, and request headers and bodies. Hidden by default."
        checked
        onCheckedChange={vi.fn()}
      />,
    );

    const row = host.querySelector<HTMLDivElement>('[data-slot="switch-row"]');
    const el = getSwitch(host);
    const labelEl = document.getElementById(el.getAttribute("aria-labelledby") ?? "");
    const descriptionEl = document.getElementById(el.getAttribute("aria-describedby") ?? "");

    expect(row?.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["flex", "items-start", "justify-between", "gap-3"]),
    );
    expect(labelEl?.className.split(/\s+/)).toEqual(expect.arrayContaining(["text-xs", "text-emphasis"]));
    expect(labelEl?.className.split(/\s+/)).not.toContain("text-sm");
    expect(descriptionEl?.className.split(/\s+/)).toEqual(expect.arrayContaining(["text-xs", "text-muted"]));
    expect(descriptionEl?.className.split(/\s+/)).not.toContain("mt-0.5");
  });

  it("omits description element and aria-describedby when description is omitted or empty", () => {
    for (const description of [undefined, ""]) {
      const host = mount(
        <SwitchRow label="Send receipt email" description={description} checked={false} onCheckedChange={vi.fn()} />,
      );
      const el = getSwitch(host);
      expect(el.getAttribute("aria-labelledby")).toBeTruthy();
      expect(el.hasAttribute("aria-describedby")).toBe(false);
      expect(host.querySelectorAll("p")).toHaveLength(1);
    }
  });

  it("generates unique label and description IDs across multiple SwitchRow instances", () => {
    const host = mount(
      <div>
        <SwitchRow label="First toggle" description="First description" checked={false} onCheckedChange={vi.fn()} />
        <SwitchRow label="Second toggle" description="Second description" checked onCheckedChange={vi.fn()} />
      </div>,
    );

    const switches = [...host.querySelectorAll<HTMLButtonElement>('button[role="switch"]')];
    expect(switches).toHaveLength(2);
    const ids = switches.flatMap((s) => [s.getAttribute("aria-labelledby"), s.getAttribute("aria-describedby")]);
    expect(new Set(ids).size).toBe(4);
  });

  it("forwards disabled and busy (preserving focus) to the underlying Switch", () => {
    const onCheckedChange = vi.fn();
    const disabledHost = mount(
      <SwitchRow
        label="Disabled toggle"
        description="Cannot be changed."
        checked={false}
        disabled
        onCheckedChange={onCheckedChange}
      />,
    );
    const disabledEl = getSwitch(disabledHost);
    expect(disabledEl.disabled).toBe(true);
    expect(disabledEl.getAttribute("aria-disabled")).toBeNull();
    act(() => disabledEl.click());
    expect(onCheckedChange).not.toHaveBeenCalled();

    const busyHost = mount(
      <SwitchRow
        label="Busy toggle"
        description="Saving in progress."
        checked={false}
        busy
        onCheckedChange={onCheckedChange}
      />,
    );
    const busyEl = getSwitch(busyHost);
    expect(busyEl.disabled).toBe(false);
    expect(busyEl.getAttribute("aria-disabled")).toBe("true");
    act(() => busyEl.focus());
    expect(document.activeElement).toBe(busyEl);
    act(() => busyEl.click());
    expect(onCheckedChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(busyEl);
  });
});
