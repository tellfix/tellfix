import type { Project } from "@tellfix/shared";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../lib/api";
import { WidgetBrandingEditor } from "./WidgetBrandingEditor";

const updateProjectMock = vi.spyOn(api, "updateProject");
const uploadProjectLogoMock = vi.spyOn(api, "uploadProjectLogo");
const deleteProjectLogoMock = vi.spyOn(api, "deleteProjectLogo");

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "proj_brand",
    name: "Acme Web",
    key: "pk_brand",
    allowedOrigins: [],
    allowedApps: [],
    aiKey: false,
    emailCapture: "off",
    nameCapture: false,
    widgetBranding: "white-label",
    widgetBrand: null,
    widgetColor: null,
    widgetLauncherStyle: "circle",
    widgetLauncherLabel: null,
    widgetLogoUrl: null,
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
    createdAt: "2026-01-01T00:00:00Z",
    team: { id: "team_1", name: "Acme", role: "owner" },
    ...overrides,
  };
}

let mounted: Array<{ root: Root; host: HTMLElement }> = [];

function mount(node: React.ReactNode): HTMLElement {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(node));
  mounted.push({ root, host });
  return host;
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

afterEach(() => {
  for (const m of mounted) {
    act(() => m.root.unmount());
    m.host.remove();
  }
  mounted = [];
  updateProjectMock.mockReset();
  uploadProjectLogoMock.mockReset();
  deleteProjectLogoMock.mockReset();
});

describe("WidgetBrandingEditor visual branding", () => {
  it("picks preset swatch, selects pill style, sets label, updates live preview, and saves", async () => {
    const project = makeProject();
    const onChange = vi.fn();
    updateProjectMock.mockImplementation(async (_id, patch) => ({ ...project, ...patch }) as Project);

    const host = mount(<WidgetBrandingEditor project={project} admin onChange={onChange} />);

    // Pick Indigo preset swatch
    const indigoSwatch = host.querySelector<HTMLButtonElement>('button[aria-label="Use Indigo (#4F46E5)"]')!;
    act(() => indigoSwatch.click());

    // Select Pill launcher style
    const pillRadio = [...host.querySelectorAll<HTMLButtonElement>('button[role="radio"]')].find(
      (b) => b.textContent === "Pill",
    )!;
    act(() => pillRadio.click());

    // Enter launcher label
    const labelInput = [...host.querySelectorAll<HTMLInputElement>("input")].find((el) => el.maxLength === 24)!;
    setInputValue(labelInput, "Send feedback");
    expect(host.textContent).toContain("13/24");

    // Verify live preview reflects color, shape, and label
    const previewLauncher = host.querySelector<HTMLElement>('[data-testid="branding-preview-launcher"]')!;
    expect(previewLauncher.getAttribute("data-shape")).toBe("pill");
    expect(previewLauncher.textContent).toContain("Send feedback");
    expect(previewLauncher.style.backgroundColor).toBe("rgb(79, 70, 229)");

    // Toggle preview to Dark theme
    const darkBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Dark")!;
    act(() => darkBtn.click());
    expect(darkBtn.getAttribute("aria-pressed")).toBe("true");

    // Save branding
    const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await act(async () => submit.click());

    expect(updateProjectMock).toHaveBeenCalledWith("proj_brand", {
      widgetColor: "#4F46E5",
      widgetLauncherStyle: "pill",
      widgetLauncherLabel: "Send feedback",
    });
    expect(onChange).toHaveBeenCalledWith({
      id: "proj_brand",
      widgetColor: "#4F46E5",
      widgetLauncherStyle: "pill",
      widgetLauncherLabel: "Send feedback",
    });
  });

  it("validates 6-digit hex color before saving", () => {
    const host = mount(<WidgetBrandingEditor project={makeProject()} admin onChange={vi.fn()} />);
    const hexInput = [...host.querySelectorAll<HTMLInputElement>("input")].find((el) => el.maxLength === 7)!;
    setInputValue(hexInput, "#123");
    expect(host.textContent).toContain("Enter a 6-digit hex color like #4F46E5.");
    expect(host.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
  });

  it("uploads and removes company logo and rejects oversized files", async () => {
    const project = makeProject();
    const onChange = vi.fn();
    uploadProjectLogoMock.mockResolvedValue({
      ...project,
      widgetLogoUrl: "https://api.example/f/logo-token",
    });
    deleteProjectLogoMock.mockResolvedValue({
      ...project,
      widgetLogoUrl: null,
    });

    const host = mount(<WidgetBrandingEditor project={project} admin onChange={onChange} />);
    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')!;

    // Reject oversized file (> 256 KB)
    const huge = new File([new Uint8Array(256 * 1024 + 1)], "huge.png", { type: "image/png" });
    Object.defineProperty(fileInput, "files", { value: [huge], configurable: true });
    await act(async () => {
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(uploadProjectLogoMock).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Logo must be 256 KB or smaller.");

    // Upload valid SVG
    const svg = new File(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], "acme-mark.svg", {
      type: "image/svg+xml",
    });
    Object.defineProperty(fileInput, "files", { value: [svg], configurable: true });
    await act(async () => {
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(uploadProjectLogoMock).toHaveBeenCalledWith("proj_brand", svg);
    expect(host.textContent).toContain("acme-mark.svg");
    expect(host.querySelector('img[src="https://api.example/f/logo-token"]')).not.toBeNull();

    // Remove logo
    const removeBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Remove")!;
    await act(async () => removeBtn.click());
    expect(deleteProjectLogoMock).toHaveBeenCalledWith("proj_brand");
    expect(host.querySelector('img[src="https://api.example/f/logo-token"]')).toBeNull();
  });

  it("shows a logo error by the logo, not as the brand name's", async () => {
    const host = mount(
      <WidgetBrandingEditor project={makeProject({ widgetBrand: "Acme" })} admin onChange={vi.fn()} />,
    );
    uploadProjectLogoMock.mockRejectedValue(new Error("Logo must be a valid PNG, WebP, or SVG image."));
    const fileInput = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(fileInput, "files", {
      value: [new File(["nope"], "mark.svg", { type: "image/svg+xml" })],
      configurable: true,
    });
    await act(async () => {
      fileInput.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(host.textContent).toContain("Logo must be a valid PNG, WebP, or SVG image.");
    expect(host.querySelector('input[maxlength="60"]')!.getAttribute("aria-invalid")).not.toBe("true");
  });

  it("resets visual branding to default and deletes any uploaded logo", async () => {
    const project = makeProject({
      widgetColor: "#2563EB",
      widgetLauncherStyle: "tab",
      widgetLauncherLabel: "Help",
      widgetLogoUrl: "https://api.example/f/logo-token",
    });
    const onChange = vi.fn();
    deleteProjectLogoMock.mockResolvedValue({ ...project, widgetLogoUrl: null });
    updateProjectMock.mockResolvedValue({
      ...project,
      widgetColor: null,
      widgetLauncherStyle: "circle",
      widgetLauncherLabel: null,
      widgetLogoUrl: null,
    });

    const host = mount(<WidgetBrandingEditor project={project} admin onChange={onChange} />);
    const resetBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Reset to default",
    )!;
    await act(async () => resetBtn.click());

    expect(deleteProjectLogoMock).toHaveBeenCalledWith("proj_brand");
    expect(updateProjectMock).toHaveBeenCalledWith("proj_brand", {
      widgetColor: null,
      widgetLauncherStyle: "circle",
      widgetLauncherLabel: null,
    });
  });

  it("renders a read-only summary for non-admin team members", () => {
    const project = makeProject({
      widgetColor: "#059669",
      widgetLauncherStyle: "pill",
      widgetLauncherLabel: "Bugs",
      widgetLogoUrl: "https://api.example/f/logo-token",
    });
    const host = mount(<WidgetBrandingEditor project={project} admin={false} onChange={vi.fn()} />);
    expect(host.querySelector("form")).toBeNull();
    expect(host.querySelector('input[type="file"]')).toBeNull();
    expect(host.textContent).toContain("#059669");
    expect(host.textContent).toContain("Pill");
    expect(host.textContent).toContain("Bugs");
    expect(host.textContent).toContain("Uploaded");
    expect(host.textContent).toContain("Team admins can change widget branding.");
  });
});
