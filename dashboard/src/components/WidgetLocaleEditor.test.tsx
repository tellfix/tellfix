import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@tellfix/shared";

const updateProjectMock = vi.fn();

vi.mock("../lib/api", () => ({
  api: {
    updateProject: (...args: unknown[]) => updateProjectMock(...args),
  },
  isAuthRedirect: () => false,
}));

import type { ProjectChange } from "../lib/useProject";
import { WidgetLocaleEditor } from "./WidgetLocaleEditor";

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
    name: "Acme App",
    key: "pk_live_1",
    allowedOrigins: [],
    allowedApps: [],
    aiKey: false,
    emailCapture: "optional",
    nameCapture: false,
    sendReceiptEmail: true,
    sendResolutionEmail: true,
    replyToEmail: null,
    showFixedNotice: false,
    resolutionMessage: null,
    teamAlertEmails: [],
    portalEnabled: false,
    portalSlug: null,
    portalShowDeclined: false,
    portalAllowSubmissions: false,
    portalAllowComments: false,
    widgetLocale: "en",
    widgetCopy: {},
    team: { id: "team_1", name: "Core", role: "owner" },
    createdAt: "2026-01-01T00:00:00Z",
    ...over,
  };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

function LiveLocaleEditor({ initial, onChange }: { initial: Project; onChange?: (changed: ProjectChange) => void }) {
  const [project, setProject] = useState(initial);
  return (
    <WidgetLocaleEditor
      project={project}
      admin
      onChange={(changed) => {
        onChange?.(changed);
        setProject((current) => ({ ...current, ...changed }));
      }}
    />
  );
}

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  updateProjectMock.mockReset();
});

describe("WidgetLocaleEditor", () => {
  it("renders live preview for the saved locale and updates preview as copy overrides are edited", async () => {
    updateProjectMock.mockResolvedValueOnce(
      makeProject({
        widgetLocale: "es",
        widgetCopy: {
          panelTitle: "Reportar problema",
          screenshotLabel: "Capturar",
          submitLabel: "Mandar",
          confirmationMessage: "¡Listo!",
        },
      }),
    );

    const onChange = vi.fn();
    const host = mount(<LiveLocaleEditor initial={makeProject({ widgetLocale: "es" })} onChange={onChange} />);

    const preview = host.querySelector('[aria-label="Widget preview"]') as HTMLElement;
    expect(preview.textContent).toContain("Enviar comentarios");
    expect(preview.textContent).toContain("Captura de pantalla");
    expect(preview.textContent).toContain("¡Gracias! Comentarios enviados.");

    const inputs = host.querySelectorAll("input");
    expect(inputs).toHaveLength(4);
    setInputValue(inputs[0]!, "Reportar problema");
    setInputValue(inputs[1]!, "Capturar");
    setInputValue(inputs[2]!, "Mandar");
    setInputValue(inputs[3]!, "¡Listo!");

    expect(preview.textContent).toContain("Reportar problema");
    expect(preview.textContent).toContain("Capturar");
    expect(preview.textContent).toContain("Mandar");
    expect(preview.textContent).toContain("¡Listo!");

    const form = host.querySelector("form") as HTMLFormElement;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(updateProjectMock).toHaveBeenCalledWith("proj_1", {
      widgetLocale: "es",
      widgetCopy: {
        panelTitle: "Reportar problema",
        screenshotLabel: "Capturar",
        submitLabel: "Mandar",
        confirmationMessage: "¡Listo!",
      },
    });
    expect(onChange).toHaveBeenCalled();
  });

  it("resets locale and overrides to defaults and falls back when a field is cleared", () => {
    const host = mount(
      <LiveLocaleEditor
        initial={makeProject({
          widgetLocale: "fr",
          widgetCopy: { panelTitle: "Aide", submitLabel: "Go" },
        })}
      />,
    );

    const preview = host.querySelector('[aria-label="Widget preview"]') as HTMLElement;
    expect(preview.textContent).toContain("Aide");

    // Clearing a single override falls back to the active locale's default
    const panelTitleInput = host.querySelectorAll("input")[0]!;
    setInputValue(panelTitleInput, "");
    expect(preview.textContent).toContain("Envoyer un retour");

    // Reset to defaults restores English defaults
    const resetBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Reset to defaults"));
    expect(resetBtn).toBeTruthy();
    act(() => resetBtn?.click());
    expect(preview.textContent).toContain("Send feedback");
    expect(preview.textContent).toContain("Thanks! Feedback sent.");
  });

  it("shows read-only controls and admin notice for non-admin members", () => {
    const host = mount(
      <WidgetLocaleEditor
        project={makeProject({ widgetLocale: "de", widgetBrand: "Acme" })}
        admin={false}
        onChange={vi.fn()}
      />,
    );

    expect(host.textContent).toContain("Team admins can change widget language and copy.");
    expect(host.querySelector('button[type="submit"]')).toBeNull();
    const inputs = host.querySelectorAll("input");
    for (const input of inputs) {
      expect(input.disabled).toBe(true);
    }
    const preview = host.querySelector('[aria-label="Widget preview"]') as HTMLElement;
    expect(preview.textContent).toContain("Feedback senden");
    expect(preview.textContent).toContain("Acme");
  });
});
