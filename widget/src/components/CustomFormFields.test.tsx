import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WidgetFormField } from "@tellfix/shared";
import { Composer } from "./Composer.tsx";
import { FeatureComposer } from "./FeatureComposer.tsx";
import { draftStorageKey } from "../lib/draft-storage.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

function mount(node: React.ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

function setControlValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

const FIELDS: WidgetFormField[] = [
  {
    id: "fld_priority",
    label: "Priority",
    type: "select",
    options: ["Low", "Medium", "High"],
    required: true,
    appliesTo: "bug",
  },
  {
    id: "fld_use_case",
    label: "Use case",
    type: "text",
    placeholder: "Which workflow?",
    required: true,
    appliesTo: "feature",
  },
  {
    id: "fld_consent",
    label: "Allow support follow-up",
    type: "checkbox",
    required: true,
    appliesTo: "both",
  },
];

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

describe("CustomFormFields in Composer and FeatureComposer", () => {
  it("renders only bug/both fields in Composer, blocks submit when required fields are missing, and focuses first invalid field", () => {
    const onSubmit = vi.fn();
    const host = mount(
      <Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} formFields={FIELDS} />,
    );

    expect(host.textContent).toContain("Priority");
    expect(host.textContent).toContain("Allow support follow-up");
    expect(host.textContent).not.toContain("Use case");

    const select = host.querySelector<HTMLSelectElement>("select")!;
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Send"))!;

    // Submit with missing required Priority -> blocked and focused
    act(() => sendBtn.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Priority is required");
    expect(document.activeElement).toBe(select);

    // Fill Priority, leave required checkbox unchecked -> focuses checkbox
    setControlValue(select, "High");
    act(() => sendBtn.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(checkbox);

    // Check consent and submit -> passes ReportField[]
    act(() => checkbox.click());
    act(() => sendBtn.click());
    expect(onSubmit).toHaveBeenCalledWith("", null, undefined, undefined, [
      { label: "Priority", value: "High" },
      { label: "Allow support follow-up", value: "Yes" },
    ]);
  });

  it("renders only feature/both fields in FeatureComposer and submits custom answers", () => {
    const onSubmit = vi.fn();
    const host = mount(
      <FeatureComposer
        position="bottom-right"
        onScreenshot={() => {}}
        onRemoveScreenshot={() => {}}
        onCancel={() => {}}
        onSubmit={onSubmit}
        formFields={FIELDS}
      />,
    );

    expect(host.textContent).toContain("Use case");
    expect(host.textContent).toContain("Allow support follow-up");
    expect(host.textContent).not.toContain("Priority");

    const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
    const textInput = host.querySelector<HTMLInputElement>('input[type="text"]')!;
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Send idea"))!;

    setControlValue(textarea, "Add CSV export");
    act(() => sendBtn.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(textInput);

    setControlValue(textInput, "Monthly billing");
    act(() => checkbox.click());
    act(() => sendBtn.click());

    expect(onSubmit).toHaveBeenCalledWith("Add CSV export", null, undefined, undefined, undefined, [
      { label: "Use case", value: "Monthly billing" },
      { label: "Allow support follow-up", value: "Yes" },
    ]);
  });

  it("persists and restores custom field answers in sessionStorage drafts across remounts", () => {
    const scope = "pk_draft_fields";
    const first = mount(
      <Composer
        position="bottom-right"
        onCancel={() => {}}
        onSubmit={() => {}}
        formFields={FIELDS}
        draftScope={scope}
      />,
    );
    const select = first.querySelector<HTMLSelectElement>("select")!;
    const checkbox = first.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    setControlValue(select, "Medium");
    act(() => checkbox.click());

    // Unmount and remount to simulate reload
    act(() => roots.splice(0).forEach((r) => r.unmount()));
    document.body.innerHTML = "";

    const second = mount(
      <Composer
        position="bottom-right"
        onCancel={() => {}}
        onSubmit={() => {}}
        formFields={FIELDS}
        draftScope={scope}
      />,
    );
    expect(second.querySelector<HTMLSelectElement>("select")?.value).toBe("Medium");
    expect(second.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
  });

  it("treats a saved answer as empty once its dropdown option or field is gone", () => {
    const scope = "pk_draft_gone";
    window.sessionStorage.setItem(
      draftStorageKey(scope),
      JSON.stringify({
        kind: "bug",
        text: "",
        page: window.location.pathname,
        formValues: { fld_priority: "Urgent", fld_deleted: "old answer", fld_consent: true },
      }),
    );
    const onSubmit = vi.fn();
    const onDirtyChange = vi.fn();
    const composer = (formFields: WidgetFormField[]) => (
      <Composer
        position="bottom-right"
        onCancel={() => {}}
        onSubmit={onSubmit}
        onDirtyChange={onDirtyChange}
        formFields={formFields}
        draftScope={scope}
      />
    );
    const host = mount(composer(FIELDS));
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Send"))!;
    act(() => sendBtn.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Priority is required");

    act(() => roots.splice(0).forEach((r) => r.unmount()));
    onDirtyChange.mockClear();
    // the same draft with none of its answers on screen has nothing to discard
    mount(composer([{ ...FIELDS[0]!, required: false }]));
    expect(onDirtyChange).not.toHaveBeenCalledWith(true);
  });
});
