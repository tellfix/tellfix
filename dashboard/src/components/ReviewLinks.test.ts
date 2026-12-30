import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CreatedReviewLink, ReviewLinks as ReviewLinksState } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api } from "../lib/api";
import { ConfirmProvider } from "./ConfirmProvider";
import { ReviewLinks } from "./ReviewLinks";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function render(node: ReturnType<typeof createElement>) {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  roots.push(root);
  act(() => root.render(createElement(ConfirmProvider, null, node)));
  return host;
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("ReviewLinks", () => {
  it("renders Expired in red, Revoked in stronger text, and Active muted", async () => {
    const state: ReviewLinksState = {
      required: false,
      links: [
        {
          id: "l1",
          name: "Alex Rivera",
          createdAt: "2026-05-01T00:00:00Z",
          expiresAt: "2099-05-01T00:00:00Z",
        },
        {
          id: "l2",
          name: "Sam Patel",
          createdAt: "2026-03-01T00:00:00Z",
          expiresAt: "2020-04-01T00:00:00Z",
        },
        {
          id: "l3",
          name: "Jordan Lee",
          createdAt: "2026-03-01T00:00:00Z",
          revokedAt: "2026-04-01T00:00:00Z",
        },
      ],
    };
    vi.spyOn(api, "listReviewLinks").mockResolvedValue(state);

    const host = render(createElement(ReviewLinks, { projectId: "p1", allowedOrigins: [], admin: true }));
    await flush();

    const badges = Array.from(host.querySelectorAll('[data-slot="badge"]'));
    expect(badges.map((b) => b.textContent)).toEqual(["Active", "Expired", "Revoked"]);
    expect(badges[0]?.className).toContain("text-muted");
    expect(badges[1]?.className).toContain("text-error");
    expect(badges[2]?.className).toContain("text-emphasis");
  });

  it("hides Copy link and shows inline guidance for wildcard origins while preserving the one-time token", async () => {
    vi.spyOn(api, "listReviewLinks").mockResolvedValue({ required: false, links: [] });
    const created: CreatedReviewLink = {
      id: "l-new",
      name: "Dana at Client Co",
      createdAt: "2026-06-01T00:00:00Z",
      token: "tfr_secret_token_123",
    };
    vi.spyOn(api, "createReviewLink").mockResolvedValue(created);

    const host = render(
      createElement(ReviewLinks, {
        projectId: "p1",
        allowedOrigins: ["https://*.myapp.com", "http://localhost:*"],
        admin: true,
      }),
    );
    await flush();

    const nameInput = host.querySelector<HTMLInputElement>('input[aria-label="Reviewer name"]')!;
    act(() => setInputValue(nameInput, "Dana at Client Co"));

    const form = host.querySelector("form")!;
    await act(async () => {
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    const pageInput = host.querySelector<HTMLInputElement>('input[aria-label="Page the link opens"]')!;
    expect(pageInput.value).toBe("");
    expect(host.textContent).toContain("Wildcard origins like *.myapp.com cannot be used directly.");
    expect(host.querySelector('[aria-label="New review link"]')?.textContent).toContain(
      "Enter a concrete http:// or https:// page URL above to build the link.",
    );
    expect(host.textContent).not.toContain("Copy link");

    // Typing a wildcard URL still hides Copy link and keeps guidance visible
    act(() => setInputValue(pageInput, "https://*.myapp.com/"));
    expect(host.textContent).not.toContain("Copy link");
    expect(host.textContent).toContain("Wildcard origins like *.myapp.com cannot be used directly.");

    // Typing a concrete URL reveals the Copy link button with the preserved secret token
    act(() => setInputValue(pageInput, "https://staging.myapp.com/"));
    expect(host.querySelector('[aria-label="New review link"]')?.textContent).toBe(
      "https://staging.myapp.com/?tellfix_review=tfr_secret_token_123",
    );
    expect(host.textContent).toContain("Copy link");
  });

  it("confirms before enabling link-only mode with zero active links and shows inline lockout warning", async () => {
    vi.spyOn(api, "listReviewLinks").mockResolvedValue({ required: false, links: [] });
    const setRequiredSpy = vi.spyOn(api, "setReviewLinksRequired").mockResolvedValue({ required: true });

    const host = render(createElement(ReviewLinks, { projectId: "p1", allowedOrigins: [], admin: true }));
    await flush();

    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    expect(checkbox.checked).toBe(false);

    // Canceling leaves the checkbox unchecked and skips the API call
    act(() => checkbox.click());
    const modal = host.querySelector<HTMLElement>('[role="dialog"]');
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toMatch(/No active review links exist/i);
    const cancelBtn = Array.from(modal!.querySelectorAll<HTMLButtonElement>("button")).find(
      (b) => b.textContent === "Cancel",
    )!;
    act(() => cancelBtn.click());
    expect(checkbox.checked).toBe(false);
    expect(setRequiredSpy).not.toHaveBeenCalled();

    // Confirming enables link-only mode and renders the inline lockout warning
    vi.spyOn(api, "listReviewLinks").mockResolvedValue({ required: true, links: [] });
    act(() => checkbox.click());
    const confirmBtn = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')).find(
      (b) => b.textContent === "Enable link-only mode",
    )!;
    await act(async () => {
      confirmBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(setRequiredSpy).toHaveBeenCalledWith("p1", true);
    expect(checkbox.checked).toBe(true);
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.className).toContain("text-error");
    expect(alert?.textContent).toContain("No active review links exist.");
    expect(alert?.textContent).toContain("Create a link above");
  });

  it("doesn't tell a member to do what only an admin can about the lockout", async () => {
    vi.spyOn(api, "listReviewLinks").mockResolvedValue({ required: true, links: [] });

    const host = render(createElement(ReviewLinks, { projectId: "p1", allowedOrigins: [], admin: false }));
    await flush();

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("No active review links exist.");
    expect(alert?.textContent).not.toContain("Create a link above");
  });

  it("warns in the revoke prompt when revoking the last active link while link-only mode is enabled", async () => {
    vi.spyOn(api, "listReviewLinks").mockResolvedValue({
      required: true,
      links: [
        {
          id: "l-active",
          name: "Alex Rivera",
          createdAt: "2026-05-01T00:00:00Z",
          expiresAt: "2099-05-01T00:00:00Z",
        },
        {
          id: "l-expired",
          name: "Sam Patel",
          createdAt: "2026-03-01T00:00:00Z",
          expiresAt: "2020-04-01T00:00:00Z",
        },
      ],
    });
    const revokeSpy = vi.spyOn(api, "revokeReviewLink").mockResolvedValue({
      id: "l-active",
      name: "Alex Rivera",
      createdAt: "2026-05-01T00:00:00Z",
      revokedAt: "2026-06-01T00:00:00Z",
    });
    const host = render(createElement(ReviewLinks, { projectId: "p1", allowedOrigins: [], admin: true }));
    await flush();

    // No lockout warning while an active link still exists
    expect(host.querySelector('[role="alert"]')).toBeNull();

    // Revoking the expired link uses the normal prompt
    const revokeExpired = host.querySelector<HTMLButtonElement>('button[aria-label="Revoke Sam Patel"]')!;
    act(() => revokeExpired.click());
    let modal = host.querySelector<HTMLElement>('[role="dialog"]');
    expect(modal?.textContent).toContain("Revoke Sam Patel's link?");
    expect(modal?.textContent).toContain("It stops working at once.");
    act(() => {
      Array.from(modal!.querySelectorAll<HTMLButtonElement>("button"))
        .find((b) => b.textContent === "Cancel")!
        .click();
    });

    // Revoking the last active link warns about lockout
    const revokeActive = host.querySelector<HTMLButtonElement>('button[aria-label="Revoke Alex Rivera"]')!;
    act(() => revokeActive.click());
    modal = host.querySelector<HTMLElement>('[role="dialog"]');
    expect(modal?.textContent).toMatch(/No active review links will remain/i);
    expect(revokeSpy).not.toHaveBeenCalled();
  });

  it("links the link-only checkbox helper text via aria-describedby", async () => {
    vi.spyOn(api, "listReviewLinks").mockResolvedValue({ required: false, links: [] });

    const host = render(createElement(ReviewLinks, { projectId: "p1", allowedOrigins: [], admin: true }));
    await flush();

    const checkbox = host.querySelector<HTMLInputElement>('input[type="checkbox"]');
    const describedBy = checkbox?.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const description = describedBy ? document.getElementById(describedBy) : null;
    expect(description?.textContent).toBe(
      "Everyone else sees no widget, and reports without a working link are refused.",
    );
  });
});
