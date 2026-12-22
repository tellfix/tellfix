import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "@tellfix/shared";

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
    team: { id: "t2", name: "Labs", role: "owner" },
    createdAt: "2026-01-03T00:00:00Z",
  },
];

function mount(current: Project | null = PROJECTS[0] ?? null) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  const onCreated = vi.fn();
  act(() => {
    root.render(
      createElement(MemoryRouter, null, createElement(ProjectSwitcher, { current, projects: PROJECTS, onCreated })),
    );
  });
  const trigger = host.querySelector('button[aria-haspopup="listbox"]') as HTMLButtonElement;
  return { host, trigger };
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
