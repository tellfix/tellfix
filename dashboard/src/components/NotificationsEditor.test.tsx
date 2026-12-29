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
import { WidgetBrandingEditor } from "./WidgetBrandingEditor";
import { NotificationsEditor } from "./NotificationsEditor";
import { ReporterCard } from "./IssueReporter";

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
    name: "Tellfix Web",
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
    teamAlertEmails: ["alex@tellfix.dev", "support@tellfix.dev"],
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

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

/** Finds a switch by its visible label referenced through aria-labelledby. */
function getSwitchByLabel(host: HTMLElement, label: string): HTMLButtonElement | null {
  return (
    [...host.querySelectorAll<HTMLButtonElement>('button[role="switch"]')].find((el) => {
      const labelId = el.getAttribute("aria-labelledby");
      return labelId ? document.getElementById(labelId)?.textContent === label : false;
    }) ?? null
  );
}

/** Whether a section shows "Saved" beside its title. */
function sectionSaved(host: HTMLElement, title: string): boolean {
  const heading = [...host.querySelectorAll("p")].find((p) => p.textContent === title);
  return heading?.nextElementSibling?.textContent === "Saved";
}

/** The editor over a project that takes the changes it reports, as the layout's does. */
function LiveNotifications({ initial, onChange }: { initial: Project; onChange?: (changed: ProjectChange) => void }) {
  const [project, setProject] = useState(initial);
  return (
    <NotificationsEditor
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

describe("WidgetBrandingEditor", () => {
  it("keeps required attribution read-only while allowing visual branding, and restricts edits to admins", () => {
    const starter = mount(
      <WidgetBrandingEditor project={makeProject({ widgetBranding: "powered-by" })} admin onChange={vi.fn()} />,
    );
    expect(starter.textContent).toContain("Powered by Tellfix");
    expect(starter.querySelector('input[type="checkbox"]')).toBeNull();
    expect(starter.querySelector('input[type="color"]')).not.toBeNull();

    const member = mount(
      <WidgetBrandingEditor project={makeProject({ widgetBranding: "removable" })} admin={false} onChange={vi.fn()} />,
    );
    expect(member.querySelector("form")).toBeNull();
    expect(member.querySelector("input")).toBeNull();
    expect(member.textContent).toContain("Team admins can change widget branding.");
  });

  it.each(["removable", "white-label"] as const)("saves a %s footer", async (widgetBranding) => {
    const project = makeProject({ widgetBranding });
    const onChange = vi.fn();
    updateProjectMock.mockImplementation(async (_id: string, patch: Partial<Project>) => ({ ...project, ...patch }));
    const host = mount(<WidgetBrandingEditor project={project} admin onChange={onChange} />);
    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    act(() => checkbox.click());
    const brandInput = [
      ...host.querySelectorAll<HTMLInputElement>('input:not([type="checkbox"]):not([type="color"]):not([type="file"])'),
    ].find((el) => el.maxLength === 60);
    if (widgetBranding === "white-label") setInputValue(brandInput!, " Acme ");
    else expect(brandInput).toBeUndefined();
    const submit = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await act(async () => submit.click());
    const widgetBrand = widgetBranding === "white-label" ? "Acme" : "";
    expect(updateProjectMock).toHaveBeenCalledWith(project.id, { widgetBrand });
    expect(onChange).toHaveBeenCalledWith({ id: project.id, widgetBrand });
  });
});

describe("NotificationsEditor", () => {
  it("updates emailCapture, reporter toggles, and team alert emails", async () => {
    const project = makeProject();
    const onChange = vi.fn();
    updateProjectMock.mockImplementation(async (_id: string, patch: Partial<Project>) => ({
      ...project,
      ...patch,
    }));

    const host = mount(<NotificationsEditor project={project} admin onChange={onChange} />);

    // 1. Segmented control
    const requiredBtn = host.querySelector<HTMLButtonElement>(
      'button[role="radio"][aria-checked="false"]:last-of-type',
    )!;
    expect(requiredBtn.textContent).toBe("Required");
    await act(async () => requiredBtn.click());
    expect(updateProjectMock).toHaveBeenCalledWith("proj_1", { emailCapture: "required" });
    expect(onChange).toHaveBeenLastCalledWith({ id: "proj_1", emailCapture: "required" });

    // 2. Toggle switch
    const receiptSwitch = getSwitchByLabel(host, "Send receipt email")!;
    expect(receiptSwitch.getAttribute("aria-checked")).toBe("true");
    await act(async () => receiptSwitch.click());
    expect(updateProjectMock).toHaveBeenCalledWith("proj_1", { sendReceiptEmail: false });

    // 3. Remove team alert email
    const removeBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Remove alex@tellfix.dev"]')!;
    await act(async () => removeBtn.click());
    expect(updateProjectMock).toHaveBeenCalledWith("proj_1", {
      teamAlertEmails: ["support@tellfix.dev"],
    });

    // 4. Add valid team alert email
    const emailInput = host.querySelector<HTMLInputElement>('input[aria-label="Team alert email"]')!;
    const form = emailInput.closest("form")!;
    setInputValue(emailInput, "QA@Tellfix.dev");
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(updateProjectMock).toHaveBeenCalledWith("proj_1", {
      teamAlertEmails: ["alex@tellfix.dev", "support@tellfix.dev", "qa@tellfix.dev"],
    });
  });

  it("turns the widget's fixed notice on, and saves the message, a blank one as none", async () => {
    const project = makeProject({ resolutionMessage: "Old words" });
    updateProjectMock.mockImplementation(async (_id: string, patch: Partial<Project>) => ({ ...project, ...patch }));
    const host = mount(<NotificationsEditor project={project} admin onChange={() => {}} />);

    const notice = getSwitchByLabel(host, "Show fixed notice in the widget")!;
    expect(notice.getAttribute("aria-checked")).toBe("false");
    await act(async () => notice.click());
    expect(updateProjectMock).toHaveBeenCalledWith("proj_1", { showFixedNotice: true });

    const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
    expect(textarea.value).toBe("Old words");
    const save = [...host.querySelectorAll("button")].find((b) => b.textContent === "Save message")!;
    expect(save.getAttribute("aria-disabled")).toBe("true");
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setter?.call(textarea, "   ");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(save.getAttribute("aria-disabled")).toBe("false");
    await act(async () => {
      textarea.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(updateProjectMock).toHaveBeenLastCalledWith("proj_1", { resolutionMessage: null });
  });

  it("shows validation error on invalid email and enforces 20-recipient cap", async () => {
    const project = makeProject({ teamAlertEmails: [] });
    const host = mount(<NotificationsEditor project={project} admin onChange={() => {}} />);

    const emailInput = host.querySelector<HTMLInputElement>('input[aria-label="Team alert email"]')!;
    const form = emailInput.closest("form")!;
    setInputValue(emailInput, "not-an-email");
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Enter a valid email address.");

    // 20-email limit
    const full = makeProject({
      teamAlertEmails: Array.from({ length: 20 }, (_, i) => `user${i}@example.com`),
    });
    const host2 = mount(<NotificationsEditor project={full} admin onChange={() => {}} />);
    expect(host2.textContent).toContain("Maximum of 20 team alert emails reached.");
    expect(host2.querySelector<HTMLInputElement>('input[aria-label="Team alert email"]')?.disabled).toBe(true);
  });

  it("toggles guest name capture and saves or clears reply-to email", async () => {
    const project = makeProject({ nameCapture: false, replyToEmail: "support@acme.test" });
    updateProjectMock.mockImplementation(async (_id: string, patch: Partial<Project>) => ({ ...project, ...patch }));
    const host = mount(<NotificationsEditor project={project} admin onChange={() => {}} />);

    const nameSwitch = getSwitchByLabel(host, "Ask for visitor name (optional)")!;
    expect(nameSwitch.getAttribute("aria-checked")).toBe("false");
    await act(async () => nameSwitch.click());
    expect(updateProjectMock).toHaveBeenCalledWith("proj_1", { nameCapture: true });

    const replyInput = host.querySelector<HTMLInputElement>("#reply-to-email-proj_1")!;
    expect(replyInput.value).toBe("support@acme.test");
    const saveReplyTo = replyInput.closest("form")!.querySelector<HTMLButtonElement>('button[type="submit"]')!;

    setInputValue(replyInput, "not-valid");
    await act(async () => saveReplyTo.click());
    expect(host.textContent).toContain("Enter a valid reply-to email address.");
    expect(updateProjectMock).toHaveBeenCalledTimes(1);

    setInputValue(replyInput, "Help@Acme.Test");
    await act(async () => saveReplyTo.click());
    expect(updateProjectMock).toHaveBeenLastCalledWith("proj_1", { replyToEmail: "help@acme.test" });

    setInputValue(replyInput, "   ");
    await act(async () => saveReplyTo.click());
    expect(updateProjectMock).toHaveBeenLastCalledWith("proj_1", { replyToEmail: null });
  });

  it("shows pending button labels and inline Saved confirmations that auto-clear", async () => {
    vi.useFakeTimers();
    const project = makeProject({ replyToEmail: "support@acme.test", resolutionMessage: "Old words" });
    let resolvePatch: ((next: Project) => void) | undefined;
    updateProjectMock.mockImplementation(
      (_id: string, patch: Partial<Project>) =>
        new Promise<Project>((resolve) => {
          resolvePatch = () => resolve({ ...project, ...patch });
        }),
    );

    const host = mount(<NotificationsEditor project={project} admin onChange={() => {}} />);

    // Reply-to form pending -> Saving… -> Saved
    const replyInput = host.querySelector<HTMLInputElement>("#reply-to-email-proj_1");
    const replyForm = replyInput?.closest("form");
    const replyBtn = replyForm?.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!replyInput || !replyForm || !replyBtn) throw new Error("Reply-to form missing");

    setInputValue(replyInput, "help@acme.test");
    act(() => {
      replyForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(replyBtn.getAttribute("aria-disabled")).toBe("true");
    expect(replyBtn.textContent).toBe("Saving…");

    await act(async () => {
      resolvePatch?.({ ...project, replyToEmail: "help@acme.test" });
    });
    expect(replyBtn.textContent).toBe("Saved");

    // Editing clears active Saved confirmation immediately
    setInputValue(replyInput, "other@acme.test");
    expect(replyBtn.textContent).toBe("Save");

    // Resolution message form pending -> Saving… -> Saved
    const textarea = host.querySelector<HTMLTextAreaElement>("#resolution-message-proj_1");
    const msgForm = textarea?.closest("form");
    const msgBtn = msgForm?.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!textarea || !msgForm || !msgBtn) throw new Error("Resolution message form missing");

    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    act(() => {
      setter?.call(textarea, "Shipped in v2");
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      msgForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(msgBtn.getAttribute("aria-disabled")).toBe("true");
    expect(msgBtn.textContent).toBe("Saving…");

    await act(async () => {
      resolvePatch?.({ ...project, resolutionMessage: "Shipped in v2" });
    });
    expect(msgBtn.textContent).toBe("Saved");

    // Team alert email form pending -> Adding… -> Saved -> auto-clears
    const emailInput = host.querySelector<HTMLInputElement>('input[aria-label="Team alert email"]');
    const emailForm = emailInput?.closest("form");
    const addBtn = emailForm?.querySelector<HTMLButtonElement>('button[type="submit"]');
    if (!emailInput || !emailForm || !addBtn) throw new Error("Team alert form missing");

    setInputValue(emailInput, "ops@tellfix.dev");
    act(() => {
      emailForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(addBtn.getAttribute("aria-disabled")).toBe("true");
    expect(addBtn.textContent).toBe("Adding…");

    await act(async () => {
      resolvePatch?.({ ...project, teamAlertEmails: [...project.teamAlertEmails, "ops@tellfix.dev"] });
    });
    expect(addBtn.textContent).toBe("Add");
    expect(emailInput.value).toBe("");
    expect(sectionSaved(host, "Team alert emails")).toBe(true);

    act(() => {
      vi.advanceTimersByTime(2500);
    });
    expect(sectionSaved(host, "Team alert emails")).toBe(false);
    expect(msgBtn.textContent).toBe("Save message");
    vi.useRealTimers();
  });

  it("shows inline notice for duplicate team alert email without clearing input and scopes field errors", async () => {
    const project = makeProject();
    const host = mount(<NotificationsEditor project={project} admin onChange={() => {}} />);

    // Duplicate team alert email
    const emailInput = host.querySelector<HTMLInputElement>('input[aria-label="Team alert email"]');
    const emailForm = emailInput?.closest("form");
    if (!emailInput || !emailForm) throw new Error("Team alert form missing");

    setInputValue(emailInput, "ALEX@tellfix.dev");
    await act(async () => {
      emailForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });

    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(emailInput.value).toBe("ALEX@tellfix.dev");
    expect(emailInput.getAttribute("aria-invalid")).toBe("true");
    const emailAlert = emailForm.querySelector('[role="alert"]');
    expect(emailAlert?.textContent).toContain("already in the alert list");
    expect(emailInput.getAttribute("aria-describedby")).toContain(emailAlert?.id ?? "");

    // Reply-to invalid email renders scoped to reply-to form only
    const replyInput = host.querySelector<HTMLInputElement>("#reply-to-email-proj_1");
    const replyForm = replyInput?.closest("form");
    if (!replyInput || !replyForm) throw new Error("Reply-to form missing");

    setInputValue(replyInput, "bad-reply");
    await act(async () => {
      replyForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(replyInput.getAttribute("aria-invalid")).toBe("true");
    const replyAlert = replyForm.querySelector('[role="alert"]');
    expect(replyAlert?.textContent).toBe("Enter a valid reply-to email address.");
    expect(replyInput.getAttribute("aria-describedby")).toContain(replyAlert?.id ?? "");

    // API failure on team alert email preserves typed input
    updateProjectMock.mockRejectedValueOnce(new Error("Network error"));
    setInputValue(emailInput, "new@tellfix.dev");
    expect(emailForm.querySelector('[role="alert"]')).toBeNull();
    await act(async () => {
      emailForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(emailInput.value).toBe("new@tellfix.dev");
    expect(emailForm.querySelector('[role="alert"]')?.textContent).toBe("Network error");
  });

  it.each([
    ["Ask for visitor name (optional)", "Widget reporter email"],
    ["Send receipt email", "Reporter emails"],
  ])("says beside the section's title that %s was saved, or why not", async (toggle, section) => {
    const project = makeProject({ sendReceiptEmail: false });
    updateProjectMock.mockRejectedValueOnce(new Error("Not your team"));
    updateProjectMock.mockImplementation(async (_id: string, patch: Partial<Project>) => ({ ...project, ...patch }));
    const host = mount(<LiveNotifications initial={project} />);
    const button = getSwitchByLabel(host, toggle)!;

    await act(async () => button.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Not your team");
    expect(button.getAttribute("aria-checked")).toBe("false");
    expect(sectionSaved(host, section)).toBe(false);

    await act(async () => button.click());
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(button.getAttribute("aria-checked")).toBe("true");
    expect(sectionSaved(host, section)).toBe(true);
  });

  it("does not blame the empty add field when an address cannot be removed", async () => {
    updateProjectMock.mockRejectedValueOnce(new Error("Not your team"));
    const host = mount(<LiveNotifications initial={makeProject()} />);
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[aria-label="Remove alex@tellfix.dev"]')!.click(),
    );

    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Not your team");
    const add = host.querySelector<HTMLInputElement>('input[aria-label="Team alert email"]')!;
    expect(add.getAttribute("aria-invalid")).toBeNull();

    setInputValue(add, "nope");
    act(() => {
      add.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(add.getAttribute("aria-invalid")).toBe("true");
    expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  });

  it("keeps the focus through a save, and moves it on from an address that was removed", async () => {
    const project = makeProject();
    let answer: () => void = () => {};
    updateProjectMock.mockImplementation(
      (_id: string, patch: Partial<Project>) =>
        new Promise((resolve) => (answer = () => resolve({ ...project, ...patch }))),
    );
    const host = mount(<LiveNotifications initial={project} />);
    const reply = host.querySelector<HTMLInputElement>("#reply-to-email-proj_1")!;
    setInputValue(reply, "help@acme.test");
    act(() => {
      reply.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    // A browser drops focus from what becomes disabled; jsdom doesn't.
    const controls = [...host.querySelectorAll<HTMLButtonElement | HTMLInputElement>("button, input, textarea")];
    expect(controls.filter((control) => control.disabled)).toEqual([]);
    expect(reply.readOnly).toBe(true);
    act(() => getSwitchByLabel(host, "Send receipt email")!.click());
    expect(updateProjectMock).toHaveBeenCalledTimes(1);
    await act(async () => answer());
    expect(reply.readOnly).toBe(false);

    const remove = host.querySelector<HTMLButtonElement>('button[aria-label="Remove alex@tellfix.dev"]')!;
    remove.focus();
    act(() => remove.click());
    await act(async () => answer());
    expect(remove.isConnected).toBe(false);
    expect(document.activeElement).toBe(host.querySelector('input[aria-label="Team alert email"]'));
  });

  it("shows the address and message as the server saved them, and reports only what it sent", async () => {
    const onChange = vi.fn();
    updateProjectMock.mockImplementation(async (_id: string, patch: Partial<Project>) =>
      makeProject({
        name: "An older name",
        ...(patch.replyToEmail !== undefined && { replyToEmail: "help@acme.test" }),
        ...(patch.resolutionMessage !== undefined && { resolutionMessage: "Shipped" }),
      }),
    );
    const host = mount(<LiveNotifications initial={makeProject()} onChange={onChange} />);
    const reply = host.querySelector<HTMLInputElement>("#reply-to-email-proj_1")!;
    setInputValue(reply, " HELP@acme.test ");
    await act(async () => reply.closest("form")!.querySelector("button")!.click());
    expect(reply.value).toBe("help@acme.test");
    expect(onChange).toHaveBeenLastCalledWith({ id: "proj_1", replyToEmail: "help@acme.test" });

    const message = host.querySelector<HTMLTextAreaElement>("textarea")!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(message, " Shipped ");
      message.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => message.closest("form")!.querySelector("button")!.click());
    expect(message.value).toBe("Shipped");
    expect(onChange).toHaveBeenLastCalledWith({ id: "proj_1", resolutionMessage: "Shipped" });
  });

  it("moves through the widget reporter email options with arrows, and saves only the one picked", async () => {
    const project = makeProject({ emailCapture: "off" });
    let saved: (next: Project) => void = () => {};
    updateProjectMock.mockReset();
    updateProjectMock.mockImplementation(() => new Promise<Project>((resolve) => (saved = resolve)));
    const host = mount(<NotificationsEditor project={project} admin onChange={() => {}} />);

    const group = host.querySelector('[role="radiogroup"][aria-label="Widget reporter email"]');
    const radios = [...(group?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])];
    expect(radios.map((r) => r.tabIndex)).toEqual([0, -1, -1]);

    act(() => radios[0]?.focus());
    for (const radio of radios.slice(0, 2)) {
      act(() => {
        radio.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }));
      });
    }
    expect(document.activeElement).toBe(radios[2]);
    expect(updateProjectMock).not.toHaveBeenCalled();

    act(() => radios[2]?.click());
    expect(updateProjectMock.mock.calls).toEqual([["proj_1", { emailCapture: "required" }]]);

    // Not disabled while it saves (a browser would drop focus; jsdom doesn't), but it takes no second change.
    expect(radios.map((r) => r.disabled)).toEqual([false, false, false]);
    expect(radios.map((r) => r.getAttribute("aria-disabled"))).toEqual(["true", "true", "true"]);
    act(() => radios[1]?.click());
    expect(updateProjectMock).toHaveBeenCalledTimes(1);

    await act(async () => saved({ ...project, emailCapture: "required" }));
    expect(document.activeElement).toBe(radios[2]);
    expect(radios.map((r) => r.getAttribute("aria-disabled"))).toEqual([null, null, null]);
  });

  it("links all four switches to their visible labels and descriptions and disables them for non-admins", () => {
    const host = mount(<NotificationsEditor project={makeProject()} admin onChange={() => {}} />);
    const expected = [
      ["Ask for visitor name (optional)", "Show an optional name field for unauthenticated visitors"],
      ["Send receipt email", "Confirm submission with a summary link"],
      ["Email reporter when resolved", "Notify the visitor when an issue resolves or a requested feature ships"],
      ["Show fixed notice in the widget", 'Say "Fixed since you reported it" on the reporter\'s next visit'],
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

    const memberHost = mount(<NotificationsEditor project={makeProject()} admin={false} onChange={() => {}} />);
    const memberSwitches = [...memberHost.querySelectorAll<HTMLButtonElement>('button[role="switch"]')];
    expect(memberSwitches).toHaveLength(expected.length);
    for (const control of memberSwitches) {
      expect(control.disabled).toBe(true);
    }
  });
});

describe("ReporterCard email delivery status", () => {
  it("shows receipt and resolution email delivery status when reporter email is present", () => {
    const now = new Date().toISOString();
    const host = mount(
      <ReporterCard
        identity={{ name: "Dana", email: "dana@client.com" }}
        fields={[]}
        emails={{ receiptSentAt: now, resolutionSentAt: now }}
      />,
    );
    expect(host.textContent).toContain("Receipt email sent");
    expect(host.textContent).toContain("Resolution email sent");

    const host2 = mount(<ReporterCard identity={{ name: "Dana", email: "dana@client.com" }} fields={[]} />);
    expect(host2.textContent).toContain("No automated emails sent");
  });
});
