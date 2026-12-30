import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RadioGroup, RadioGroupItem } from "./radio-group";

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

function press(el: HTMLElement, key: string) {
  act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

function DemoRadioGroup({
  initial = "a",
  disabledValue,
  groupDisabled = false,
  dir,
  busy,
  manual,
  onChange,
}: {
  initial?: "a" | "b" | "c";
  disabledValue?: "a" | "b" | "c";
  groupDisabled?: boolean;
  dir?: "ltr" | "rtl";
  busy?: boolean;
  manual?: boolean;
  onChange?: (next: "a" | "b" | "c") => void;
}) {
  const [value, setValue] = useState<"a" | "b" | "c">(initial);
  return (
    <RadioGroup
      aria-label="Demo options"
      dir={dir}
      disabled={groupDisabled}
      busy={busy}
      manual={manual}
      value={value}
      onValueChange={(next) => {
        onChange?.(next);
        setValue(next);
      }}
    >
      <RadioGroupItem value="a" disabled={disabledValue === "a"}>
        Alpha
      </RadioGroupItem>
      <RadioGroupItem value="b" disabled={disabledValue === "b"}>
        Beta
      </RadioGroupItem>
      <RadioGroupItem value="c" disabled={disabledValue === "c"}>
        Gamma
      </RadioGroupItem>
    </RadioGroup>
  );
}

describe("RadioGroup", () => {
  it("uses roving tabIndex, aria-checked, and wrapping Arrow-key navigation", () => {
    const onChange = vi.fn();
    const host = mount(<DemoRadioGroup onChange={onChange} />);

    const group = host.querySelector('[role="radiogroup"]');
    expect(group?.getAttribute("aria-label")).toBe("Demo options");

    const radios = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(radios.map((r) => r.tabIndex)).toEqual([0, -1, -1]);

    // Clicking the already-checked option does not fire onValueChange
    act(() => radios[0]?.click());
    expect(onChange).not.toHaveBeenCalled();

    // ArrowRight moves selection and focus forward
    act(() => radios[0]?.focus());
    press(radios[0]!, "ArrowRight");
    expect(document.activeElement).toBe(radios[1]);
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
    expect(radios.map((r) => r.tabIndex)).toEqual([-1, 0, -1]);

    // ArrowDown moves to last item
    press(radios[1]!, "ArrowDown");
    expect(document.activeElement).toBe(radios[2]);
    expect(radios[2]?.getAttribute("aria-checked")).toBe("true");

    // ArrowRight wraps around to first item
    press(radios[2]!, "ArrowRight");
    expect(document.activeElement).toBe(radios[0]);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");

    // ArrowLeft wraps backward to last item
    press(radios[0]!, "ArrowLeft");
    expect(document.activeElement).toBe(radios[2]);
    expect(radios[2]?.getAttribute("aria-checked")).toBe("true");

    // ArrowUp moves backward to middle item
    press(radios[2]!, "ArrowUp");
    expect(document.activeElement).toBe(radios[1]);
    expect(radios[1]?.getAttribute("aria-checked")).toBe("true");
  });

  it("skips disabled options during Arrow-key navigation", () => {
    const host = mount(<DemoRadioGroup initial="a" disabledValue="b" />);
    const radios = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios[1]?.disabled).toBe(true);

    act(() => radios[0]?.focus());
    press(radios[0]!, "ArrowRight");
    expect(document.activeElement).toBe(radios[2]);
    expect(radios[2]?.getAttribute("aria-checked")).toBe("true");

    press(radios[2]!, "ArrowLeft");
    expect(document.activeElement).toBe(radios[0]);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");
  });

  it("inverts horizontal Arrow keys in RTL containers while keeping vertical arrows consistent", () => {
    const host = mount(<DemoRadioGroup initial="a" dir="rtl" />);
    const radios = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];

    act(() => radios[0]?.focus());
    // In RTL, ArrowLeft advances to the next item
    press(radios[0]!, "ArrowLeft");
    expect(document.activeElement).toBe(radios[1]);
    expect(radios[1]?.getAttribute("aria-checked")).toBe("true");

    // ArrowRight moves back to the previous item
    press(radios[1]!, "ArrowRight");
    expect(document.activeElement).toBe(radios[0]);
    expect(radios[0]?.getAttribute("aria-checked")).toBe("true");

    // ArrowDown still moves forward
    press(radios[0]!, "ArrowDown");
    expect(document.activeElement).toBe(radios[1]);
  });

  it("leaves arrow keys with a modifier to the browser", () => {
    const onChange = vi.fn();
    const host = mount(<DemoRadioGroup onChange={onChange} />);
    const radio = host.querySelector<HTMLButtonElement>('[role="radio"]')!;
    act(() => radio.focus());
    for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) {
      const e = new KeyboardEvent("keydown", { key: "ArrowLeft", [modifier]: true, bubbles: true, cancelable: true });
      act(() => {
        radio.dispatchEvent(e);
      });
      expect(e.defaultPrevented).toBe(false);
    }
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(radio);
  });

  it("moves without selecting when manual, taking the tab stop along until focus leaves", () => {
    const onChange = vi.fn();
    const host = mount(<DemoRadioGroup manual onChange={onChange} />);
    const radios = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    act(() => radios[0]?.focus());
    press(radios[0]!, "ArrowRight");
    press(radios[1]!, "ArrowRight");
    expect(document.activeElement).toBe(radios[2]);
    expect(onChange).not.toHaveBeenCalled();
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(radios.map((r) => r.tabIndex)).toEqual([-1, -1, 0]);

    act(() => radios[2]?.blur());
    expect(radios.map((r) => r.tabIndex)).toEqual([0, -1, -1]);

    act(() => radios[2]?.click());
    expect(onChange.mock.calls).toEqual([["c"]]);
  });

  it("refuses changes while busy, and stays focusable", () => {
    const onChange = vi.fn();
    const host = mount(<DemoRadioGroup busy onChange={onChange} />);
    const radios = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios.map((r) => [r.disabled, r.getAttribute("aria-disabled")])).toEqual([
      [false, "true"],
      [false, "true"],
      [false, "true"],
    ]);
    act(() => radios[1]?.click());
    act(() => radios[0]?.focus());
    press(radios[0]!, "ArrowRight");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("disables every item when the group is disabled", () => {
    const onChange = vi.fn();
    const host = mount(<DemoRadioGroup groupDisabled onChange={onChange} />);
    const radios = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios.every((r) => r.disabled)).toBe(true);
    expect(radios.every((r) => r.tabIndex === -1)).toBe(true);
    act(() => radios[1]?.click());
    expect(onChange).not.toHaveBeenCalled();
  });

  it("defines state-scoped pressed states without overriding checked brand surfaces", () => {
    const host = mount(
      <RadioGroup aria-label="Plan" value="pro" onValueChange={() => {}}>
        <RadioGroupItem value="pro" className="data-[state=checked]:bg-brand data-[state=checked]:text-on-brand">
          Pro
        </RadioGroupItem>
        <RadioGroupItem value="free" className="data-[state=checked]:bg-brand data-[state=checked]:text-on-brand">
          Free
        </RadioGroupItem>
      </RadioGroup>,
    );

    const radios = [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(radios).toHaveLength(2);
    for (const radio of radios) {
      const classes = radio.className.split(/\s+/);
      expect(classes).toEqual(
        expect.arrayContaining([
          "enabled:not-aria-disabled:data-[state=unchecked]:active:bg-interactive-hover",
          "enabled:not-aria-disabled:data-[state=checked]:active:opacity-80",
          "data-[state=checked]:bg-brand",
        ]),
      );
      expect(classes.filter((name) => name.startsWith("active:bg-"))).toEqual([]);
    }
  });
});
