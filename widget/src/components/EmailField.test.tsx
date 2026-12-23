import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommentOverlay } from "./CommentOverlay.tsx";
import { Composer } from "./Composer.tsx";
import { FeatureComposer } from "./FeatureComposer.tsx";
import { readConfig } from "../lib/config.ts";
import {
  isEmailReady,
  isValidEmail,
  loadReporterEmail,
  loadReporterName,
  saveReporterEmail,
  saveReporterName,
} from "../lib/email.ts";
import { popoverFitClass } from "../lib/position.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

function mount(node: React.ReactElement) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(node));
  return host;
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

describe("widget email and name helpers", () => {
  it("validates email syntax and readiness per mode", () => {
    expect(isValidEmail("user@example.com")).toBe(true);
    expect(isValidEmail("bad@")).toBe(false);
    expect(isEmailReady("off", "")).toBe(true);
    expect(isEmailReady("optional", "")).toBe(true);
    expect(isEmailReady("optional", "bad")).toBe(false);
    expect(isEmailReady("optional", "a@b.co")).toBe(true);
    expect(isEmailReady("required", "")).toBe(false);
    expect(isEmailReady("required", "a@b.co")).toBe(true);
  });

  it("remembers valid email and name in localStorage scoped per project", () => {
    expect(loadReporterEmail("pk_proj_a")).toBe("");
    saveReporterEmail("not-an-email", "pk_proj_a");
    expect(loadReporterEmail("pk_proj_a")).toBe("");
    saveReporterEmail("  visitor@example.com ", "pk_proj_a");
    expect(loadReporterEmail("pk_proj_a")).toBe("visitor@example.com");
    expect(loadReporterEmail("pk_proj_b")).toBe("");

    saveReporterName("  Alex Rivera  ", "pk_proj_a");
    expect(loadReporterName("pk_proj_a")).toBe("Alex Rivera");
    expect(loadReporterName("pk_proj_b")).toBe("");
  });

  it("reads data-email and data-name script overrides", () => {
    const script = document.createElement("script");
    script.dataset.project = "pk_live_1";
    script.dataset.endpoint = "https://api.tellfix.test/ingest";
    script.dataset.email = "required";
    script.dataset.name = "on";
    expect(readConfig(script)).toMatchObject({ emailCapture: "required", nameCapture: true });

    script.dataset.name = "off";
    expect(readConfig(script)).toMatchObject({ nameCapture: false });

    delete script.dataset.name;
    expect(readConfig(script)?.nameCapture).toBeUndefined();
  });
});

describe("Composer email and name capture", () => {
  it("hides email and name inputs when disabled", () => {
    const host = mount(<Composer position="bottom-right" onCancel={() => {}} onSubmit={() => {}} emailMode="off" />);
    expect(host.querySelector('input[type="email"]')).toBeNull();
    expect(host.querySelector('input[autocomplete="name"]')).toBeNull();
  });

  it("labels required and optional email fields clearly and validates on blur", () => {
    const reqHost = mount(
      <Composer position="bottom-right" onCancel={() => {}} onSubmit={() => {}} emailMode="required" />,
    );
    const reqLabel = reqHost.querySelector("label");
    expect(reqLabel?.textContent).toBe("Your email (required)");
    const reqInput = reqHost.querySelector<HTMLInputElement>('input[type="email"]');
    expect(reqInput).not.toBeNull();
    act(() => {
      reqInput?.focus();
      reqInput?.blur();
    });
    expect(reqHost.querySelector('[role="alert"]')?.textContent).toBe("Email is required");

    const optHost = mount(
      <Composer position="bottom-right" onCancel={() => {}} onSubmit={() => {}} emailMode="optional" />,
    );
    expect(optHost.querySelector("label")?.textContent).toBe("Your email (optional)");
  });

  it("validates required email on Send click and Cmd/Ctrl+Enter, focuses the input, and clears live once valid", () => {
    const onSubmit = vi.fn();
    const host = mount(
      <Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} emailMode="required" />,
    );
    const emailInput = host.querySelector<HTMLInputElement>('input[type="email"]');
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Send"));
    expect(emailInput).not.toBeNull();
    expect(sendBtn).toBeDefined();
    if (!emailInput || !sendBtn) return;

    // The whole field scrolls into view, with its message already in it.
    const scrollSpy = vi.fn(function (this: HTMLElement) {
      expect(this.querySelector('[role="alert"]')).not.toBeNull();
    });
    emailInput.parentElement!.scrollIntoView = scrollSpy;

    // Send stays enabled for email validation; clicking reveals the error and focuses the email field.
    expect(sendBtn.disabled).toBe(false);
    expect(host.querySelector('[role="alert"]')).toBeNull();

    act(() => sendBtn.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Email is required");
    expect(emailInput.getAttribute("aria-invalid")).toBe("true");
    expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest" });
    expect(document.activeElement).toBe(emailInput);
    const errorId = sendBtn.getAttribute("aria-describedby");
    expect(errorId).toBeTruthy();
    expect(errorId ? document.getElementById(errorId)?.textContent : null).toBe("Email is required");

    // Typing an invalid address updates the message live; Cmd/Ctrl+Enter re-focuses without submitting.
    setInputValue(emailInput, "invalid-email");
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Enter a valid email address");
    scrollSpy.mockClear();
    act(() => {
      sendBtn.focus();
      sendBtn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest" });
    expect(document.activeElement).toBe(emailInput);

    // Correcting the address clears the alert immediately and allows submission.
    setInputValue(emailInput, "alex@company.com");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(emailInput.getAttribute("aria-invalid")).toBeNull();
    act(() => sendBtn.click());
    expect(onSubmit).toHaveBeenCalledWith("", null, "alex@company.com");
  });

  it("submits optional guest name alongside email in Composer", () => {
    const onSubmit = vi.fn();
    const host = mount(
      <Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} emailMode="optional" showName />,
    );
    const emailInput = host.querySelector<HTMLInputElement>('input[type="email"]');
    const nameInput = host.querySelector<HTMLInputElement>('input[autocomplete="name"]');
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Send"));
    expect(emailInput).not.toBeNull();
    expect(nameInput).not.toBeNull();
    expect(host.textContent).toContain("Your email (optional)");
    expect(sendBtn).toBeDefined();
    if (!emailInput || !nameInput || !sendBtn) return;

    setInputValue(emailInput, "alex@company.com");
    setInputValue(nameInput, "  Alex Rivera ");
    act(() => sendBtn.click());
    expect(onSubmit).toHaveBeenCalledWith("", null, "alex@company.com", "Alex Rivera");
  });

  it("allows empty email when optional, and validates invalid non-empty email on submit", () => {
    const onSubmit = vi.fn();
    const host = mount(
      <Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} emailMode="optional" />,
    );
    const emailInput = host.querySelector<HTMLInputElement>('input[type="email"]');
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Send"));
    expect(emailInput).not.toBeNull();
    expect(sendBtn).toBeDefined();
    if (!emailInput || !sendBtn) return;

    expect(sendBtn.disabled).toBe(false);

    setInputValue(emailInput, "not-valid");
    expect(sendBtn.disabled).toBe(false);
    act(() => sendBtn.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Enter a valid email address");
    expect(document.activeElement).toBe(emailInput);
    expect(emailInput.value).toBe("not-valid");

    setInputValue(emailInput, "");
    expect(sendBtn.disabled).toBe(false);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    act(() => sendBtn.click());
    expect(onSubmit).toHaveBeenCalledWith("", null);
  });

  it("expands textarea when captureFailed is true and validates empty bug reports on submit", () => {
    const onSubmit = vi.fn();
    const host = mount(<Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} captureFailed />);
    const textarea = host.querySelector("textarea");
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Send"));
    expect(textarea).not.toBeNull();
    expect(sendBtn).toBeDefined();
    if (!textarea || !sendBtn) return;
    expect(host.textContent).not.toContain("Prefer to type?");
    expect(sendBtn.disabled).toBe(false);

    act(() => sendBtn.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Add a note or voice clip before sending.");
    expect(document.activeElement).toBe(textarea);
    const errorId = sendBtn.getAttribute("aria-describedby");
    expect(errorId).toBeTruthy();
    expect(errorId ? document.getElementById(errorId)?.getAttribute("role") : null).toBe("alert");

    setInputValue(textarea, "Checkout crashes");
    expect(host.textContent).not.toContain("Add a note or voice clip before sending.");
    act(() => sendBtn.click());
    expect(onSubmit).toHaveBeenCalledWith("Checkout crashes", null);
  });

  it("validates required email on submit and Cmd/Ctrl+Enter in FeatureComposer without clearing draft", () => {
    const onSubmit = vi.fn();
    const host = mount(
      <FeatureComposer
        position="bottom-right"
        onScreenshot={() => {}}
        onRemoveScreenshot={() => {}}
        onCancel={() => {}}
        onSubmit={onSubmit}
        emailMode="required"
        showName
      />,
    );
    const textarea = host.querySelector("textarea");
    const emailInput = host.querySelector<HTMLInputElement>('input[type="email"]');
    const nameInput = host.querySelector<HTMLInputElement>('input[autocomplete="name"]');
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Send idea"));
    const blockingBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Blocking me"));
    expect(textarea).not.toBeNull();
    expect(emailInput).not.toBeNull();
    expect(nameInput).not.toBeNull();
    expect(sendBtn).toBeDefined();
    expect(blockingBtn).toBeDefined();
    if (!textarea || !emailInput || !nameInput || !sendBtn || !blockingBtn) return;

    // The whole field scrolls into view, with its message already in it.
    const scrollSpy = vi.fn(function (this: HTMLElement) {
      expect(this.querySelector('[role="alert"]')).not.toBeNull();
    });
    emailInput.parentElement!.scrollIntoView = scrollSpy;

    // Send idea stays clickable even while content is empty.
    expect(sendBtn.disabled).toBe(false);

    setInputValue(textarea, "Dark mode toggle");
    act(() => blockingBtn.click());
    expect(sendBtn.disabled).toBe(false);

    // Cmd/Ctrl+Enter reveals the required error, focuses the email field, and preserves draft.
    act(() => {
      textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Email is required");
    expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest" });
    expect(document.activeElement).toBe(emailInput);
    expect(textarea.value).toBe("Dark mode toggle");
    expect(blockingBtn.getAttribute("aria-pressed")).toBe("true");

    // Typing an invalid email and pressing Cmd+Enter without blurring keeps focus in email field.
    setInputValue(emailInput, "user@bad");
    act(() => {
      emailInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Enter a valid email address");
    expect(document.activeElement).toBe(emailInput);

    // Fixing the email clears the error and submits with optional name.
    setInputValue(emailInput, "user@acme.io");
    setInputValue(nameInput, "Jordan");
    expect(host.querySelector('[role="alert"]')).toBeNull();
    act(() => sendBtn.click());
    expect(onSubmit).toHaveBeenCalledWith("Dark mode toggle", null, "critical", "user@acme.io", "Jordan");
  });

  it("validates email on submit in CommentOverlay, keeps Send comment pinned below a scrollable body, and repositions on resize", () => {
    let roCallback: ResizeObserverCallback | null = null;
    const disconnectSpy = vi.fn();
    class FakeResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        roCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {
        disconnectSpy();
      }
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    const prevHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { value: 480, configurable: true });

    const target = document.createElement("button");
    target.textContent = "Upgrade to Team plan";
    target.getBoundingClientRect = () =>
      ({ left: 100, top: 200, width: 160, height: 36, right: 260, bottom: 236, x: 100, y: 200 }) as DOMRect;
    document.body.appendChild(target);

    const onSubmit = vi.fn();
    try {
      const host = mount(
        <CommentOverlay
          onPick={() => ({ element: 'button "Upgrade to Team plan"', quote: "Upgrade to Team plan" })}
          onUnpick={() => {}}
          onSubmit={onSubmit}
          onCancel={() => {}}
          emailMode="required"
          showName
        />,
      );
      host.setAttribute("data-tellfix-host", "");

      act(() => target.click());

      const dialog = host.querySelector<HTMLElement>('[role="dialog"]');
      expect(dialog).not.toBeNull();
      if (!dialog) return;

      // Flex-column dialog capped to safe viewport height with a scrollable body and pinned footer.
      expect(dialog.className).toContain("flex-col");
      expect(dialog.className).toContain(popoverFitClass());
      const scrollBody = dialog.querySelector<HTMLElement>(".overflow-y-auto.overscroll-contain");
      expect(scrollBody).not.toBeNull();
      expect(scrollBody?.className).toContain("min-h-20");
      expect(scrollBody?.className).toContain("flex-1");

      const textarea = dialog.querySelector("textarea");
      const emailInput = dialog.querySelector<HTMLInputElement>('input[type="email"]');
      const sendBtn = Array.from(dialog.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Send comment"),
      );
      expect(textarea).not.toBeNull();
      expect(emailInput).not.toBeNull();
      expect(sendBtn).toBeDefined();
      if (!textarea || !emailInput || !sendBtn) return;

      expect(sendBtn.className).toContain("shrink-0");
      expect(sendBtn.disabled).toBe(false);

      // The whole field scrolls into view, with its message already in it.
      const scrollSpy = vi.fn(function (this: HTMLElement) {
        expect(this.querySelector('[role="alert"]')).not.toBeNull();
      });
      emailInput.parentElement!.scrollIntoView = scrollSpy;

      setInputValue(textarea, "Button wraps awkwardly on narrow screens");
      expect(sendBtn.disabled).toBe(false);

      // Clicking Send comment with an invalid email reveals the alert and focuses the email field.
      setInputValue(emailInput, "alex@company");
      act(() => sendBtn.click());
      expect(onSubmit).not.toHaveBeenCalled();
      expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("Enter a valid email address");
      expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest" });
      expect(document.activeElement).toBe(emailInput);

      // Simulate ResizeObserver firing after the error expands the popover height.
      dialog.getBoundingClientRect = () =>
        ({ left: 100, top: 244, width: 320, height: 420, right: 420, bottom: 664, x: 100, y: 244 }) as DOMRect;
      act(() => {
        roCallback?.([], {} as ResizeObserver);
      });
      // placePopover clamps top to viewport.height - height - 8 = 480 - 420 - 8 = 52px.
      expect(dialog.style.top).toBe("52px");

      // A press on the popover holds it still until the click is through.
      vi.useFakeTimers();
      dialog.getBoundingClientRect = () => ({ left: 100, top: 52, width: 320, height: 440 }) as DOMRect;
      act(() => {
        dialog.dispatchEvent(new Event("pointerdown", { bubbles: true }));
        roCallback?.([], {} as ResizeObserver);
      });
      expect(dialog.style.top).toBe("52px");
      act(() => {
        window.dispatchEvent(new Event("pointerup"));
        vi.runAllTimers();
      });
      vi.useRealTimers();
      expect(dialog.style.top).toBe("32px");

      // Correcting the email clears the error and submits cleanly.
      setInputValue(emailInput, "alex@company.com");
      expect(dialog.querySelector('[role="alert"]')).toBeNull();
      act(() => {
        textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
      });
      expect(onSubmit).toHaveBeenCalledWith("Button wraps awkwardly on narrow screens", null, "alex@company.com");

      act(() => roots.splice(0).forEach((r) => r.unmount()));
      expect(disconnectSpy).toHaveBeenCalled();
    } finally {
      Object.defineProperty(window, "innerHeight", { value: prevHeight, configurable: true });
      vi.unstubAllGlobals();
      target.remove();
    }
  });
});
