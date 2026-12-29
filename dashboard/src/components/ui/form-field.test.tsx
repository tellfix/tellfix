import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FormField } from "./form-field";
import { Input } from "./input";
import { Select } from "./select";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  document.body.innerHTML = "";
});

function mount() {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  return { host, root };
}

describe("FormField", () => {
  it("links <label htmlFor> to the control id and omits aria-invalid/aria-describedby when valid", () => {
    const { host, root } = mount();

    act(() => {
      root.render(<FormField label="Project name">{(control) => <Input {...control} />}</FormField>);
    });

    const label = host.querySelector("label");
    const input = host.querySelector("input");
    expect(label).not.toBeNull();
    expect(input).not.toBeNull();
    expect(label?.textContent).toBe("Project name");
    expect(label?.className).not.toContain("sr-only");
    expect(label?.htmlFor).toBeTruthy();
    expect(label?.htmlFor).toBe(input?.id);
    expect(input?.hasAttribute("aria-invalid")).toBe(false);
    expect(input?.hasAttribute("aria-describedby")).toBe(false);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("hides the label visually with sr-only when hideLabel is true", () => {
    const { host, root } = mount();

    act(() => {
      root.render(
        <FormField label="Team name" hideLabel>
          {(control) => <Input {...control} />}
        </FormField>,
      );
    });

    const label = host.querySelector("label");
    const input = host.querySelector("input");
    expect(label?.className).toContain("sr-only");
    expect(label?.htmlFor).toBe(input?.id);
  });

  it("toggles aria-invalid and links aria-describedby to the role=alert error element", () => {
    const { host, root } = mount();

    act(() => {
      root.render(
        <FormField label="Allowed domain" error={null}>
          {(control) => <Input {...control} />}
        </FormField>,
      );
    });

    const input = host.querySelector("input");
    expect(input?.getAttribute("aria-invalid")).toBeNull();
    expect(input?.getAttribute("aria-describedby")).toBeNull();

    act(() => {
      root.render(
        <FormField label="Allowed domain" error="Enter a valid domain">
          {(control) => <Input {...control} />}
        </FormField>,
      );
    });

    const alert = host.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toBe("Enter a valid domain");
    expect(alert?.id).toBeTruthy();
    expect(input?.getAttribute("aria-invalid")).toBe("true");
    expect(input?.getAttribute("aria-describedby")).toBe(alert?.id);
  });

  it("includes both hint and error ids in aria-describedby when both are present", () => {
    const { host, root } = mount();

    act(() => {
      root.render(
        <FormField label="Domain" hint="Example: myapp.com" error="Invalid domain">
          {(control) => <Input {...control} />}
        </FormField>,
      );
    });

    const input = host.querySelector("input");
    const paragraphs = [...host.querySelectorAll("p")];
    const hintEl = paragraphs.find((p) => p.textContent === "Example: myapp.com");
    const errorEl = host.querySelector('[role="alert"]');

    expect(hintEl?.id).toBeTruthy();
    expect(errorEl?.id).toBeTruthy();
    expect(input?.getAttribute("aria-describedby")).toBe(`${hintEl?.id} ${errorEl?.id}`);
  });

  it("wires id, aria-labelledby, aria-describedby, and aria-invalid onto Select", () => {
    const { host, root } = mount();

    act(() => {
      root.render(
        <FormField label="Role" error="Role is required">
          {(control, ids) => (
            <Select
              {...control}
              aria-labelledby={ids.labelId}
              value="member"
              onValueChange={vi.fn()}
              options={[
                { value: "member", label: "Member" },
                { value: "admin", label: "Admin" },
              ]}
            />
          )}
        </FormField>,
      );
    });

    const label = host.querySelector("label");
    const trigger = host.querySelector<HTMLButtonElement>('button[role="combobox"]');
    const alert = host.querySelector('[role="alert"]');

    expect(label?.htmlFor).toBe(trigger?.id);
    expect(trigger?.getAttribute("aria-labelledby")).toBe(label?.id);
    expect(trigger?.getAttribute("aria-describedby")).toBe(alert?.id);
    expect(trigger?.getAttribute("aria-invalid")).toBe("true");
  });

  it("renders label and hint beside the control in inline layout while keeping aria-describedby and error wiring", () => {
    const { host, root } = mount();

    act(() => {
      root.render(
        <FormField
          id="voter-email"
          layout="inline"
          label="Get notified"
          hint="Optional email for shipping updates"
          error={null}
        >
          {(control) => <Input {...control} type="email" autoComplete="email" />}
        </FormField>,
      );
    });

    const row = host.querySelector(".sm\\:flex-row");
    const label = host.querySelector("label");
    const hint = host.querySelector("#voter-email-hint");
    const input = host.querySelector<HTMLInputElement>("#voter-email");

    expect(row).not.toBeNull();
    expect(label?.htmlFor).toBe("voter-email");
    expect(label?.parentElement).toBe(hint?.parentElement);
    expect(row?.contains(label)).toBe(true);
    expect(row?.contains(input)).toBe(true);
    expect(input?.getAttribute("aria-describedby")).toBe("voter-email-hint");
    expect(input?.hasAttribute("aria-invalid")).toBe(false);
    expect(host.querySelector('[role="alert"]')).toBeNull();

    act(() => {
      root.render(
        <FormField
          id="voter-email"
          layout="inline"
          label="Get notified"
          hint="Optional email for shipping updates"
          error="Enter a valid email address"
        >
          {(control) => <Input {...control} type="email" autoComplete="email" />}
        </FormField>,
      );
    });

    const alert = host.querySelector('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.id).toBe("voter-email-error");
    expect(alert?.textContent).toBe("Enter a valid email address");
    expect(row?.contains(alert)).toBe(false);
    expect(input?.getAttribute("aria-invalid")).toBe("true");
    expect(input?.getAttribute("aria-describedby")).toBe("voter-email-hint voter-email-error");
  });

  it("sets aria-invalid without rendering a StatusBanner when invalid is true without error", () => {
    const { host, root } = mount();

    act(() => {
      root.render(
        <FormField label="Max uses" invalid>
          {(control) => <Input {...control} />}
        </FormField>,
      );
    });

    const input = host.querySelector("input");
    expect(input?.getAttribute("aria-invalid")).toBe("true");
    expect(input?.hasAttribute("aria-describedby")).toBe(false);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it("wires external describedBy alone and merges it with hint and error ids while ignoring blank values", () => {
    const { host, root } = mount();

    act(() => {
      root.render(
        <FormField id="token-name" label="Token name" invalid describedBy="shared-form-error">
          {(control) => <Input {...control} />}
        </FormField>,
      );
    });

    const input = host.querySelector<HTMLInputElement>("#token-name");
    expect(input?.getAttribute("aria-invalid")).toBe("true");
    expect(input?.getAttribute("aria-describedby")).toBe("shared-form-error");
    expect(host.querySelector('[role="alert"]')).toBeNull();

    act(() => {
      root.render(
        <FormField
          id="token-name"
          label="Token name"
          hint="Used for CI"
          error="Name required"
          describedBy="  shared-form-error  "
        >
          {(control) => <Input {...control} />}
        </FormField>,
      );
    });

    expect(input?.getAttribute("aria-describedby")).toBe("token-name-hint token-name-error shared-form-error");

    act(() => {
      root.render(
        <FormField id="token-name" label="Token name" describedBy="   ">
          {(control) => <Input {...control} />}
        </FormField>,
      );
    });

    expect(input?.hasAttribute("aria-invalid")).toBe(false);
    expect(input?.hasAttribute("aria-describedby")).toBe(false);
  });
});
