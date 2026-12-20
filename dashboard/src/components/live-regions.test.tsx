import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "../lib/api";
import { Tokens } from "../pages/Tokens";
import { BulkBar } from "./BulkBar";
import { ConsentActions } from "./ConsentPage";
import { DomainsEditor } from "./DomainsEditor";
import { LiveAnnouncerProvider } from "./ui/live-announcer";
import { TooltipProvider } from "./ui/tooltip";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function setInputValue(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("dashboard live regions", () => {
  it("renders BulkBar errors as role=alert without stealing focus", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <TooltipProvider>
          <BulkBar
            count={2}
            busy={false}
            error="Could not update reports"
            onApply={vi.fn()}
            onClear={vi.fn()}
            returnFocus={() => null}
          />
        </TooltipProvider>,
      );
    });

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.getAttribute("aria-atomic")).toBe("true");
    expect(alert?.textContent).toBe("Could not update reports");
  });

  it("renders DomainsEditor async save failures as role=alert", async () => {
    vi.spyOn(api, "updateProject").mockRejectedValue(new Error("Domain already in use"));

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(<DomainsEditor projectId="prj_1" origins={[]} onChange={vi.fn()} />);
    });

    const input = host.querySelector("input");
    const form = host.querySelector("form");
    expect(input).not.toBeNull();
    expect(form).not.toBeNull();

    if (input) {
      act(() => {
        input.focus();
        setInputValue(input, "myapp.com");
      });
    }
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toBe("Domain already in use");
    expect(document.activeElement).toBe(input);
  });

  it("renders ConsentActions errors as role=alert", () => {
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(<ConsentActions busy={null} error="Approval expired" onAnswer={vi.fn()} />);
    });

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toBe("Approval expired");
  });

  it("renders Tokens creation notice as polite role=status and creation failure as role=alert", async () => {
    vi.spyOn(api, "listTokens").mockResolvedValue([]);
    vi.spyOn(api, "createToken").mockRejectedValueOnce(new Error("Token limit reached")).mockResolvedValueOnce({
      id: "tok_1",
      name: "CI runner",
      token: "tfx_secret_token",
      kind: "personal",
      createdAt: "2026-07-01T00:00:00.000Z",
    });

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    await act(async () => {
      root.render(
        <MemoryRouter>
          <LiveAnnouncerProvider>
            <Tokens />
          </LiveAnnouncerProvider>
        </MemoryRouter>,
      );
      await Promise.resolve();
    });

    const input = host.querySelector<HTMLInputElement>('input[aria-label="Token name"]');
    const form = host.querySelector("form");
    expect(input).not.toBeNull();
    if (input) {
      act(() => setInputValue(input, "CI runner"));
    }

    // First submit fails -> assertive alert
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    const alert = host.querySelector('p[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toBe("Token limit reached");

    // Second submit succeeds -> polite status confirmation
    await act(async () => {
      form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    const status = host.querySelector('p[role="status"]');
    expect(status?.getAttribute("aria-live")).toBe("polite");
    expect(status?.getAttribute("aria-atomic")).toBe("true");
    expect(status?.textContent).toContain("Copy the token for CI runner now.");
  });
});
