import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@tellfix/shared";

import { api } from "../lib/api";
import { WidgetTargetingEditor } from "./WidgetTargetingEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Acme Web",
    key: "pk_acme_123",
    allowedOrigins: ["https://acme.example"],
    allowedApps: [],
    aiKey: false,
    emailCapture: "off",
    nameCapture: false,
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
    team: { id: "t1", name: "Acme Team", role: "owner" },
    createdAt: "2026-07-01T00:00:00.000Z",
    ...overrides,
  };
}

function setInputValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

function mountEditor(project: Project, admin = true, onChange = vi.fn()) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(<WidgetTargetingEditor project={project} admin={admin} onChange={onChange} />);
  });
  return { host, onChange };
}

describe("WidgetTargetingEditor", () => {
  it("renders a read-only summary for non-admins", () => {
    const { host } = mountEditor(
      makeProject({
        team: { id: "t1", name: "Acme Team", role: "member" },
        widgetTargeting: {
          includePaths: ["/app/**"],
          excludePaths: ["/app/billing"],
          devices: ["desktop", "tablet"],
          segments: [{ field: "plan", operator: "equals", value: "pro" }],
        },
      }),
      false,
    );

    expect(host.textContent).toContain("/app/**");
    expect(host.textContent).toContain("/app/billing");
    expect(host.textContent).toContain("Desktop, Tablet");
    expect(host.textContent).toContain("plan equals pro");
    expect(host.querySelector("input")).toBeNull();
  });

  it("validates URL patterns, tests paths inline, and saves rules via PATCH /api/projects/:id", async () => {
    const project = makeProject();
    const updateSpy = vi.spyOn(api, "updateProject").mockResolvedValue({
      ...project,
      widgetTargeting: {
        includePaths: ["/app/**"],
        excludePaths: ["/app/billing"],
        devices: ["desktop", "tablet"],
        segments: [{ field: "plan", operator: "equals", value: "pro" }],
      },
    });
    const { host, onChange } = mountEditor(project, true);

    const includeInput = host.querySelector<HTMLInputElement>("#targeting-include-input")!;
    const excludeInput = host.querySelector<HTMLInputElement>("#targeting-exclude-input")!;

    // Invalid pattern (missing leading slash) shows inline error
    act(() => {
      setInputValue(includeInput, "app/**");
    });
    const addButtons = Array.from(host.querySelectorAll("button")).filter((b) => b.textContent?.trim() === "Add");
    act(() => addButtons[0]!.click());
    expect(host.textContent).toContain("Path pattern must start with /");

    // Valid include path
    act(() => {
      setInputValue(includeInput, "/app/**");
    });
    act(() => addButtons[0]!.click());
    expect(host.textContent).toContain("/app/**");

    // Valid exclude path
    act(() => {
      setInputValue(excludeInput, "/app/billing");
    });
    act(() => addButtons[1]!.click());
    expect(host.textContent).toContain("/app/billing");

    // Uncheck Mobile
    const mobileCheckbox = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))[2]!;
    act(() => mobileCheckbox.click());

    // Add a user segment rule
    const addRuleBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Add rule"))!;
    act(() => addRuleBtn.click());

    const fieldInput = host.querySelector<HTMLInputElement>('input[aria-label="Segment field"]')!;
    const valueInput = host.querySelector<HTMLInputElement>('input[aria-label="Segment value"]')!;
    act(() => {
      setInputValue(fieldInput, "plan");
      setInputValue(valueInput, "pro");
    });

    // Inline path tester
    const testInput = host.querySelector<HTMLInputElement>("#targeting-test-path")!;
    const testBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Test")!;
    act(() => {
      setInputValue(testInput, "/app/billing");
    });
    act(() => testBtn.click());
    expect(host.textContent).toContain("Hidden:");
    expect(host.textContent).toContain("/app/billing");

    act(() => {
      setInputValue(testInput, "/app/settings");
    });
    act(() => testBtn.click());
    expect(host.textContent).toContain("Visible:");
    expect(host.textContent).toContain("/app/**");

    // Save changes
    const saveBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Save changes"))!;
    await act(async () => {
      saveBtn.click();
      await Promise.resolve();
    });

    expect(updateSpy).toHaveBeenCalledWith("p1", {
      widgetTargeting: {
        includePaths: ["/app/**"],
        excludePaths: ["/app/billing"],
        devices: ["desktop", "tablet"],
        segments: [{ field: "plan", operator: "equals", value: "pro" }],
      },
    });
    expect(onChange).toHaveBeenCalled();
  });

  it("blocks saving when all devices are unchecked", () => {
    const { host } = mountEditor(makeProject(), true);
    const checkboxes = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    act(() => {
      for (const cb of checkboxes) cb.click();
    });
    expect(host.textContent).toContain("Select at least one device type.");
    const saveBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Save changes"))!;
    expect(saveBtn.disabled).toBe(true);
  });
});
