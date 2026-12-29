import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project, WidgetFormField } from "@tellfix/shared";

const updateProjectMock = vi.fn();

vi.mock("../lib/api", () => ({
  api: {
    updateProject: (...args: unknown[]) => updateProjectMock(...args),
  },
  isAuthRedirect: () => false,
}));

import { WidgetFormFieldsEditor } from "./WidgetFormFieldsEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

function mount(node: React.ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

function makeProject(over: Partial<Project> = {}): Project {
  return {
    id: "proj_1",
    name: "Acme Web",
    key: "pk_live_1",
    allowedOrigins: [],
    allowedApps: [],
    aiKey: false,
    emailCapture: "off",
    nameCapture: false,
    widgetFormFields: [],
    sendReceiptEmail: false,
    sendResolutionEmail: false,
    replyToEmail: null,
    showFixedNotice: false,
    resolutionMessage: null,
    teamAlertEmails: [],
    portalEnabled: false,
    portalSlug: null,
    portalShowDeclined: false,
    portalAllowSubmissions: false,
    portalAllowComments: false,
    team: { id: "team_1", name: "Core", role: "owner" },
    createdAt: "2026-01-01T00:00:00Z",
    ...over,
  };
}

function setControlValue(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  updateProjectMock.mockReset();
});

describe("WidgetFormFieldsEditor", () => {
  it("renders read-only summary for non-admin project members", () => {
    const fields: WidgetFormField[] = [
      {
        id: "fld_1",
        label: "Priority",
        type: "select",
        options: ["Low", "High"],
        required: true,
        appliesTo: "bug",
      },
    ];
    const host = mount(
      <WidgetFormFieldsEditor project={makeProject({ widgetFormFields: fields })} admin={false} onChange={vi.fn()} />,
    );
    expect(host.textContent).toContain("Priority");
    expect(host.textContent).toContain("Dropdown (Low, High)");
    expect(host.textContent).toContain("Bugs");
    expect(host.textContent).toContain("Required");
    expect(host.querySelector("button")).toBeNull();
  });

  it("lets admins add, edit, toggle required, reorder, and save custom fields", async () => {
    const existing: WidgetFormField[] = [
      {
        id: "fld_1",
        label: "Priority",
        type: "select",
        options: ["Low", "High"],
        required: true,
        appliesTo: "bug",
      },
    ];
    const project = makeProject({ widgetFormFields: existing });
    const onChange = vi.fn();
    updateProjectMock.mockImplementation(async (_id: string, patch: Partial<Project>) => ({
      ...project,
      ...patch,
    }));

    const host = mount(<WidgetFormFieldsEditor project={project} admin onChange={onChange} />);

    // Add a second field
    const addBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Add field"))!;
    act(() => addBtn.click());

    // Fill label, change type to checkbox via Radix Select, toggle required
    const labelInput = host.querySelector<HTMLInputElement>('input[placeholder="e.g. Priority"]')!;
    setControlValue(labelInput, "Allow support follow-up");

    const typeTrigger = host.querySelector<HTMLButtonElement>('button[id^="field-type-"]')!;
    act(() => {
      typeTrigger.focus();
      typeTrigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const checkboxOption = Array.from(document.body.querySelectorAll<HTMLElement>('[role="option"]')).find((el) =>
      el.textContent?.includes("Checkbox"),
    )!;
    act(() => checkboxOption.click());

    // Reorder: move the new field up to index 0
    const moveUpBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Move Allow support follow-up up"]')!;
    act(() => moveUpBtn.click());

    // Save changes
    const saveBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Save changes"))!;
    await act(async () => saveBtn.click());

    expect(updateProjectMock).toHaveBeenCalledTimes(1);
    const [calledId, calledPatch] = updateProjectMock.mock.calls[0] as [
      string,
      { widgetFormFields: WidgetFormField[] },
    ];
    expect(calledId).toBe("proj_1");
    expect(calledPatch.widgetFormFields).toHaveLength(2);
    expect(calledPatch.widgetFormFields[0]).toMatchObject({
      label: "Allow support follow-up",
      type: "checkbox",
      required: false,
      appliesTo: "both",
    });
    expect(calledPatch.widgetFormFields[1]).toEqual(existing[0]);
    // only what this save changed, so it can't undo another setting's save
    expect(onChange).toHaveBeenCalledExactlyOnceWith({ id: "proj_1", widgetFormFields: calledPatch.widgetFormFields });
  });

  const PRIORITY: WidgetFormField = {
    id: "fld_1",
    label: "Priority",
    type: "select",
    options: ["Low", "High"],
    required: true,
    appliesTo: "bug",
  };
  const TIER: WidgetFormField = { id: "fld_2", label: "Tier", type: "text", required: false, appliesTo: "both" };

  function mountEditor(fields: WidgetFormField[]) {
    const project = makeProject({ widgetFormFields: fields });
    updateProjectMock.mockImplementation(async (_id: string, patch: Partial<Project>) => ({ ...project, ...patch }));
    const host = mount(<WidgetFormFieldsEditor project={project} admin onChange={vi.fn()} />);
    const button = (name: string) =>
      Array.from(host.querySelectorAll("button")).find(
        (b) => b.getAttribute("aria-label") === name || b.textContent?.trim() === name,
      )!;
    const press = (name: string) =>
      act(async () => {
        button(name).focus();
        button(name).click();
      });
    return { host, button, press };
  }

  it("saves a dropdown option that was typed but not added", async () => {
    const { host, press } = mountEditor([PRIORITY]);
    await press("Edit Priority");
    setControlValue(host.querySelector<HTMLInputElement>('input[id^="field-option-input-"]')!, "Medium, High, Urgent");
    await press("Save changes");
    expect(updateProjectMock).toHaveBeenCalledExactlyOnceWith("proj_1", {
      widgetFormFields: [{ ...PRIORITY, options: ["Low", "High", "Medium", "Urgent"] }],
    });
  });

  it("keeps a typed option when the field is closed with Done", async () => {
    const { host, press } = mountEditor([PRIORITY]);
    await press("Edit Priority");
    setControlValue(host.querySelector<HTMLInputElement>('input[id^="field-option-input-"]')!, "Medium");
    await press("Done");
    expect(host.textContent).toContain("Dropdown (Low, High, Medium)");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Edit Priority");
  });

  it("refuses two fields with one label on the same form, and allows them on different forms", async () => {
    const clash = mountEditor([PRIORITY, TIER]);
    await clash.press("Edit Tier");
    setControlValue(clash.host.querySelector<HTMLInputElement>('input[id^="field-label-"]')!, " priority");
    await clash.press("Save changes");
    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(clash.host.querySelector('[role="alert"]')?.textContent).toBe(
      'Two fields are called "priority". Give each its own label.',
    );

    const apart = mountEditor([PRIORITY, { ...TIER, appliesTo: "feature" }]);
    await apart.press("Edit Tier");
    setControlValue(apart.host.querySelector<HTMLInputElement>('input[id^="field-label-"]')!, "Priority");
    await apart.press("Save changes");
    expect(updateProjectMock).toHaveBeenCalledTimes(1);
  });

  it("keeps focus in the list when a field is added, moved or removed", async () => {
    const { button, press } = mountEditor([PRIORITY, TIER]);
    const focused = () => document.activeElement?.getAttribute("aria-label");
    await press("Move Priority down");
    expect(focused()).toBe("Move Priority down");
    // at the bottom now: it keeps the focus and does nothing
    expect(button("Move Priority down").getAttribute("aria-disabled")).toBe("true");
    await press("Remove Tier");
    expect(focused()).toBe("Edit Priority");
    await press("Remove Priority");
    expect(document.activeElement).toBe(button("Add field"));
    await press("Add field");
    expect(document.activeElement?.id).toMatch(/^field-label-/);
  });

  it("ignores changes while a save is under way, without dropping focus", async () => {
    const { host, button, press } = mountEditor([PRIORITY, TIER]);
    let finish = () => {};
    updateProjectMock.mockImplementation(
      (_id: string, patch: Partial<Project>) =>
        new Promise((resolve) => {
          finish = () => resolve({ ...makeProject(), ...patch });
        }),
    );
    await press("Require Tier");
    await press("Save changes");
    expect(document.activeElement).toBe(button("Saving…"));
    await press("Remove Tier");
    await press("Require Priority");
    await press("Saving…");
    expect(updateProjectMock).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(host.querySelectorAll("li")).toHaveLength(2);
    expect(button("Require Priority").getAttribute("aria-checked")).toBe("true");
  });
});
