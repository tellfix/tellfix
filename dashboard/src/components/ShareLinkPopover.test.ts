import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CreatedIssueShare, IssueShare, IssueShareState } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
    const shareBtn = host.querySelector("button")!;
    await act(async () => {
      shareBtn.click();
    });
    expect(getIssueShareMock).toHaveBeenCalledWith("iss_1");
    expect(host.textContent).toContain("Guest share link");

    // Click 2: Create link (creates and copies automatically)
    const createBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Create link"))!;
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

    const urlInput = host.querySelector<HTMLInputElement>('input[aria-label="Guest share link URL"]');
    expect(urlInput?.value).toBe("https://app.tellfix.dev/share/tfs_abc123");

    // Preview link opens the guest share page in a new tab without leaking referrer
    const previewLink = Array.from(host.querySelectorAll("a")).find((a) => a.textContent?.includes("Preview"));
    expect(previewLink?.getAttribute("href")).toBe("https://app.tellfix.dev/share/tfs_abc123");
    expect(previewLink?.getAttribute("target")).toBe("_blank");
    expect(previewLink?.getAttribute("rel")).toBe("noopener noreferrer");

    // Toggle Include reporter details & Allow guest comments
    const [reporterToggle, guestCommentsToggle] = Array.from(
      host.querySelectorAll<HTMLButtonElement>('button[role="switch"]'),
    );
    expect(reporterToggle?.getAttribute("aria-checked")).toBe("false");
    expect(guestCommentsToggle?.getAttribute("aria-checked")).toBe("false");
    await act(async () => {
      reporterToggle!.click();
    });
    expect(updateIssueShareMock).toHaveBeenCalledWith("iss_1", { includeReporter: true });
    expect(reporterToggle?.getAttribute("aria-checked")).toBe("true");

    await act(async () => {
      guestCommentsToggle!.click();
    });
    expect(updateIssueShareMock).toHaveBeenCalledWith("iss_1", { allowGuestComments: true });
    expect(guestCommentsToggle?.getAttribute("aria-checked")).toBe("true");

    // Revoke link opens confirmation modal; Escape closes only the modal and keeps popover open
    const revokeBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.includes("Revoke link"))!;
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
    expect(host.textContent).toContain("Guest share link");
    expect(revokeIssueShareMock).not.toHaveBeenCalled();

    // Confirming revokes the link
    act(() => {
      revokeBtn.click();
    });
    const confirmRevokeBtn = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[role="dialog"][aria-modal="true"] button'),
    ).find((b) => b.textContent === "Revoke link")!;
    await act(async () => {
      confirmRevokeBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(revokeIssueShareMock).toHaveBeenCalledWith("iss_1");
    expect(cachedShareUrl("iss_1")).toBeNull();
    expect(host.querySelector('input[aria-label="Guest share link URL"]')).toBeNull();
    expect(host.textContent).toContain("Create link");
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
    await act(async () => host.querySelector("button")!.click());
    expect(host.querySelector('input[aria-label="Guest share link URL"]')).toBeNull();
    expect(host.querySelector("a")).toBeNull();
    expect(cachedShareUrl(share.issueId)).toBeNull();
    expect(host.textContent).toContain("New link");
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
    const shareBtn = host.querySelector("button")!;
    await act(async () => {
      shareBtn.click();
    });
    expect(host.textContent).toContain("Revoke link");

    // Close, then a teammate revokes it; opening again asks the server.
    await act(async () => {
      shareBtn.click();
    });
    await act(async () => {
      shareBtn.click();
    });
    expect(getIssueShareMock).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Create link");
    expect(host.textContent).not.toContain("Revoke link");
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

    const newLinkBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "New link");
    expect(newLinkBtn).toBeDefined();
    newLinkBtn?.focus();
    await act(async () => {
      newLinkBtn?.click();
    });

    // InlineConfirm opens without calling createIssueShare
    expect(createIssueShareMock).not.toHaveBeenCalled();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("revokes the existing active share link");
    const cancelBtn = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Cancel");
    expect(document.activeElement).toBe(cancelBtn);

    // First Escape dismisses InlineConfirm without closing the popover and restores focus to New link
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('[role="dialog"]')).not.toBeNull();
    expect(document.activeElement).toBe(newLinkBtn);
    expect(createIssueShareMock).not.toHaveBeenCalled();

    // Second Escape closes the popover
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(host.querySelector('[role="dialog"]')).toBeNull();

    // Re-open, click New link, verify busy state and error retry
    await act(async () => {
      shareBtn?.click();
    });
    const newLinkBtn2 = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "New link");
    await act(async () => {
      newLinkBtn2?.click();
    });

    let rejectFirst: ((err: Error) => void) | null = null;
    createIssueShareMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFirst = reject;
        }),
    );

    const replaceBtn = Array.from(host.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "Replace link",
    );
    const cancelBtn2 = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Cancel");
    expect(replaceBtn).toBeDefined();

    await act(async () => {
      replaceBtn?.click();
    });
    expect(replaceBtn?.textContent?.trim()).toBe("Replacing…");
    expect(replaceBtn?.disabled).toBe(true);
    expect(cancelBtn2?.disabled).toBe(true);

    // Error keeps InlineConfirm open and re-enables buttons
    await act(async () => {
      rejectFirst?.(new Error("Could not replace link"));
    });
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not replace link");
    expect(replaceBtn?.disabled).toBe(false);
    expect(cancelBtn2?.disabled).toBe(false);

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
    expect(host.querySelector('[role="alert"]')).toBeNull();
    const urlInput = host.querySelector<HTMLInputElement>('input[aria-label="Guest share link URL"]');
    expect(urlInput?.value).toBe("https://app.tellfix.dev/share/tfs_new123");
  });
});
