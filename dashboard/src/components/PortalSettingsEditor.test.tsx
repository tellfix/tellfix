import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Feature, Project } from "@tellfix/shared";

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

function makeFeature(id: string, isPublic: boolean, status: Feature["status"] = "planned"): Feature {
  return {
    id,
    projectId: "p1",
    title: `Feature ${id}`,
    status,
    isPublic,
    requestCount: 1,
    voteCount: 0,
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
  };
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function getSwitchByLabel(host: HTMLElement, label: string): HTMLButtonElement | null {
  return (
    [...host.querySelectorAll<HTMLButtonElement>('button[role="switch"]')].find((el) => {
      const labelId = el.getAttribute("aria-labelledby");
      return labelId ? document.getElementById(labelId)?.textContent === label : false;
    }) ?? null
  );
}

function StatefulEditor({ initial, admin = true }: { initial: Project; admin?: boolean }) {
  const [project, setProject] = useState(initial);
  return (
    <PortalSettingsEditor
      project={project}
      admin={admin}
      onChange={(changed) => setProject((prev) => ({ ...prev, ...changed }))}
    />
  );
}

function mount(
  name: string,
  {
    admin = true,
    portalEnabled = false,
    portalSlug = null,
    portalShowDeclined = false,
    portalAllowSubmissions = false,
    portalAllowComments = false,
    features = [],
    stateful = false,
  }: {
    admin?: boolean;
    portalEnabled?: boolean;
    portalSlug?: string | null;
    portalShowDeclined?: boolean;
    portalAllowSubmissions?: boolean;
    portalAllowComments?: boolean;
    features?: Feature[];
    stateful?: boolean;
  } = {},
) {
  const project = {
    id: "p1",
    name,
    portalEnabled,
    portalSlug,
    portalShowDeclined,
    portalAllowSubmissions,
    portalAllowComments,
  } as Project;
  const save = vi.spyOn(api, "updateProject").mockImplementation(
    async (_id, body) =>
      ({
        ...project,
        ...body,
      }) as Project,
  );
  vi.spyOn(api, "listFeatures").mockResolvedValue(features);
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() =>
    root?.render(
      <MemoryRouter>
        {stateful ? (
          <StatefulEditor initial={project} admin={admin} />
        ) : (
          <PortalSettingsEditor project={project} admin={admin} onChange={() => {}} />
        )}
      </MemoryRouter>,
    ),
  );
  const enable = () => act(async () => getSwitchByLabel(host, "Enable public voting portal")?.click());
  const type = (value: string) =>
    act(() => {
      const input = host.querySelector("input");
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const submitSlug = () =>
    act(async () => {
      host.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
    });
  const findButton = (label: string) =>
    [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
  return { host, save, enable, type, submitSlug, findButton };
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

  it("gates live slug changes behind InlineConfirm naming the affected path and saves only on confirm", async () => {
    const { host, save, type, submitSlug, findButton } = mount("Acme", {
      portalEnabled: true,
      portalSlug: "acme-app",
      stateful: true,
    });
    await flush();

    type("acme-roadmap");
    const saveBtn = host.querySelector<HTMLButtonElement>('button[type="submit"]');
    saveBtn?.focus();
    await submitSlug();

    // Must not call updateProject until confirmed
    expect(save).not.toHaveBeenCalled();
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("/p/acme-app/features");

    // Cancel closes the strip without saving and restores focus
    const cancelBtn = findButton("Cancel");
    expect(document.activeElement).toBe(cancelBtn);
    await act(async () => cancelBtn?.click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(save).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(saveBtn);

    // Re-submit and confirm
    await submitSlug();
    const confirmBtn = findButton("Change slug");
    expect(confirmBtn).toBeDefined();
    await act(async () => confirmBtn?.click());
    await flush();

    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("p1", { portalSlug: "acme-roadmap" });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(saveBtn?.textContent?.trim()).toBe("Saved");
    expect(host.contains(document.activeElement)).toBe(true);
  });

  it("gives the focus back to the button when a click did not focus it, as in Safari", async () => {
    const { host, type, submitSlug, findButton } = mount("Acme", { portalEnabled: true, portalSlug: "acme-app" });
    await flush();
    type("acme-roadmap");
    (document.activeElement as HTMLElement | null)?.blur();
    await submitSlug();
    await act(async () => findButton("Cancel")?.click());
    expect(document.activeElement).toBe(host.querySelector('button[type="submit"]'));
  });

  it("keeps focus and shows Saving… then Saved when saving a slug or toggling portal settings", async () => {
    let resolveUpdate: ((value: Project) => void) | null = null;
    const { host, save, type, submitSlug } = mount("Acme", {
      portalEnabled: false,
      portalSlug: "acme-app",
      stateful: true,
    });
    await flush();

    save.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpdate = resolve;
        }),
    );

    type("acme-next");
    const saveBtn = host.querySelector<HTMLButtonElement>('button[type="submit"]');
    saveBtn?.focus();
    await submitSlug();

    expect(saveBtn?.textContent?.trim()).toBe("Saving…");
    expect(saveBtn?.disabled).toBe(false);
    expect(saveBtn?.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(saveBtn);

    await act(async () => {
      resolveUpdate?.({
        id: "p1",
        name: "Acme",
        portalEnabled: false,
        portalSlug: "acme-next",
        portalShowDeclined: false,
      } as Project);
    });
    await flush();

    expect(saveBtn?.textContent?.trim()).toBe("Saved");
    expect(document.activeElement).toBe(saveBtn);

    // Toggle show declined keeps focus and shows Saving… then Saved
    save.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    const declinedSwitch = getSwitchByLabel(host, "Show declined features on portal");
    declinedSwitch?.focus();
    await act(async () => declinedSwitch?.click());

    expect(declinedSwitch?.disabled).toBe(false);
    expect(declinedSwitch?.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(declinedSwitch);
    expect(host.textContent).toContain("Saving…");

    await act(async () => {
      resolveUpdate?.({
        id: "p1",
        name: "Acme",
        portalEnabled: false,
        portalSlug: "acme-next",
        portalShowDeclined: true,
      } as Project);
    });
    await flush();

    expect(document.activeElement).toBe(declinedSwitch);
    expect(host.textContent).toContain("Saved");
  });

  it("displays the public feature count and underlined link to Features, noting zero public features", async () => {
    const empty = mount("Acme", {
      portalEnabled: true,
      portalSlug: "acme-app",
      features: [makeFeature("f1", false)],
    });
    await flush();
    expect(empty.host.textContent).toContain("No features marked public yet");
    const emptyLink = empty.host.querySelector<HTMLAnchorElement>('a[href="/projects/p1/features"]');
    expect(emptyLink?.textContent).toContain("Manage public features");

    act(() => root?.unmount());
    root = null;
    empty.host.remove();

    const populated = mount("Acme", {
      portalEnabled: true,
      portalSlug: "acme-app",
      features: [makeFeature("f1", true), makeFeature("f2", true), makeFeature("f3", false)],
    });
    await flush();
    expect(populated.host.textContent).toContain("2 features published on portal");
    const popLink = populated.host.querySelector<HTMLAnchorElement>('a[href="/projects/p1/features"]');
    expect(popLink?.textContent).toContain("Manage public features");
  });

  it("leaves declined features out of the published count until the portal shows them", async () => {
    const { host } = mount("Acme", {
      portalEnabled: true,
      portalSlug: "acme-app",
      features: [makeFeature("f1", true), makeFeature("f2", true, "declined"), makeFeature("f3", false, "declined")],
      stateful: true,
    });
    await flush();
    expect(host.textContent).toContain("1 feature published on portal, 1 declined hidden");

    await act(async () => getSwitchByLabel(host, "Show declined features on portal")?.click());
    await flush();
    expect(host.textContent).toContain("2 features published on portal ·");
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
    act(() =>
      memberRoot.render(
        <MemoryRouter>
          <PortalSettingsEditor project={project} admin={false} onChange={() => {}} />
        </MemoryRouter>,
      ),
    );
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
    const { host } = mount("Acme", { admin: false });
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
