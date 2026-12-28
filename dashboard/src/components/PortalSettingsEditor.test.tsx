import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@tellfix/shared";

import { api } from "../lib/api";
import { PortalSettingsEditor } from "./PortalSettingsEditor";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function getSwitchByLabel(host: HTMLElement, label: string): HTMLButtonElement | null {
  return (
    [...host.querySelectorAll<HTMLButtonElement>('button[role="switch"]')].find((el) => {
      const labelId = el.getAttribute("aria-labelledby");
      return labelId ? document.getElementById(labelId)?.textContent === label : false;
    }) ?? null
  );
}

function mount(name: string, admin = true) {
  const project = {
    id: "p1",
    name,
    portalEnabled: false,
    portalSlug: null,
    portalShowDeclined: false,
    portalAllowSubmissions: false,
    portalAllowComments: false,
  } as Project;
  const save = vi.spyOn(api, "updateProject").mockResolvedValue({ ...project, portalEnabled: true });
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root?.render(<PortalSettingsEditor project={project} admin={admin} onChange={() => {}} />));
  const enable = () => act(async () => getSwitchByLabel(host, "Enable public voting portal")?.click());
  const type = (value: string) =>
    act(() => {
      const input = host.querySelector("input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
  return { host, save, enable, type };
}

// The same bounds as the backend's (backend/test/portal.int.test.ts).
describe("PortalSettingsEditor slugs", () => {
  it("suggests one the backend takes, from a name longer than a slug may be", async () => {
    const { save, enable } = mount(`Acme ${"long name ".repeat(10)}`);
    await enable();
    const slug = save.mock.calls[0]?.[1].portalSlug ?? "";
    expect(slug.length).toBeLessThanOrEqual(50);
    expect(slug).toMatch(/^acme-[a-z-]*[a-z]$/);
  });

  it("takes 2 to 50 characters and says so for anything else", async () => {
    const { host, save, enable, type } = mount("");
    for (const bad of ["a", "a".repeat(51), "-acme", "acme-"]) {
      type(bad);
      await enable();
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("2 to 50");
    }
    expect(save).not.toHaveBeenCalled();
    for (const good of ["ab", "a".repeat(50)]) {
      type(good);
      await enable();
      expect(save).toHaveBeenLastCalledWith("p1", { portalEnabled: true, portalSlug: good });
    }
  });

  it("toggles guest idea submissions and public comments for admins and disables them for members", async () => {
    const { host, save } = mount("Acme");
    const subToggle = getSwitchByLabel(host, "Allow guest idea submissions");
    const commentToggle = getSwitchByLabel(host, "Allow public comments");
    expect(subToggle?.getAttribute("aria-checked")).toBe("false");
    expect(commentToggle?.getAttribute("aria-checked")).toBe("false");

    await act(async () => subToggle?.click());
    expect(save).toHaveBeenLastCalledWith("p1", { portalAllowSubmissions: true });

    await act(async () => commentToggle?.click());
    expect(save).toHaveBeenLastCalledWith("p1", { portalAllowComments: true });

    // Non-admin sees both toggles disabled
    const memberHost = document.body.appendChild(document.createElement("div"));
    const memberRoot = createRoot(memberHost);
    const project = {
      id: "p2",
      name: "Acme",
      portalEnabled: true,
      portalSlug: "acme",
      portalShowDeclined: false,
      portalAllowSubmissions: false,
      portalAllowComments: false,
    } as Project;
    act(() => memberRoot.render(<PortalSettingsEditor project={project} admin={false} onChange={() => {}} />));
    expect(getSwitchByLabel(memberHost, "Allow guest idea submissions")?.disabled).toBe(true);
    expect(getSwitchByLabel(memberHost, "Allow public comments")?.disabled).toBe(true);
    act(() => memberRoot.unmount());
  });
});

describe("PortalSettingsEditor switches", () => {
  it("link aria-labelledby and aria-describedby to visible label and description text", () => {
    const { host } = mount("Acme");
    const expected = [
      [
        "Enable public voting portal",
        "Publish a guest-accessible roadmap and upvote board for features you mark public.",
      ],
      ["Show declined features on portal", "Off by default so the public roadmap focuses on open and shipped work."],
      [
        "Allow guest idea submissions",
        "Let visitors suggest new ideas on the public portal. Submissions stay in your private triage queue until an admin publishes them.",
      ],
      ["Allow public comments", "Let visitors read and post threaded comments on public features."],
    ] as const;

    const switches = [...host.querySelectorAll<HTMLButtonElement>('button[role="switch"]')];
    expect(switches).toHaveLength(expected.length);

    for (const [label, description] of expected) {
      const control = getSwitchByLabel(host, label);
      expect(control).not.toBeNull();
      expect(control?.getAttribute("aria-label")).toBeNull();
      const descriptionId = control?.getAttribute("aria-describedby");
      expect(descriptionId).toBeTruthy();
      expect(document.getElementById(descriptionId!)?.textContent).toBe(description);
    }
  });

  it("disable switches for non-admin users", () => {
    const { host } = mount("Acme", false);
    const switches = [...host.querySelectorAll<HTMLButtonElement>('button[role="switch"]')];
    expect(switches).toHaveLength(4);
    for (const control of switches) {
      expect(control.disabled).toBe(true);
    }
  });

  it("keep the focus while a save is in flight, and refuse a second change", async () => {
    const { host, save } = mount("Acme");
    let finish = () => {};
    save.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ id: "p1", portalShowDeclined: true } as Project);
        }),
    );
    const declined = getSwitchByLabel(host, "Show declined features on portal");
    if (!declined) throw new Error("no switch");
    declined.focus();
    await act(async () => declined.click());
    expect(declined.disabled).toBe(false);
    expect(declined.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(declined);
    await act(async () => declined.click());
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(declined.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(declined);
  });
});
