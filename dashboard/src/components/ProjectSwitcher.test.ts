import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project, Team } from "@tellfix/shared";

import { ApiError, api } from "../lib/api";
import { ProjectSwitcher } from "./ProjectSwitcher";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

const PROJECTS: Project[] = [
  {
    id: "p1",
    name: "Alpha",
    key: "pk_1",
    allowedOrigins: [],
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
    team: { id: "t1", name: "Core", role: "owner" },
    createdAt: "2026-01-01T00:00:00Z",
  },
  {
    id: "p2",
    name: "Beta",
    key: "pk_2",
    allowedOrigins: [],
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
    team: { id: "t1", name: "Core", role: "owner" },
    createdAt: "2026-01-02T00:00:00Z",
  },
  {
    id: "p3",
    name: "Gamma",
    key: "pk_3",
    allowedOrigins: [],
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
    team: { id: "t2", name: "Labs", role: "owner" },
    createdAt: "2026-01-03T00:00:00Z",
  },
];

function mount(current: Project | null = PROJECTS[0] ?? null, projects: Project[] = PROJECTS, teams: Team[] = []) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  const onCreated = vi.fn();
  act(() => {
    root.render(
      createElement(MemoryRouter, null, createElement(ProjectSwitcher, { current, projects, teams, onCreated })),
    );
  });
  const trigger = host.querySelector('button[aria-haspopup="listbox"]') as HTMLButtonElement;
  return { host, trigger, onCreated };
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function keyDown(target: HTMLElement, key: string) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

describe("ProjectSwitcher keyboard navigation", () => {
  it("moves roving focus with ArrowDown, ArrowUp, Home, and End across all options", () => {
    const { host, trigger } = mount(PROJECTS[0] ?? null);
    act(() => trigger.click());

    const options = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    expect(options.map((o) => o.textContent?.trim())).toEqual(["All projects", "Alpha", "Beta", "Gamma"]);
    const [optAll, optAlpha, optBeta, optGamma] = options;
    if (!optAll || !optAlpha || !optBeta || !optGamma) throw new Error("Expected 4 options");

    // Opens on currently selected option ("Alpha", index 1)
    expect(document.activeElement).toBe(optAlpha);
    expect(optAlpha.tabIndex).toBe(0);
    expect(optAll.tabIndex).toBe(-1);

    keyDown(optAlpha, "ArrowDown");
    expect(document.activeElement).toBe(optBeta);
    expect(optBeta.tabIndex).toBe(0);

    keyDown(optBeta, "End");
    expect(document.activeElement).toBe(optGamma);
    expect(optGamma.tabIndex).toBe(0);

    // Wraps from End to first option on ArrowDown
    keyDown(optGamma, "ArrowDown");
    expect(document.activeElement).toBe(optAll);
    expect(optAll.tabIndex).toBe(0);

    // Wraps from first option to last on ArrowUp
    keyDown(optAll, "ArrowUp");
    expect(document.activeElement).toBe(optGamma);

    keyDown(optGamma, "Home");
    expect(document.activeElement).toBe(optAll);
  });

  it("closes on Escape and restores focus to the trigger button", () => {
    const { host, trigger } = mount(PROJECTS[0] ?? null);
    act(() => trigger.click());
    expect(host.querySelector('[role="listbox"]')).not.toBeNull();

    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("exposes accessible trigger name, named listbox linked via aria-controls, and role=none on option wrappers", () => {
    const { host, trigger } = mount(PROJECTS[0] ?? null);
    expect(trigger.textContent?.trim()).toMatch(/^Alpha/);
    expect(trigger.textContent).toContain("switch project");
    expect(trigger.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");

    act(() => trigger.click());

    const listbox = host.querySelector<HTMLUListElement>('[role="listbox"]');
    expect(listbox).not.toBeNull();
    expect(listbox?.getAttribute("aria-label")).toBe("Projects");
    expect(listbox?.id).toBeTruthy();
    expect(trigger.getAttribute("aria-controls")).toBe(listbox?.id);

    const options = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="option"]'));
    expect(options.length).toBe(4);
    for (const option of options) {
      expect(option.parentElement?.tagName).toBe("LI");
      expect(option.parentElement?.getAttribute("role")).toBe("none");
      for (const icon of option.querySelectorAll("svg")) {
        expect(icon.getAttribute("aria-hidden")).toBe("true");
      }
    }
  });
});

describe("ProjectSwitcher team ownership and creation", () => {
  const nameField = (host: HTMLElement) => host.querySelector<HTMLInputElement>('input[placeholder="Project name"]');
  const openForm = (host: HTMLElement) =>
    act(() => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("New project"))?.click());
  const submit = (host: HTMLElement) =>
    act(async () => {
      nameField(host)
        ?.closest("form")
        ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

  it("lists empty teams with a link to team settings", () => {
    const emptyTeam: Team = { id: "t3", name: "Design Studio", role: "admin", createdAt: "2026-01-04T00:00:00Z" };
    const { host, trigger } = mount(PROJECTS[0] ?? null, [PROJECTS[0]!], [emptyTeam]);
    act(() => trigger.click());

    expect(host.textContent).toContain("Design Studio");
    expect(host.textContent).toContain("No projects yet");
    const link = host.querySelector<HTMLAnchorElement>('a[href="/teams/t3"]');
    expect(link?.textContent).toBe("Team settings");
    // a listbox may only hold options
    expect(link?.closest('[role="listbox"]')).toBeNull();
  });

  it("leaves out a team whose plan has ended", () => {
    const ended: Team = { id: "t3", name: "Lapsed", role: "admin", createdAt: "2026-01-04T00:00:00Z", planEnded: true };
    const { host, trigger } = mount(PROJECTS[0] ?? null, [PROJECTS[0]!], [ended]);
    act(() => trigger.click());
    expect(host.textContent).not.toContain("Lapsed");
    openForm(host);
    expect(host.querySelector('button[role="combobox"]')).toBeNull();
  });

  it("keeps the form when a press closes the team menu", async () => {
    const other: Team = { id: "t3", name: "Design Studio", role: "admin", createdAt: "2026-01-04T00:00:00Z" };
    const { host, trigger } = mount(PROJECTS[0] ?? null, [PROJECTS[0]!], [other]);
    act(() => trigger.click());
    openForm(host);
    act(() => setInputValue(nameField(host)!, "Marketing Site"));

    const menu = () => document.querySelector("[data-radix-select-viewport]");
    keyDown(host.querySelector<HTMLButtonElement>('button[role="combobox"]')!, "Enter");
    expect(menu()).not.toBeNull();
    act(() => {
      document.documentElement.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(nameField(host)?.value).toBe("Marketing Site");

    await act(async () => {
      menu()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(menu()).toBeNull();
    // the menu is gone: the next press outside closes the switcher
    act(() => {
      document.documentElement.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    });
    expect(nameField(host)).toBeNull();
  });

  it("renders a team Select when administering multiple teams and includes localhost origin when checked", async () => {
    const emptyTeam: Team = { id: "t3", name: "Design Studio", role: "admin", createdAt: "2026-01-04T00:00:00Z" };
    const created: Project = {
      ...PROJECTS[0]!,
      id: "p-new",
      name: "Marketing Site",
      allowedOrigins: ["https://designstudio.com", "http://localhost:*"],
      team: { id: "t1", name: "Core", role: "owner" },
    };
    const createSpy = vi.spyOn(api, "createProject").mockResolvedValue(created);
    const { host, trigger, onCreated } = mount(PROJECTS[0] ?? null, [PROJECTS[0]!], [emptyTeam]);

    act(() => trigger.click());
    const newBtn = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("New project"));
    expect(newBtn).toBeDefined();
    act(() => newBtn?.click());

    const teamTrigger = host.querySelector<HTMLButtonElement>('button[role="combobox"]');
    expect(teamTrigger).not.toBeNull();
    expect(teamTrigger?.textContent).toContain("Core");

    const nameInput = host.querySelector<HTMLInputElement>('input[placeholder="Project name"]');
    const domainInput = host.querySelector<HTMLInputElement>('input[placeholder="myapp.com or *.myapp.com"]');
    expect(host.querySelector('input[type="checkbox"]')).toBeNull();

    await act(async () => {
      if (nameInput) setInputValue(nameInput, "Marketing Site");
      if (domainInput) setInputValue(domainInput, "designstudio.com");
    });

    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(checkbox).not.toBeNull();
    await act(async () => {
      checkbox?.click();
    });

    await act(async () => {
      nameInput?.closest("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(createSpy).toHaveBeenCalledWith({
      name: "Marketing Site",
      teamId: "t1",
      allowedOrigins: ["https://designstudio.com", "http://localhost:*"],
    });
    expect(onCreated).toHaveBeenCalledWith(created);
    createSpy.mockRestore();
  });

  it("names the one team a project can go in only when there are others to mistake it for", () => {
    const onlyProject = PROJECTS[0]!;
    const alone = mount(onlyProject, [onlyProject], []);
    act(() => alone.trigger.click());
    openForm(alone.host);
    expect(alone.host.textContent).not.toContain("Team:");

    const theirs: Project = { ...onlyProject, id: "p9", team: { id: "t9", name: "External", role: "member" } };
    const both = mount(onlyProject, [onlyProject, theirs], []);
    act(() => both.trigger.click());
    openForm(both.host);
    expect(both.host.querySelector('button[role="combobox"]')).toBeNull();
    expect(both.host.textContent).toContain("Team: Core");
  });

  it("lets someone who administers no team make a project in one of their own", async () => {
    const theirs: Project = { ...PROJECTS[0]!, team: { id: "t9", name: "External", role: "member" } };
    const createSpy = vi.spyOn(api, "createProject").mockResolvedValue({ ...PROJECTS[0]!, id: "p-own" });
    const { host, trigger } = mount(theirs, [theirs], []);
    act(() => trigger.click());
    openForm(host);
    expect(host.textContent).toContain("a new team of your own, on your own plan or trial");

    act(() => setInputValue(nameField(host)!, "Mine"));
    await submit(host);
    expect(createSpy).toHaveBeenCalledWith({ name: "Mine" });
    createSpy.mockRestore();
  });

  it("says what happened when the caller no longer administers the team", async () => {
    const createSpy = vi.spyOn(api, "createProject").mockRejectedValue(new ApiError("Not found", 404, {}));
    const { host, trigger } = mount(PROJECTS[0] ?? null, [PROJECTS[0]!], []);
    act(() => trigger.click());
    openForm(host);
    expect(nameField(host)?.maxLength).toBe(100);
    act(() => setInputValue(nameField(host)!, "Mine"));
    await submit(host);
    expect(host.textContent).toContain("You can't add projects to this team any more.");
    createSpy.mockRestore();
  });
});
