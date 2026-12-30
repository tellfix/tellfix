import { act, createElement, createRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { IntegrationConnection } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  Checkbox,
  DESTINATION_SELECT_CLASS,
  DestinationHeading,
  DestinationSettingsFooter,
  DestinationStatusBadge,
  DisconnectButton,
  InertDimmedSection,
  OAuthConnectionHeader,
  TestReportLink,
} from "./DestinationControls";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function render(node: ReturnType<typeof createElement>) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

function checkboxElement(props: Omit<Parameters<typeof Checkbox>[0], "children">, label: string) {
  return createElement(Checkbox, props as unknown as Parameters<typeof Checkbox>[0], label);
}

describe("DestinationControls primitives", () => {
  it("exports DESTINATION_SELECT_CLASS without a leading mt-1", () => {
    expect(DESTINATION_SELECT_CLASS.startsWith("mt-1")).toBe(false);
    expect(DESTINATION_SELECT_CLASS).not.toContain("mt-1");
    expect(DESTINATION_SELECT_CLASS).toContain("rounded-lg");
  });

  it("renders DestinationStatusBadge for error, sending, paused, and inactive states", () => {
    expect(render(createElement(DestinationStatusBadge, { errorLabel: "URL gone", active: true })).textContent).toBe(
      "URL gone",
    );
    expect(render(createElement(DestinationStatusBadge, { active: true, enabled: true })).textContent).toBe("Sending");
    expect(render(createElement(DestinationStatusBadge, { active: true, enabled: false })).textContent).toBe("Paused");
    expect(render(createElement(DestinationStatusBadge, { active: false })).textContent).toBe("");
  });

  it("renders InertDimmedSection with native inert and visual dimming only when inactive", () => {
    const active = render(
      createElement(
        InertDimmedSection,
        { inactive: false, className: "mt-3" },
        createElement("button", { type: "button" }, "Save"),
      ),
    );
    const activeDiv = active.firstElementChild as HTMLDivElement;
    expect(activeDiv.hasAttribute("inert")).toBe(false);
    expect(activeDiv.getAttribute("aria-hidden")).toBeNull();
    expect(activeDiv.className).toBe("mt-3");

    const inactive = render(
      createElement(
        InertDimmedSection,
        { inactive: true, className: "mt-3" },
        createElement("button", { type: "button" }, "Save"),
      ),
    );
    const inactiveDiv = inactive.firstElementChild as HTMLDivElement;
    expect(inactiveDiv.hasAttribute("inert")).toBe(true);
    expect(inactiveDiv.getAttribute("aria-hidden")).toBeNull();
    expect(inactiveDiv.className).toContain("mt-3");
    expect(inactiveDiv.className).toContain("select-none");
    expect(inactiveDiv.className).toContain("opacity-60");
    expect(inactiveDiv.className).not.toContain("pointer-events-none");
  });

  it("renders DisconnectButton with default and custom labels and forwards its button ref", () => {
    const onDisconnect = vi.fn();
    const ref = createRef<HTMLButtonElement>();
    const host = render(createElement(DisconnectButton, { ref, disabled: false, onDisconnect, label: "Remove" }));
    const button = host.querySelector("button");
    expect(ref.current).toBe(button);
    expect(button?.textContent).toBe("Remove");
    act(() => button?.click());
    expect(onDisconnect).toHaveBeenCalledTimes(1);
    expect(button?.className).not.toContain("font-bold");

    const armed = render(createElement(DisconnectButton, { disabled: false, onDisconnect, armed: true }));
    expect(armed.querySelector("button")?.className).toContain("font-bold");
  });

  it("renders OAuthConnectionHeader for single and multiple connections", () => {
    const connections: IntegrationConnection[] = [
      {
        id: "c1",
        provider: "slack",
        externalId: "T1",
        label: "Acme",
        auth: "oauth",
        status: "active",
        createdAt: "2026-07-01T00:00:00Z",
      },
      {
        id: "c2",
        provider: "slack",
        externalId: "T2",
        label: "Beta",
        auth: "oauth",
        status: "active",
        createdAt: "2026-07-01T00:00:00Z",
      },
    ];
    const disconnectRef = createRef<HTMLButtonElement>();
    const singleHost = render(
      createElement(OAuthConnectionHeader, {
        icon: createElement("span", null, "icon"),
        connections: [connections[0]!],
        connectionId: "c1",
        onSelectConnection: vi.fn(),
        selectLabel: "Slack workspace",
        addLabel: "Add workspace",
        busy: false,
        connecting: false,
        onConnect: vi.fn(),
        onDisconnect: vi.fn(),
        disconnectRef,
      }),
    );
    expect(singleHost.textContent).toContain("Acme");
    expect(singleHost.textContent).toContain("Add workspace");
    expect(singleHost.textContent).toContain("Disconnect");
    expect(disconnectRef.current?.textContent?.trim()).toBe("Disconnect");

    const multiHost = render(
      createElement(OAuthConnectionHeader, {
        icon: createElement("span", null, "icon"),
        connections,
        connectionId: "c1",
        onSelectConnection: vi.fn(),
        selectLabel: "Slack workspace",
        addLabel: "Add workspace",
        showAdd: false,
        busy: false,
        connecting: false,
        onConnect: vi.fn(),
        onDisconnect: vi.fn(),
      }),
    );
    expect(multiHost.querySelector('[aria-label="Slack workspace"]')).not.toBeNull();
    expect(multiHost.textContent).not.toContain("Add workspace");
  });

  it("renders TestReportLink only while the draft matches", () => {
    const matching = render(
      createElement(TestReportLink, {
        sent: { url: "https://slack.test/msg/1", draft: "draft-a" },
        draftKey: "draft-a",
        prefix: "Test report posted:",
        linkText: "see it in Slack",
        suffix: ". It's safe to delete.",
      }),
    );
    const link = matching.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://slack.test/msg/1");
    expect(matching.textContent).toContain("Test report posted:");
    expect(matching.textContent).toContain("see it in Slack");

    const stale = render(
      createElement(TestReportLink, {
        sent: { url: "https://slack.test/msg/1", draft: "draft-a" },
        draftKey: "draft-b",
        prefix: "Test report posted:",
        linkText: "see it in Slack",
        suffix: ". It's safe to delete.",
      }),
    );
    expect(stale.textContent).toBe("");
  });

  it("renders Checkbox without a description as only its label, with no aria-describedby", () => {
    for (const description of [undefined, null, false, ""]) {
      const host = render(
        checkboxElement({ checked: false, onChange: vi.fn(), disabled: false, description }, "Send every new report"),
      );
      expect(host.querySelector("label")?.textContent).toBe("Send every new report");
      expect(host.querySelector("p")).toBeNull();
      const input = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
      expect(input?.hasAttribute("aria-describedby")).toBe(false);
    }
  });

  it("links Checkbox description via aria-describedby while keeping the label concise", () => {
    const onChange = vi.fn();
    const host = render(
      checkboxElement(
        {
          checked: true,
          onChange,
          disabled: false,
          description: "Existing Linear connections must reconnect to grant comment permission.",
        },
        "Sync comments both ways",
      ),
    );

    const wrapper = host.firstElementChild;
    expect(wrapper?.tagName).toBe("DIV");

    const label = host.querySelector("label");
    expect(label?.textContent).toBe("Sync comments both ways");

    const input = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const describedBy = input?.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();

    const paragraph = host.querySelector("p");
    expect(paragraph?.id).toBe(describedBy);
    expect(paragraph?.className).toBe("mt-0.5 pl-6 text-xs text-muted");
    expect(paragraph?.textContent).toBe("Existing Linear connections must reconnect to grant comment permission.");
    expect(label?.contains(paragraph ?? null)).toBe(false);

    act(() => input?.click());
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("forwards descriptionClassName and removes aria-describedby when conditional description hides", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() =>
      root.render(
        checkboxElement(
          {
            checked: true,
            onChange: vi.fn(),
            disabled: false,
            description: "Webhook setup failed. Save again to retry.",
            descriptionClassName: "mt-2 text-xs text-error",
          },
          "Mark tasks and reports done, and not done, on both sides",
        ),
      ),
    );

    const inputWithError = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const errorId = inputWithError?.getAttribute("aria-describedby");
    expect(errorId).toBeTruthy();
    const errorParagraph = errorId ? document.getElementById(errorId) : null;
    expect(errorParagraph?.className).toBe("mt-2 text-xs text-error");
    expect(errorParagraph?.textContent).toBe("Webhook setup failed. Save again to retry.");

    act(() =>
      root.render(
        checkboxElement(
          {
            checked: false,
            onChange: vi.fn(),
            disabled: false,
            description: undefined,
            descriptionClassName: "mt-2 text-xs text-error",
          },
          "Mark tasks and reports done, and not done, on both sides",
        ),
      ),
    );

    expect(host.querySelector("p")).toBeNull();
    expect(host.querySelector('input[type="checkbox"]')?.hasAttribute("aria-describedby")).toBe(false);
  });

  it("keeps the same focused input when toggling shows or hides the description", () => {
    function Toggle() {
      const [on, setOn] = useState(true);
      return checkboxElement(
        { checked: on, onChange: setOn, disabled: false, description: on ? "Saving adds a webhook." : undefined },
        "Move tasks and reports to done, and back, on both sides",
      );
    }
    const host = render(createElement(Toggle));
    const input = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    input?.focus();

    for (const shown of [false, true]) {
      act(() => input?.click());
      expect(host.querySelector("p") !== null).toBe(shown);
      expect(host.querySelector('input[type="checkbox"]')).toBe(input);
      expect(document.activeElement).toBe(input);
    }
  });

  it("renders DestinationHeading with expected label and styling", () => {
    const host = render(createElement(DestinationHeading, null, "Where stories go"));
    const heading = host.firstElementChild;
    expect(heading?.textContent).toBe("Where stories go");
    expect(heading?.className).toContain("font-bold");
  });

  it("renders DestinationSettingsFooter for unsaved, saved, busy, stop-confirm, error, and test-link states", () => {
    const onTest = vi.fn();
    const onRequestStop = vi.fn();
    const onConfirmStop = vi.fn();
    const onCancelStop = vi.fn();

    const unsaved = render(
      createElement(DestinationSettingsFooter, {
        saved: false,
        ready: false,
        busy: false,
        pending: null,
        createLabel: "Send reports to Shortcut",
        onTest,
        confirmingStop: true,
        stopMessage: "Stop?",
        onRequestStop,
        onConfirmStop,
        onCancelStop,
        error: null,
        sent: null,
        draftKey: "d1",
        testLinkText: "",
      }),
    );
    const createBtn = unsaved.querySelector('button[type="submit"]') as HTMLButtonElement | null;
    expect(createBtn?.textContent).toBe("Send reports to Shortcut");
    expect(createBtn?.disabled).toBe(true);
    expect(unsaved.textContent).not.toContain("Stop sending");
    expect(unsaved.textContent).not.toContain("Send a test report");
    expect(unsaved.querySelector('[role="alert"]')).toBeNull();

    const saved = render(
      createElement(DestinationSettingsFooter, {
        saved: true,
        ready: true,
        busy: false,
        pending: null,
        createLabel: "Send reports to Shortcut",
        onTest,
        confirmingStop: true,
        stopMessage: "Stop sending reports from Web App?",
        onRequestStop,
        onConfirmStop,
        onCancelStop,
        error: "Failed to load",
        sent: { url: "https://shortcut.test/story/7", draft: "d1" },
        draftKey: "d1",
        testLinkText: "story #7",
      }),
    );
    const buttons = [...saved.querySelectorAll("button")];
    const byLabel = (label: string) => buttons.find((b) => b.textContent?.trim() === label);
    expect(byLabel("Save")).toBeDefined();
    expect(byLabel("Send a test report")).toBeDefined();
    expect(saved.querySelector('[role="alert"]')?.textContent).toContain("Stop sending reports from Web App?");
    expect(saved.textContent).toContain("Failed to load");
    expect(saved.querySelector('a[href="https://shortcut.test/story/7"]')?.textContent).toContain("story #7");

    act(() => byLabel("Send a test report")?.click());
    expect(onTest).toHaveBeenCalledTimes(1);
    act(() => byLabel("Stop sending")?.click());
    expect(onRequestStop).toHaveBeenCalledTimes(1);
    const confirmStopBtn = saved.querySelector('[role="alert"] button') as HTMLButtonElement | null;
    act(() => confirmStopBtn?.click());
    expect(onConfirmStop).toHaveBeenCalledTimes(1);
    act(() => byLabel("Cancel")?.click());
    expect(onCancelStop).toHaveBeenCalledTimes(1);

    const saving = render(
      createElement(DestinationSettingsFooter, {
        saved: true,
        ready: true,
        busy: true,
        pending: "save",
        createLabel: "Send reports to Shortcut",
        onTest,
        confirmingStop: false,
        stopMessage: "Stop?",
        onRequestStop,
        onConfirmStop,
        onCancelStop,
        error: null,
        sent: { url: "https://shortcut.test/story/7", draft: "d1" },
        draftKey: "d2",
        testLinkText: "story #7",
      }),
    );
    expect(saving.querySelector('button[type="submit"]')?.textContent).toBe("Saving…");
    expect(saving.querySelector("a")).toBeNull();

    const stopping = render(
      createElement(DestinationSettingsFooter, {
        saved: true,
        ready: true,
        busy: true,
        pending: "stop",
        createLabel: "Send reports to Shortcut",
        onTest,
        confirmingStop: true,
        stopMessage: "Stop?",
        onRequestStop,
        onConfirmStop,
        onCancelStop,
        error: null,
        sent: null,
        draftKey: "d1",
        testLinkText: "",
      }),
    );
    expect(stopping.querySelector('[role="alert"] button')?.textContent).toBe("Stopping…");
    expect(stopping.querySelector('button[type="submit"]')?.textContent).toBe("Save");
  });

  it("renders DestinationSettingsFooter with leading controls, notice, busyLabel, and stopDisabled", () => {
    const host = render(
      createElement(DestinationSettingsFooter, {
        leading: createElement("label", { "data-testid": "leading-toggle" }, "Send every new report"),
        saved: true,
        ready: true,
        busy: false,
        createLabel: "File reports in acme/app",
        busyLabel: "Working…",
        stopDisabled: true,
        onTest: vi.fn(),
        confirmingStop: false,
        stopMessage: "Stop?",
        onRequestStop: vi.fn(),
        onConfirmStop: vi.fn(),
        onCancelStop: vi.fn(),
        error: null,
        notice: "Webhook already configured.",
        sent: { url: "https://gitlab.test/issues/1", draft: "" },
        draftKey: "",
        testLinkPrefix: "Test report filed:",
        testLinkText: "see it in GitLab",
      }),
    );

    const row = host.firstElementChild;
    expect(row?.className).toContain("justify-between");
    expect(row?.className).toContain("pt-3");
    expect(host.querySelector('[data-testid="leading-toggle"]')?.textContent).toBe("Send every new report");

    const buttons = [...host.querySelectorAll("button")];
    const stopBtn = buttons.find((b) => b.textContent?.trim() === "Stop sending");
    expect(stopBtn?.disabled).toBe(true);

    const paragraphs = [...host.querySelectorAll("p")];
    expect(paragraphs[0]?.textContent).toBe("Webhook already configured.");
    expect(paragraphs[1]?.textContent).toContain("Test report filed:");
    expect(paragraphs[1]?.querySelector('a[href="https://gitlab.test/issues/1"]')?.textContent).toContain(
      "see it in GitLab",
    );

    const busyWithoutPending = render(
      createElement(DestinationSettingsFooter, {
        flush: true,
        saved: true,
        ready: true,
        busy: true,
        createLabel: "File reports in acme/app",
        busyLabel: "Working…",
        onTest: vi.fn(),
        confirmingStop: true,
        stopMessage: "Stop?",
        onRequestStop: vi.fn(),
        onConfirmStop: vi.fn(),
        onCancelStop: vi.fn(),
        error: null,
        sent: null,
        draftKey: "",
        testLinkText: "",
      }),
    );
    expect(busyWithoutPending.innerHTML).not.toMatch(/\bpt-[23]\b/);
    expect(busyWithoutPending.querySelector('button[type="submit"]')?.textContent).toBe("Working…");
    expect(busyWithoutPending.querySelector('[role="alert"] button')?.textContent).toBe("Stopping…");
  });
});
