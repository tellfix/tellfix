import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Composer } from "./Composer.tsx";
import { FeatureComposer } from "./FeatureComposer.tsx";
import { isEmailReady, isValidEmail, loadReporterEmail, saveReporterEmail } from "../lib/email.ts";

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
  const proto =
    input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  window.sessionStorage.clear();
});

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

describe("widget email helpers", () => {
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

  it("remembers valid email in sessionStorage", () => {
    expect(loadReporterEmail()).toBe("");
    saveReporterEmail("not-an-email");
    expect(loadReporterEmail()).toBe("");
    saveReporterEmail("  visitor@example.com ");
    expect(loadReporterEmail()).toBe("visitor@example.com");
  });
});

describe("Composer email capture", () => {
  it("hides email input when emailMode is off", () => {
    const host = mount(
      <Composer position="bottom-right" onCancel={() => {}} onSubmit={() => {}} emailMode="off" />,
    );
    expect(host.querySelector('input[type="email"]')).toBeNull();
  });

  it("blocks submission until a valid email is entered when emailMode is required", () => {
    const onSubmit = vi.fn();
    const host = mount(
      <Composer
        position="bottom-right"
        onCancel={() => {}}
        onSubmit={onSubmit}
        emailMode="required"
      />,
    );
    const emailInput = host.querySelector<HTMLInputElement>('input[type="email"]')!;
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Send"),
    )!;
    expect(emailInput).not.toBeNull();
    expect(sendBtn.disabled).toBe(true);

    setInputValue(emailInput, "invalid-email");
    act(() => {
      emailInput.focus();
      emailInput.blur();
    });
    expect(sendBtn.disabled).toBe(true);
    expect(host.textContent).toContain("Enter a valid email address");

    setInputValue(emailInput, "alex@company.com");
    expect(sendBtn.disabled).toBe(false);
    act(() => sendBtn.click());
    expect(onSubmit).toHaveBeenCalledWith("", null, "alex@company.com");
  });

  it("allows empty email when optional, but blocks invalid non-empty email", () => {
    const onSubmit = vi.fn();
    const host = mount(
      <Composer
        position="bottom-right"
        onCancel={() => {}}
        onSubmit={onSubmit}
        emailMode="optional"
      />,
    );
    const emailInput = host.querySelector<HTMLInputElement>('input[type="email"]')!;
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Send"),
    )!;
    expect(sendBtn.disabled).toBe(false);

    setInputValue(emailInput, "not-valid");
    expect(sendBtn.disabled).toBe(true);

    setInputValue(emailInput, "");
    expect(sendBtn.disabled).toBe(false);
    act(() => sendBtn.click());
    expect(onSubmit).toHaveBeenCalledWith("", null);
  });

  it("enforces required email in FeatureComposer", () => {
    const onSubmit = vi.fn();
    const host = mount(
      <FeatureComposer
        position="bottom-right"
        onScreenshot={() => {}}
        onRemoveScreenshot={() => {}}
        onCancel={() => {}}
        onSubmit={onSubmit}
        emailMode="required"
      />,
    );
    const textarea = host.querySelector("textarea")!;
    const emailInput = host.querySelector<HTMLInputElement>('input[type="email"]')!;
    const sendBtn = Array.from(host.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Send idea"),
    )!;

    setInputValue(textarea, "Dark mode toggle");
    expect(sendBtn.disabled).toBe(true);

    setInputValue(emailInput, "user@acme.io");
    expect(sendBtn.disabled).toBe(false);
    act(() => sendBtn.click());
    expect(onSubmit).toHaveBeenCalledWith("Dark mode toggle", null, undefined, "user@acme.io");
  });
});
