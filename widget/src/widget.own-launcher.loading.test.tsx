import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { Transport } from "@tellfix/core";
import { TellfixProvider } from "@tellfix/react";
import { TellfixWidget } from "./widget.tsx";

// A file of its own: React.lazy caches the resolved chunk for the rest of the
// file. A host's own launcher is promised the widget's stylesheet (its reset
// and utility classes), which only the UI chunk brings, so with one the chunk
// loads straight away rather than on first open, and the launcher waits for it.

const loaded = vi.hoisted(() => ({ count: 0 }));
vi.mock("./widget-ui.tsx", () => {
  loaded.count += 1;
  return { default: () => <p>the widget UI</p> };
});

const transport: Transport = { send: async () => ({ id: "r1" }) };
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const rootEl = () =>
  document.getElementById("tellfix-widget")?.shadowRoot?.querySelector(".bb-root") ?? null;

function MyLauncher({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="fixed bottom-5 right-5" onClick={onClick}>
      Feedback
    </button>
  );
}

describe("TellfixWidget's UI chunk with a host's own launcher", () => {
  it("loads the UI, and its stylesheet, before the host's launcher shows", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(
        <TellfixProvider transport={transport}>
          <TellfixWidget components={{ Launcher: MyLauncher }} />
        </TellfixProvider>,
      );
    });
    // nothing unstyled in the meantime
    expect(rootEl()?.textContent ?? "").not.toContain("Feedback");
    await settle();
    expect(loaded.count).toBe(1);
    expect(rootEl()?.textContent).toBe("the widget UI");

    act(() => root.unmount());
    container.remove();
  });
});
