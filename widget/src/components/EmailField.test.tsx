import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

  it("blocks submission until a valid email is entered when emailMode is required", () => {
    const onSubmit = vi.fn();
    const host = mount(
      <Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} emailMode="required" />,
    );
    const emailInput = host.querySelector<HTMLInputElement>('input[type="email"]')!;
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Send"))!;
    expect(emailInput).not.toBeNull();
    expect(host.textContent).toContain("Your email (required)");
    expect(sendBtn.disabled).toBe(false);

    // Submitting with blank required email reveals error without blur and focuses the email input.
    act(() => sendBtn.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Email is required");
    expect(document.activeElement).toBe(emailInput);
    const errorId = sendBtn.getAttribute("aria-describedby");
    expect(errorId).toBeTruthy();
    expect(document.getElementById(errorId!)?.textContent).toBe("Email is required");

    // Typing an invalid email and pressing Ctrl+Enter without blurring reveals syntax error and focuses input.
    setInputValue(emailInput, "invalid-email");
    act(() => {
      emailInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Enter a valid email address");
    expect(document.activeElement).toBe(emailInput);

    setInputValue(emailInput, "alex@company.com");
    expect(sendBtn.disabled).toBe(false);
    expect(host.textContent).not.toContain("Enter a valid email address");
    act(() => sendBtn.click());
    expect(onSubmit).toHaveBeenCalledWith("", null, "alex@company.com");
  });

  it("submits optional guest name alongside email in Composer", () => {
    const onSubmit = vi.fn();
    const host = mount(
      <Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} emailMode="optional" showName />,
    );
    const emailInput = host.querySelector<HTMLInputElement>('input[type="email"]')!;
    const nameInput = host.querySelector<HTMLInputElement>('input[autocomplete="name"]')!;
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Send"))!;
    expect(nameInput).not.toBeNull();
    expect(host.textContent).toContain("Your email (optional)");

    setInputValue(emailInput, "alex@company.com");
    setInputValue(nameInput, "  Alex Rivera ");
    act(() => sendBtn.click());
    expect(onSubmit).toHaveBeenCalledWith("", null, "alex@company.com", "Alex Rivera");
  });

  it("allows empty email when optional, but blocks invalid non-empty email on submit without blur", () => {
    const onSubmit = vi.fn();
    const host = mount(
      <Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} emailMode="optional" />,
    );
    const emailInput = host.querySelector<HTMLInputElement>('input[type="email"]')!;
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Send"))!;
    expect(sendBtn.disabled).toBe(false);

    setInputValue(emailInput, "not-valid");
    expect(sendBtn.disabled).toBe(false);
    act(() => sendBtn.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Enter a valid email address");
    expect(document.activeElement).toBe(emailInput);
    expect(emailInput.value).toBe("not-valid");

    setInputValue(emailInput, "");
    expect(sendBtn.disabled).toBe(false);
    expect(host.textContent).not.toContain("Enter a valid email address");
    act(() => sendBtn.click());
    expect(onSubmit).toHaveBeenCalledWith("", null);
  });

  it("expands textarea when captureFailed is true and validates empty bug reports on submit", () => {
    const onSubmit = vi.fn();
    const host = mount(<Composer position="bottom-right" onCancel={() => {}} onSubmit={onSubmit} captureFailed />);
    const textarea = host.querySelector("textarea");
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Send"))!;
    expect(textarea).not.toBeNull();
    expect(host.textContent).not.toContain("Prefer to type?");
    expect(sendBtn.disabled).toBe(false);

    act(() => sendBtn.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Add a note or voice clip before sending.");
    expect(document.activeElement).toBe(textarea);
    const errorId = sendBtn.getAttribute("aria-describedby");
    expect(errorId).toBeTruthy();
    expect(document.getElementById(errorId!)?.getAttribute("role")).toBe("alert");

    setInputValue(textarea!, "Checkout crashes");
    expect(host.textContent).not.toContain("Add a note or voice clip before sending.");
    act(() => sendBtn.click());
    expect(onSubmit).toHaveBeenCalledWith("Checkout crashes", null);
  });

  it("enforces required email and passes optional name in FeatureComposer without clearing draft", () => {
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
    const textarea = host.querySelector("textarea")!;
    const emailInput = host.querySelector<HTMLInputElement>('input[type="email"]')!;
    const nameInput = host.querySelector<HTMLInputElement>('input[autocomplete="name"]')!;
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Send idea"))!;
    const blockingBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Blocking me"),
    )!;

    setInputValue(textarea, "Dark mode toggle");
    act(() => blockingBtn.click());
    expect(sendBtn.disabled).toBe(false);

    // Clicking Send idea without required email reveals error, focuses email, and preserves draft.
    act(() => sendBtn.click());
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Email is required");
    expect(document.activeElement).toBe(emailInput);
    expect(textarea.value).toBe("Dark mode toggle");
    expect(blockingBtn.getAttribute("aria-pressed")).toBe("true");

    // Typing an invalid email and pressing Cmd+Enter without blurring keeps focus in email field.
    setInputValue(emailInput, "user@bad");
    act(() => {
      emailInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", metaKey: true, bubbles: true }));
    });
    expect(onSubmit).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Enter a valid email address");
    expect(document.activeElement).toBe(emailInput);

    setInputValue(emailInput, "user@acme.io");
    setInputValue(nameInput, "Jordan");
    expect(sendBtn.disabled).toBe(false);
    act(() => sendBtn.click());
    expect(onSubmit).toHaveBeenCalledWith("Dark mode toggle", null, "critical", "user@acme.io", "Jordan");
  });
});
