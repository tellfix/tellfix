import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { IntegrationConnection } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  DESTINATION_SELECT_CLASS,
  DestinationStatusBadge,
  DisconnectButton,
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

  it("renders DisconnectButton with default and custom labels", () => {
    const onDisconnect = vi.fn();
    const host = render(createElement(DisconnectButton, { disabled: false, onDisconnect, label: "Remove" }));
    const button = host.querySelector("button");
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
      }),
    );
    expect(singleHost.textContent).toContain("Acme");
    expect(singleHost.textContent).toContain("Add workspace");
    expect(singleHost.textContent).toContain("Disconnect");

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
});
