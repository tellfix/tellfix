import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { LiveAnnouncerProvider } from "./live-announcer";
import { useLiveAnnouncer } from "./live-announcer-context";
import { StatusBanner } from "./status-banner";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  document.body.innerHTML = "";
});

function AnnouncerTrigger() {
  const { announce } = useLiveAnnouncer();
  return (
    <div>
      <button type="button" onClick={() => announce("Copied to clipboard", "polite")}>
        Announce polite
      </button>
      <button type="button" onClick={() => announce("Request failed", "assertive")}>
        Announce assertive
      </button>
    </div>
  );
}

describe("StatusBanner", () => {
  it("renders error variant by default with role=alert, aria-live=assertive, and aria-atomic=true", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(<StatusBanner className="mt-2 text-xs">Failed to save changes</StatusBanner>);
    });

    const el = host.querySelector("p");
    expect(el?.getAttribute("role")).toBe("alert");
    expect(el?.getAttribute("aria-live")).toBe("assertive");
    expect(el?.getAttribute("aria-atomic")).toBe("true");
    expect(el?.className).toContain("text-error");
    expect(el?.className).toContain("mt-2");
    expect(el?.textContent).toBe("Failed to save changes");
  });

  it("renders status variant with role=status, aria-live=polite, and aria-atomic=true", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <StatusBanner variant="status" className="text-sm">
          Invite emailed to alex@acme.io.
        </StatusBanner>,
      );
    });

    const el = host.querySelector('[role="status"]');
    expect(el?.getAttribute("aria-live")).toBe("polite");
    expect(el?.getAttribute("aria-atomic")).toBe("true");
    expect(el?.className).toContain("text-default");
    expect(el?.textContent).toBe("Invite emailed to alex@acme.io.");
  });

  it("supports polymorphic tag rendering via the as prop", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <StatusBanner as="span" title="Full error">
          Short error
        </StatusBanner>,
      );
    });

    const el = host.querySelector("span");
    expect(el?.getAttribute("role")).toBe("alert");
    expect(el?.getAttribute("title")).toBe("Full error");
    expect(el?.textContent).toBe("Short error");
  });
});

describe("LiveAnnouncerProvider", () => {
  it("mounts persistent empty polite and assertive sr-only regions and announces without moving focus", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <LiveAnnouncerProvider>
          <AnnouncerTrigger />
        </LiveAnnouncerProvider>,
      );
    });

    const polite = host.querySelector('[data-live-announcer="polite"]');
    const assertive = host.querySelector('[data-live-announcer="assertive"]');
    expect(polite?.getAttribute("role")).toBe("status");
    expect(polite?.getAttribute("aria-live")).toBe("polite");
    expect(polite?.getAttribute("aria-atomic")).toBe("true");
    expect(polite?.className).toContain("sr-only");
    expect(polite?.textContent).toBe("");

    expect(assertive?.getAttribute("role")).toBe("alert");
    expect(assertive?.getAttribute("aria-live")).toBe("assertive");
    expect(assertive?.getAttribute("aria-atomic")).toBe("true");
    expect(assertive?.className).toContain("sr-only");
    expect(assertive?.textContent).toBe("");

    const buttons = Array.from(host.querySelectorAll("button"));
    const politeBtn = buttons[0];
    const assertiveBtn = buttons[1];

    act(() => {
      politeBtn?.focus();
      politeBtn?.click();
    });
    expect(document.activeElement).toBe(politeBtn);
    const firstText = polite?.textContent ?? "";
    expect(firstText.trim()).toBe("Copied to clipboard");

    // Repeating the same message updates textContent so screen readers re-announce it.
    act(() => {
      politeBtn?.click();
    });
    const secondText = polite?.textContent ?? "";
    expect(secondText.trim()).toBe("Copied to clipboard");
    expect(secondText).not.toBe(firstText);

    act(() => {
      assertiveBtn?.focus();
      assertiveBtn?.click();
    });
    expect(document.activeElement).toBe(assertiveBtn);
    expect(assertive?.textContent?.trim()).toBe("Request failed");
  });

  it("is a safe no-op when useLiveAnnouncer is called outside LiveAnnouncerProvider", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(<AnnouncerTrigger />);
    });

    const btn = host.querySelector("button");
    expect(() => {
      act(() => {
        btn?.click();
      });
    }).not.toThrow();
  });
});
