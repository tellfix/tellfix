import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CreatedIssueShare, IssueShare, IssueShareState } from "@tellfix/shared";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const getIssueShareMock = vi.fn<(id: string) => Promise<IssueShareState>>();
const createIssueShareMock =
  vi.fn<
    (
      id: string,
      input?: { includeReporter?: boolean; allowGuestComments?: boolean; expiresInDays?: number | null },
    ) => Promise<{ share: CreatedIssueShare }>
  >();
const updateIssueShareMock =
  vi.fn<
    (
      id: string,
      patch: { includeReporter?: boolean; allowGuestComments?: boolean; expiresInDays?: number | null },
    ) => Promise<{ share: IssueShare }>
  >();
const revokeIssueShareMock = vi.fn<(id: string) => Promise<{ revoked: boolean }>>();

vi.mock("../lib/api", () => ({
  api: {
    getIssueShare: (id: string) => getIssueShareMock(id),
    createIssueShare: (
      id: string,
      input?: { includeReporter?: boolean; allowGuestComments?: boolean; expiresInDays?: number | null },
    ) => createIssueShareMock(id, input),
    updateIssueShare: (
      id: string,
      patch: { includeReporter?: boolean; allowGuestComments?: boolean; expiresInDays?: number | null },
    ) => updateIssueShareMock(id, patch),
    revokeIssueShare: (id: string) => revokeIssueShareMock(id),
  },
  isAuthRedirect: () => false,
}));

import { cachedShareUrl, rememberShare } from "../lib/ai-handoff";
import { ConfirmProvider } from "./ConfirmProvider";
import { ShareLinkPopover } from "./ShareLinkPopover";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
const writeTextMock = vi.fn<(text: string) => Promise<void>>();

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  getIssueShareMock.mockReset();
  createIssueShareMock.mockReset();
  updateIssueShareMock.mockReset();
  revokeIssueShareMock.mockReset();
  writeTextMock.mockReset();
  writeTextMock.mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: writeTextMock },
    configurable: true,
  });
});

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

function render(issueId: string) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(createElement(ConfirmProvider, null, createElement(ShareLinkPopover, { issueId })));
  });
  return host;
}

function getDialog(): HTMLElement | null {
  return document.body.querySelector<HTMLElement>('[role="dialog"][aria-label="Guest share link"]');
}

// Radix FocusScope schedules onUnmountAutoFocus (which returns focus to the trigger) in setTimeout(..., 0).
async function flushMacrotask(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}

describe("ShareLinkPopover", () => {
  it("creates, copies, previews, toggles reporter details, and revokes a guest share link", async () => {
    getIssueShareMock.mockResolvedValue({ share: null });
    createIssueShareMock.mockResolvedValue({
      share: {
        id: "sh_1",
        issueId: "iss_1",
        includeReporter: false,
        allowGuestComments: false,
        createdAt: "2026-12-17T10:00:00Z",
        expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
        token: "tfs_abc123",
        url: "https://app.tellfix.dev/share/tfs_abc123",
      },
    });
    updateIssueShareMock
      .mockResolvedValueOnce({
        share: {
          id: "sh_1",
          issueId: "iss_1",
          includeReporter: true,
          allowGuestComments: false,
          createdAt: "2026-12-17T10:00:00Z",
          expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
        },
      })
      .mockResolvedValueOnce({
        share: {
          id: "sh_1",
          issueId: "iss_1",
          includeReporter: true,
          allowGuestComments: true,
          createdAt: "2026-12-17T10:00:00Z",
          expiresAt: new Date(Date.now() + 30 * 86400_000).toISOString(),
        },
      });
    revokeIssueShareMock.mockResolvedValue({ revoked: true });

    const host = render("iss_1");

    // Click 1: open Share popover
    const shareBtn = host.querySelector("button");
    if (!shareBtn) throw new Error("Share button not found");
    expect(shareBtn.getAttribute("aria-haspopup")).toBe("dialog");
    expect(shareBtn.getAttribute("aria-expanded")).toBe("false");
    await act(async () => {
      shareBtn.click();
    });
    expect(shareBtn.getAttribute("aria-expanded")).toBe("true");
    expect(getIssueShareMock).toHaveBeenCalledWith("iss_1");
    expect(getDialog()?.textContent).toContain("Guest share link");

    // Click 2: Create link (creates and copies automatically)
    const createBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Create link"),
    );
    if (!createBtn) throw new Error("Create link button not found");
    await act(async () => {
      createBtn.click();
    });
    expect(createIssueShareMock).toHaveBeenCalledWith("iss_1", {
      includeReporter: false,
      allowGuestComments: false,
      expiresInDays: 30,
    });
    expect(writeTextMock).toHaveBeenCalledWith("https://app.tellfix.dev/share/tfs_abc123");
    expect(cachedShareUrl("iss_1")).toBe("https://app.tellfix.dev/share/tfs_abc123");

    const urlInput = document.body.querySelector<HTMLInputElement>('input[aria-label="Guest share link URL"]');
    expect(urlInput?.value).toBe("https://app.tellfix.dev/share/tfs_abc123");

    // Preview link opens the guest share page in a new tab without leaking referrer
    const previewLink = Array.from(document.body.querySelectorAll("a")).find((a) => a.textContent?.includes("Preview"));
    expect(previewLink?.getAttribute("href")).toBe("https://app.tellfix.dev/share/tfs_abc123");
    expect(previewLink?.getAttribute("target")).toBe("_blank");
    expect(previewLink?.getAttribute("rel")).toBe("noopener noreferrer");

    // Toggle Include reporter details & Allow guest comments
    const [reporterToggle, guestCommentsToggle] = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
    );
    if (!reporterToggle) throw new Error("Include reporter toggle not found");
    if (!guestCommentsToggle) throw new Error("Allow guest comments toggle not found");

    const reporterLabelId = reporterToggle.getAttribute("aria-labelledby");
    const reporterDescId = reporterToggle.getAttribute("aria-describedby");
    expect(reporterToggle.getAttribute("aria-label")).toBeNull();
    expect(reporterLabelId).toBeTruthy();
    expect(reporterDescId).toBeTruthy();
    expect(document.getElementById(reporterLabelId!)?.textContent).toBe("Include reporter details");
    expect(document.getElementById(reporterDescId!)?.textContent).toBe(
      "Their identity, custom fields, and request headers and bodies. Hidden by default.",
    );

    const guestLabelId = guestCommentsToggle.getAttribute("aria-labelledby");
    const guestDescId = guestCommentsToggle.getAttribute("aria-describedby");
    expect(guestCommentsToggle.getAttribute("aria-label")).toBeNull();
    expect(guestLabelId).toBeTruthy();
    expect(guestDescId).toBeTruthy();
    expect(document.getElementById(guestLabelId!)?.textContent).toBe("Allow guest comments");
    expect(document.getElementById(guestDescId!)?.textContent).toBe(
      "Let anyone with this link read public replies and post comments. Off by default.",
    );

    expect(reporterToggle.getAttribute("aria-checked")).toBe("false");
    expect(guestCommentsToggle.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      reporterToggle.click();
    });
    expect(updateIssueShareMock).toHaveBeenCalledWith("iss_1", { includeReporter: true });
    expect(reporterToggle.getAttribute("aria-checked")).toBe("true");

    await act(async () => {
      guestCommentsToggle.click();
    });
    expect(updateIssueShareMock).toHaveBeenCalledWith("iss_1", { allowGuestComments: true });
    expect(guestCommentsToggle.getAttribute("aria-checked")).toBe("true");

    // Revoke link opens confirmation modal; Escape closes only the modal and keeps popover open
    const revokeBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Revoke link"),
    );
    if (!revokeBtn) throw new Error("Revoke link button not found");
    act(() => {
      revokeBtn.click();
    });
    expect(revokeIssueShareMock).not.toHaveBeenCalled();
    const modal = host.querySelector<HTMLElement>('[role="dialog"][aria-modal="true"]');
    expect(modal).not.toBeNull();
    expect(modal?.textContent).toContain("Revoke guest share link?");

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(host.querySelector('[role="dialog"][aria-modal="true"]')).toBeNull();
    expect(getDialog()?.textContent).toContain("Guest share link");
    expect(revokeIssueShareMock).not.toHaveBeenCalled();

    // Confirming revokes the link
    act(() => {
      revokeBtn.click();
    });
    const confirmRevokeBtn = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[role="dialog"][aria-modal="true"] button'),
    ).find((b) => b.textContent === "Revoke link");
    if (!confirmRevokeBtn) throw new Error("Confirm revoke button not found");
    await act(async () => {
      confirmRevokeBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(revokeIssueShareMock).toHaveBeenCalledWith("iss_1");
    expect(cachedShareUrl("iss_1")).toBeNull();
    expect(document.body.querySelector('input[aria-label="Guest share link URL"]')).toBeNull();
    expect(getDialog()?.textContent).toContain("Create link");
  });

  it("hides the old URL if a teammate has replaced the link", async () => {
    const share = {
      id: "old",
      issueId: "replaced",
      includeReporter: false,
      allowGuestComments: false,
      createdAt: new Date().toISOString(),
    };
    rememberShare(share.issueId, { ...share, token: "tfs_old", url: "https://example.test/share/tfs_old" });
    getIssueShareMock.mockResolvedValue({ share: { ...share, id: "new" } });
    const host = render(share.issueId);
    const shareBtn = host.querySelector("button");
    if (!shareBtn) throw new Error("Share button not found");
    await act(async () => shareBtn.click());
    expect(document.body.querySelector('input[aria-label="Guest share link URL"]')).toBeNull();
    expect(document.body.querySelector("a")).toBeNull();
    expect(cachedShareUrl(share.issueId)).toBeNull();
    expect(getDialog()?.textContent).toContain("New link");
  });

  it("reloads the link's state each time it opens, so a link revoked elsewhere shows as gone", async () => {
    getIssueShareMock.mockResolvedValueOnce({
      share: {
        id: "sh_2",
        issueId: "iss_2",
        includeReporter: false,
        allowGuestComments: false,
        createdAt: "2026-12-17T10:00:00Z",
      },
    });
    getIssueShareMock.mockResolvedValueOnce({ share: null });

    const host = render("iss_2");
    const shareBtn = host.querySelector("button");
    if (!shareBtn) throw new Error("Share button not found");
    await act(async () => {
      shareBtn.click();
    });
    expect(getDialog()?.textContent).toContain("Revoke link");

    // Close, then a teammate revokes it; opening again asks the server.
    await act(async () => {
      shareBtn.click();
    });
    await act(async () => {
      shareBtn.click();
    });
    expect(getIssueShareMock).toHaveBeenCalledTimes(2);
    expect(getDialog()?.textContent).toContain("Create link");
    expect(getDialog()?.textContent).not.toContain("Revoke link");
  });

  it("returns focus to the Share button when dismissed with Escape", async () => {
    getIssueShareMock.mockResolvedValue({ share: null });
    const host = render("iss_esc");
    const shareBtn = host.querySelector("button");
    if (!shareBtn) throw new Error("Share button not found");

    await act(async () => {
      shareBtn.click();
    });
    expect(getDialog()).not.toBeNull();

    const toggle = document.body.querySelector<HTMLButtonElement>('button[role="switch"]');
    if (!toggle) throw new Error("Include reporter toggle not found");
    act(() => {
      toggle.focus();
    });
    expect(document.activeElement).toBe(toggle);

    await act(async () => {
      toggle.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await flushMacrotask();
    expect(getDialog()).toBeNull();
    expect(shareBtn.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(shareBtn);
  });

  it("closes only the nested Link expires Select on Escape and keeps ShareLinkPopover open", async () => {
    getIssueShareMock.mockResolvedValue({ share: null });
    const host = render("iss_nested_select");
    const shareBtn = host.querySelector("button");
    if (!shareBtn) throw new Error("Share button not found");

    await act(async () => {
      shareBtn.click();
    });
    expect(getDialog()).not.toBeNull();

    const selectTrigger = document.body.querySelector<HTMLButtonElement>(
      'button[role="combobox"][aria-label="Link expires"]',
    );
    if (!selectTrigger) throw new Error("Link expires Select trigger not found");

    await act(async () => {
      selectTrigger.focus();
      selectTrigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[role="listbox"]')).not.toBeNull();

    // First Escape closes only the Select listbox and returns focus to the Select trigger
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    await flushMacrotask();
    expect(document.body.querySelector('[role="listbox"]')).toBeNull();
    expect(getDialog()).not.toBeNull();
    expect(document.activeElement).toBe(selectTrigger);

    // Second Escape closes the ShareLinkPopover and returns focus to the Share button
    await act(async () => {
      selectTrigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await flushMacrotask();
    expect(getDialog()).toBeNull();
    expect(document.activeElement).toBe(shareBtn);
  });

  /** A mouse click as the browser sends it. Radix waits for the click itself. */
  async function press(target: Element) {
    await act(async () => {
      target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0 }));
    });
    await act(async () => {
      target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }));
    });
    await flushMacrotask();
  }

  it("stays open when the revoke question is dismissed by its backdrop, and closes for a click elsewhere", async () => {
    getIssueShareMock.mockResolvedValue({
      share: {
        id: "sh_1",
        issueId: "iss_backdrop",
        includeReporter: false,
        allowGuestComments: false,
        createdAt: "2026-07-01T00:00:00.000Z",
      },
    });
    const host = render("iss_backdrop");
    await act(async () => host.querySelector("button")?.click());
    await flushMacrotask();
    const revoke = [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes("Revoke link"));
    act(() => revoke?.focus());
    await act(async () => revoke?.click());
    const backdrop = document.querySelector('[data-confirm-dialog="true"]');
    if (!backdrop) throw new Error("Revoke question not found");

    await press(backdrop);
    expect(document.querySelector('[data-confirm-dialog="true"]')).toBeNull();
    expect(getDialog()).not.toBeNull();
    expect(revokeIssueShareMock).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(revoke ?? null);

    // Another menu of the page is elsewhere too.
    const menu = document.body.appendChild(document.createElement("div"));
    menu.setAttribute("data-radix-popper-content-wrapper", "");
    await press(menu);
    expect(getDialog()).toBeNull();
  });

  it("leaves focus on an outside focusable element when dismissed by pointer outside", async () => {
    getIssueShareMock.mockResolvedValue({ share: null });
    const host = render("iss_outside");
    const outsideBtn = document.createElement("button");
    outsideBtn.type = "button";
    outsideBtn.textContent = "Outside action";
    document.body.appendChild(outsideBtn);

    const shareBtn = host.querySelector("button");
    if (!shareBtn) throw new Error("Share button not found");

    await act(async () => {
      shareBtn.click();
    });
    expect(getDialog()).not.toBeNull();

    // Simulate pointer focus moving to an outside focusable button
    await act(async () => {
      outsideBtn.dispatchEvent(new Event("pointerdown", { bubbles: true, cancelable: true }));
      outsideBtn.focus();
    });
    await flushMacrotask();
    expect(getDialog()).toBeNull();
    expect(document.activeElement).toBe(outsideBtn);
  });

  it("confirms before replacing an active hidden share link, dismisses inline confirm on Escape before closing popover, and handles busy and error retry", async () => {
    getIssueShareMock.mockResolvedValue({
      share: {
        id: "sh_old",
        issueId: "iss_replace",
        includeReporter: false,
        allowGuestComments: false,
        createdAt: "2026-12-17T10:00:00Z",
      },
    });

    const host = render("iss_replace");
    const shareBtn = host.querySelector("button");
    expect(shareBtn).not.toBeNull();
    await act(async () => {
      shareBtn?.click();
    });

    const newLinkBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "New link",
    );
    expect(newLinkBtn).toBeDefined();
    newLinkBtn?.focus();
    await act(async () => {
      newLinkBtn?.click();
    });

    // InlineConfirm opens without calling createIssueShare
    expect(createIssueShareMock).not.toHaveBeenCalled();
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain(
      "revokes the existing active share link",
    );
    const cancelBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Cancel",
    );
    expect(document.activeElement).toBe(cancelBtn);

    // First Escape dismisses InlineConfirm without closing the popover and restores focus to New link
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
    expect(getDialog()).not.toBeNull();
    expect(document.activeElement).toBe(newLinkBtn);
    expect(createIssueShareMock).not.toHaveBeenCalled();

    // Second Escape closes the popover
    await act(async () => {
      newLinkBtn?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    await flushMacrotask();
    expect(getDialog()).toBeNull();

    // Re-open, click New link, verify busy state and error retry
    await act(async () => {
      shareBtn?.click();
    });
    const newLinkBtn2 = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "New link",
    );
    await act(async () => {
      newLinkBtn2?.focus();
      newLinkBtn2?.click();
    });

    let rejectFirst: ((err: Error) => void) | null = null;
    createIssueShareMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );

    const replaceBtn = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Replace link",
    );
    const cancelBtn2 = Array.from(document.body.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Cancel",
    );
    expect(replaceBtn).toBeDefined();

    await act(async () => {
      replaceBtn?.click();
    });
    expect(replaceBtn?.textContent?.trim()).toBe("Replacing…");
    expect(replaceBtn?.getAttribute("aria-disabled")).toBe("true");
    expect(cancelBtn2?.getAttribute("aria-disabled")).toBe("true");

    // Error keeps InlineConfirm open and re-enables buttons
    await act(async () => {
      rejectFirst?.(new Error("Could not replace link"));
    });
    expect(document.body.querySelector('[role="alert"]')?.textContent).toContain("Could not replace link");
    expect(replaceBtn?.getAttribute("aria-disabled")).toBe("false");
    expect(cancelBtn2?.getAttribute("aria-disabled")).toBe("false");

    // Retry succeeds and shows the new URL
    createIssueShareMock.mockResolvedValueOnce({
      share: {
        id: "sh_new",
        issueId: "iss_replace",
        includeReporter: false,
        allowGuestComments: false,
        createdAt: "2026-12-18T10:00:00Z",
        token: "tfs_new123",
        url: "https://app.tellfix.dev/share/tfs_new123",
      },
    });
    await act(async () => {
      replaceBtn?.click();
    });
    expect(createIssueShareMock).toHaveBeenCalledTimes(2);
    expect(document.body.querySelector('[role="alert"]')).toBeNull();
    const urlInput = document.body.querySelector<HTMLInputElement>('input[aria-label="Guest share link URL"]');
    expect(urlInput?.value).toBe("https://app.tellfix.dev/share/tfs_new123");
    expect(document.activeElement).toBe(urlInput);
  });

  it("renders InlineRetryError when loading share state fails and recovers in place on Retry", async () => {
    getIssueShareMock
      .mockRejectedValueOnce(new Error("Share service unavailable"))
      .mockResolvedValueOnce({ share: null });

    const host = render("iss_retry");
    const shareBtn = host.querySelector("button");
    if (!shareBtn) throw new Error("Share button not found");

    await act(async () => {
      shareBtn.click();
    });

    const dialog = getDialog();
    expect(dialog).not.toBeNull();
    const alert = dialog?.querySelector('[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toContain("Share service unavailable");

    // Settings controls stay disabled until share state loads
    for (const toggle of dialog?.querySelectorAll<HTMLButtonElement>('button[role="switch"]') ?? []) {
      expect(toggle.disabled).toBe(true);
    }
    const expiryTrigger = dialog?.querySelector<HTMLButtonElement>(
      'button[role="combobox"][aria-label="Link expires"]',
    );
    expect(expiryTrigger?.disabled).toBe(true);

    const retryBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find(
      (b) => b.textContent?.trim() === "Retry",
    );
    expect(retryBtn).toBeDefined();
    act(() => {
      retryBtn?.focus();
    });
    await act(async () => {
      retryBtn?.click();
    });

    expect(getIssueShareMock).toHaveBeenCalledTimes(2);
    expect(dialog?.contains(document.activeElement)).toBe(true);
    expect(dialog?.querySelector('[role="alert"]')).toBeNull();
    expect(dialog?.textContent).toContain("Create link");
    for (const toggle of dialog?.querySelectorAll<HTMLButtonElement>('button[role="switch"]') ?? []) {
      expect(toggle.disabled).toBe(false);
    }
    expect(expiryTrigger?.disabled).toBe(false);
  });

  it("renders mutation failures as an alert without a Retry button", async () => {
    getIssueShareMock.mockResolvedValue({ share: null });
    createIssueShareMock.mockRejectedValueOnce(new Error("Could not create link"));

    const host = render("iss_mutation_err");
    const shareBtn = host.querySelector("button");
    if (!shareBtn) throw new Error("Share button not found");

    await act(async () => {
      shareBtn.click();
    });

    const dialog = getDialog();
    const createBtn = Array.from(dialog?.querySelectorAll("button") ?? []).find((b) =>
      b.textContent?.includes("Create link"),
    );
    expect(createBtn).toBeDefined();

    await act(async () => {
      createBtn?.click();
    });

    expect(createIssueShareMock).toHaveBeenCalledTimes(1);
    const alert = dialog?.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("Could not create link");
    expect(Array.from(dialog?.querySelectorAll("button") ?? []).some((b) => b.textContent?.trim() === "Retry")).toBe(
      false,
    );
  });

  it("preserves focus and blocks duplicate clicks on privacy switches while saving", async () => {
    getIssueShareMock.mockResolvedValue({
      share: {
        id: "sh_busy",
        issueId: "iss_busy",
        includeReporter: false,
        allowGuestComments: false,
        createdAt: "2026-12-17T10:00:00Z",
      },
    });

    let resolveReporter: ((res: { share: IssueShare }) => void) | null = null;
    let resolveComments: ((res: { share: IssueShare }) => void) | null = null;
    updateIssueShareMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveReporter = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveComments = resolve;
          }),
      );

    const host = render("iss_busy");
    const shareBtn = host.querySelector("button");
    if (!shareBtn) throw new Error("Share button not found");

    await act(async () => {
      shareBtn.click();
    });

    const [reporterToggle, guestCommentsToggle] = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
    );
    if (!reporterToggle) throw new Error("Include reporter toggle not found");
    if (!guestCommentsToggle) throw new Error("Allow guest comments toggle not found");

    act(() => {
      reporterToggle.focus();
    });
    expect(document.activeElement).toBe(reporterToggle);

    await act(async () => {
      reporterToggle.click();
    });
    expect(updateIssueShareMock).toHaveBeenCalledTimes(1);
    expect(updateIssueShareMock).toHaveBeenLastCalledWith("iss_busy", { includeReporter: true });
    expect(reporterToggle.disabled).toBe(false);
    expect(reporterToggle.getAttribute("aria-disabled")).toBe("true");
    expect(guestCommentsToggle.disabled).toBe(false);
    expect(guestCommentsToggle.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(reporterToggle);

    await act(async () => {
      reporterToggle.click();
      guestCommentsToggle.click();
    });
    expect(updateIssueShareMock).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(reporterToggle);

    await act(async () => {
      resolveReporter?.({
        share: {
          id: "sh_busy",
          issueId: "iss_busy",
          includeReporter: true,
          allowGuestComments: false,
          createdAt: "2026-12-17T10:00:00Z",
        },
      });
    });
    expect(reporterToggle.getAttribute("aria-disabled")).toBeNull();
    expect(guestCommentsToggle.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(reporterToggle);

    act(() => {
      guestCommentsToggle.focus();
    });
    expect(document.activeElement).toBe(guestCommentsToggle);

    await act(async () => {
      guestCommentsToggle.click();
    });
    expect(updateIssueShareMock).toHaveBeenCalledTimes(2);
    expect(updateIssueShareMock).toHaveBeenLastCalledWith("iss_busy", { allowGuestComments: true });
    expect(guestCommentsToggle.disabled).toBe(false);
    expect(guestCommentsToggle.getAttribute("aria-disabled")).toBe("true");
    expect(reporterToggle.disabled).toBe(false);
    expect(reporterToggle.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(guestCommentsToggle);

    await act(async () => {
      guestCommentsToggle.click();
    });
    expect(updateIssueShareMock).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(guestCommentsToggle);

    await act(async () => {
      resolveComments?.({
        share: {
          id: "sh_busy",
          issueId: "iss_busy",
          includeReporter: true,
          allowGuestComments: true,
          createdAt: "2026-12-17T10:00:00Z",
        },
      });
    });
    expect(guestCommentsToggle.getAttribute("aria-disabled")).toBeNull();
    expect(document.activeElement).toBe(guestCommentsToggle);
  });
});
