import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { Transport } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget } from "./widget.tsx";

// The launcher `<TellfixWidget />` draws before its UI chunk, and the
// catalogs in it, are fetched.

vi.mock("./widget-ui.tsx", () => ({ default: () => <p>the widget UI</p> }));

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

async function launcherLabel(props: { locale?: string }, access: object) {
  const transport = {
    send: async () => ({ id: "r1" }),
    access: async () => ({ show: true, ...access }),
  } as unknown as Transport;
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  act(() =>
    root.render(
      <TellfixProvider transport={transport}>
        <TellfixWidget {...props} />
      </TellfixProvider>,
    ),
  );
  await settle();
  const button = document.getElementById("tellfix-widget")?.shadowRoot?.querySelector("[data-tellfix-launcher]");
  const label = button?.getAttribute("aria-label");
  act(() => root.unmount());
  container.remove();
  return label;
}

describe("the launcher's language before the UI has loaded", () => {
  it("is the project's, unless the page asks for its own", async () => {
    expect(await launcherLabel({}, {})).toBe("Send feedback");
    expect(await launcherLabel({}, { widgetLocale: "nl" })).toBe("Feedback versturen");
    expect(await launcherLabel({ locale: "it" }, { widgetLocale: "nl" })).toBe("Invia feedback");
    expect(await launcherLabel({}, { widgetLocale: "nl", widgetCopy: { panelTitle: "Hulp" } })).toBe("Hulp");
  });
});
