import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Link, MemoryRouter, Route, Routes } from "react-router";
import type { SharedComment, SharedIssue } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSharedIssueMock = vi.fn<(token: string) => Promise<SharedIssue>>();
const getSharedCommentsMock = vi.fn<(token: string) => Promise<SharedComment[]>>();
const createSharedCommentMock =
  vi.fn<
    (
      token: string,
      input: { guestName: string; guestEmail?: string; body: string; parentCommentId?: string | null },
    ) => Promise<SharedComment>
  >();
let capturedReplayCredentials: RequestCredentials | undefined;
let replayError: Error | null = null;

vi.mock("@tellfix/replay", () => ({
  SessionReplay: (props: { url: string; credentials?: RequestCredentials }) => {
    if (replayError) throw replayError;
    capturedReplayCredentials = props.credentials;
    return createElement("div", { "data-testid": "session-replay", "data-url": props.url });
  },
}));

const { ApiError: MockApiError } = vi.hoisted(() => {
  class ApiError extends Error {
    readonly status: number;
    readonly body: Record<string, unknown>;

    constructor(message: string, status: number, body: Record<string, unknown> = {}) {
      super(message);
      this.name = "ApiError";
      this.status = status;
      this.body = body;
    }
  }
  return { ApiError };
});

vi.mock("../lib/api", () => ({
  ApiError: MockApiError,
  api: {
    getSharedIssue: (token: string) => getSharedIssueMock(token),
    getSharedComments: (token: string) => getSharedCommentsMock(token),
    createSharedComment: (
      token: string,
      input: { guestName: string; guestEmail?: string; body: string; parentCommentId?: string | null },
    ) => createSharedCommentMock(token, input),
  },
  fileText: vi.fn(),
}));

import { pageLabel } from "../lib/issue";
import { SharedReport } from "./SharedReport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

beforeEach(() => {
  getSharedIssueMock.mockReset();
  getSharedCommentsMock.mockReset();
  createSharedCommentMock.mockReset();
  capturedReplayCredentials = undefined;
  replayError = null;
});

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

function renderAt(path: string) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  roots.push(root);
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [path] },
        createElement(
          Routes,
          null,
          createElement(Route, { path: "/share/:token", element: createElement(SharedReport) }),
        ),
      ),
    );
  });
  return host;
}

describe("SharedReport", () => {
  it("renders read-only report with omitted replay credentials and hides reporter card when redacted", async () => {
    getSharedIssueMock.mockResolvedValue({
      id: "iss_1",
      projectName: "Acme Web",
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "high",
      kind: "bug",
      allowGuestComments: false,
      text: "Checkout button freezes after applying promo code",
      session: { key: "session", url: "http://localhost:8787/api/shared/tfs_valid/files/session" },
      screenshot: { key: "screenshot", url: "http://localhost:8787/api/shared/tfs_valid/files/screenshot" },
      audio: {
        key: "audio",
        url: "http://localhost:8787/api/shared/tfs_valid/files/audio",
        mime: "audio/webm",
        transcript: "The checkout button froze after I entered SAVE20.",
        transcriptStatus: "done",
      },
      metadata: {
        url: "https://app.acme.com/checkout",
        title: "Checkout",
        viewport: { width: 1440, height: 900 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: ["TypeError: Cannot read properties of undefined (reading 'applyDiscount')"],
      },
    });

    const host = renderAt("/share/tfs_valid");
    await act(async () => {
      await Promise.resolve();
    });

    expect(getSharedIssueMock).toHaveBeenCalledWith("tfs_valid");
    expect(host.textContent).toContain("Acme Web");
    expect(host.textContent).toContain("Checkout button freezes after applying promo code");
    expect(host.textContent).toContain("The checkout button froze after I entered SAVE20.");
    expect(host.textContent).toContain("Cannot read properties of undefined");
    expect(host.textContent).not.toContain("Reported by");
    expect(capturedReplayCredentials).toBe("omit");
    expect(getSharedCommentsMock).not.toHaveBeenCalled();
    expect(host.querySelector('section[aria-label="Comments"]')).toBeNull();
  });

  it("renders public comments and submits guest replies when allowGuestComments is enabled", async () => {
    getSharedIssueMock.mockResolvedValue({
      id: "iss_comments",
      projectName: "Acme Web",
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "high",
      kind: "bug",
      allowGuestComments: true,
      text: "Checkout button freezes",
      metadata: {
        url: "https://app.acme.com/checkout",
        title: "Checkout",
        viewport: { width: 1440, height: 900 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
      },
    });
    getSharedCommentsMock.mockResolvedValue([
      {
        id: "c_team",
        body: "Thanks for reporting — can you share which browser you used?",
        authorName: "Alex Rivera",
        authorKind: "team",
        createdAt: "2026-12-15T11:00:00Z",
        updatedAt: "2026-12-15T11:00:00Z",
      },
    ]);
    createSharedCommentMock.mockResolvedValue({
      id: "c_guest_new",
      body: "Safari 18 on macOS",
      authorName: "Pat",
      authorKind: "guest",
      createdAt: "2026-12-15T11:05:00Z",
      updatedAt: "2026-12-15T11:05:00Z",
    });

    const host = renderAt("/share/tfs_guest_on");
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getSharedCommentsMock).toHaveBeenCalledWith("tfs_guest_on");
    const section = host.querySelector('section[aria-label="Comments"]')!;
    expect(section).not.toBeNull();
    expect(section.textContent).toContain("Alex Rivera");
    expect(section.textContent).toContain("Team");
    expect(section.textContent).toContain("Thanks for reporting");

    const nameInput = section.querySelector<HTMLInputElement>('input[id="guest-comment-name"]')!;
    const emailInput = section.querySelector<HTMLInputElement>('input[id="guest-comment-email"]')!;
    const bodyInput = section.querySelector<HTMLTextAreaElement>('textarea[id="guest-comment-body"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(nameInput, "Pat");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(emailInput, "pat@acme.test");
      emailInput.dispatchEvent(new Event("input", { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        bodyInput,
        "Safari 18 on macOS",
      );
      bodyInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      section.querySelector<HTMLButtonElement>('button[type="submit"]')?.click();
    });

    expect(createSharedCommentMock).toHaveBeenCalledWith("tfs_guest_on", {
      guestName: "Pat",
      guestEmail: "pat@acme.test",
      body: "Safari 18 on macOS",
    });
    expect(section.textContent).toContain("Safari 18 on macOS");
    expect(section.textContent).toContain("Guest");
    expect(bodyInput.value).toBe("");
  });

  it("targets a root thread for inline reply, submits parentCommentId, and hides Reply on nested replies", async () => {
    getSharedIssueMock.mockResolvedValue({
      id: "iss_thread_reply",
      projectName: "Acme Web",
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "high",
      kind: "bug",
      allowGuestComments: true,
      text: "Checkout button freezes",
      metadata: {
        url: "https://app.acme.com/checkout",
        title: "Checkout",
        viewport: { width: 1440, height: 900 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
      },
    });
    getSharedCommentsMock.mockResolvedValue([
      {
        id: "c_root",
        body: "Thanks for reporting, can you share which browser you used?",
        authorName: "Alex Rivera",
        authorKind: "team",
        createdAt: "2026-12-15T11:00:00Z",
        updatedAt: "2026-12-15T11:00:00Z",
      },
      {
        id: "c_nested",
        parentCommentId: "c_root",
        body: "Safari 18 on macOS",
        authorName: "Pat",
        authorKind: "guest",
        createdAt: "2026-12-15T11:05:00Z",
        updatedAt: "2026-12-15T11:05:00Z",
      },
    ]);
    createSharedCommentMock.mockResolvedValue({
      id: "c_nested_2",
      parentCommentId: "c_root",
      body: "Also happens in Private Browsing",
      authorName: "Pat",
      authorKind: "guest",
      createdAt: "2026-12-15T11:10:00Z",
      updatedAt: "2026-12-15T11:10:00Z",
    });

    const host = renderAt("/share/tfs_thread_reply");
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const section = host.querySelector('section[aria-label="Comments"]')!;
    const replyButtons = [...section.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Reply");
    // Only the root thread renders a Reply button; the nested reply does not.
    expect(replyButtons).toHaveLength(1);

    const bodyInput = section.querySelector<HTMLTextAreaElement>('textarea[id="guest-comment-body"]')!;
    const submitBtn = section.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    expect(bodyInput.placeholder).toBe("Add a comment or extra details…");
    expect(submitBtn.textContent?.trim()).toBe("Post comment");

    act(() => {
      replyButtons[0]?.click();
    });

    expect(document.activeElement).toBe(bodyInput);
    expect(section.textContent).toContain("Replying to Alex Rivera");
    const bannerLabel = [...section.querySelectorAll("span")].find((s) =>
      s.textContent?.includes("Replying to Alex Rivera"),
    );
    expect(bannerLabel?.getAttribute("title")).toBe("Alex Rivera");
    expect(bodyInput.placeholder).toBe("Write a reply…");
    expect(submitBtn.textContent?.trim()).toBe("Post reply");

    const nameInput = section.querySelector<HTMLInputElement>('input[id="guest-comment-name"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(nameInput, "Pat");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        bodyInput,
        "Also happens in Private Browsing",
      );
      bodyInput.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      submitBtn.click();
    });

    expect(createSharedCommentMock).toHaveBeenCalledWith("tfs_thread_reply", {
      guestName: "Pat",
      body: "Also happens in Private Browsing",
      parentCommentId: "c_root",
    });
    expect(section.textContent).toContain("Also happens in Private Browsing");
    expect(section.textContent).not.toContain("Replying to Alex Rivera");
    expect(bodyInput.placeholder).toBe("Add a comment or extra details…");
    expect(submitBtn.textContent?.trim()).toBe("Post comment");
    expect(bodyInput.value).toBe("");
    // Still only one Reply button (the newly posted nested reply has no Reply button).
    expect([...section.querySelectorAll("button")].filter((b) => b.textContent?.trim() === "Reply")).toHaveLength(1);
  });

  it("clears the active reply target via Cancel and Escape and preserves draft on submit error", async () => {
    getSharedIssueMock.mockResolvedValue({
      id: "iss_reply_cancel",
      projectName: "Acme Web",
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "high",
      kind: "bug",
      allowGuestComments: true,
      text: "Checkout button freezes",
      metadata: {
        url: "https://app.acme.com/checkout",
        title: "Checkout",
        viewport: { width: 1440, height: 900 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
      },
    });
    getSharedCommentsMock.mockResolvedValue([
      {
        id: "c_root",
        body: "Can you reproduce this?",
        authorName: "Alex Rivera",
        authorKind: "team",
        createdAt: "2026-12-15T11:00:00Z",
        updatedAt: "2026-12-15T11:00:00Z",
      },
    ]);
    createSharedCommentMock.mockRejectedValueOnce(new MockApiError("Parent comment not found", 404));

    const host = renderAt("/share/tfs_reply_cancel");
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const section = host.querySelector('section[aria-label="Comments"]')!;
    const replyBtn = [...section.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Reply")!;
    const bodyInput = section.querySelector<HTMLTextAreaElement>('textarea[id="guest-comment-body"]')!;
    const nameInput = section.querySelector<HTMLInputElement>('input[id="guest-comment-name"]')!;
    const submitBtn = section.querySelector<HTMLButtonElement>('button[type="submit"]')!;

    // Cancel button clears reply target and restores focus to textarea.
    act(() => {
      replyBtn.click();
    });
    expect(section.textContent).toContain("Replying to Alex Rivera");
    const cancelBtn = [...section.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Cancel")!;
    act(() => {
      cancelBtn.click();
    });
    expect(section.textContent).not.toContain("Replying to Alex Rivera");
    expect(document.activeElement).toBe(bodyInput);
    expect(bodyInput.placeholder).toBe("Add a comment or extra details…");
    expect(submitBtn.textContent?.trim()).toBe("Post comment");

    // Escape key inside the composer also clears reply target.
    act(() => {
      replyBtn.click();
    });
    expect(section.textContent).toContain("Replying to Alex Rivera");
    act(() => {
      bodyInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    });
    expect(section.textContent).not.toContain("Replying to Alex Rivera");

    // Submit failure (e.g. 404 deleted parent) keeps submitError visible and preserves draft text.
    act(() => {
      replyBtn.click();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(nameInput, "Pat");
      nameInput.dispatchEvent(new Event("input", { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        bodyInput,
        "Draft that must stay",
      );
      bodyInput.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      submitBtn.click();
    });
    expect(section.textContent).toContain("Parent comment not found");
    expect(bodyInput.value).toBe("Draft that must stay");
  });

  it("resets the active reply target when the share token changes", async () => {
    const makeIssue = (id: string): SharedIssue => ({
      id,
      projectName: "Acme Web",
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "high",
      kind: "bug",
      allowGuestComments: true,
      text: "Checkout button freezes",
      metadata: {
        url: "https://app.acme.com/checkout",
        title: "Checkout",
        viewport: { width: 1440, height: 900 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
      },
    });
    getSharedIssueMock.mockImplementation((tok) => Promise.resolve(makeIssue(`iss_${tok}`)));
    getSharedCommentsMock.mockImplementation((tok) =>
      Promise.resolve([
        {
          id: `c_${tok}`,
          body: `Comment on ${tok}`,
          authorName: tok === "tfs_first" ? "Alex Rivera" : "Sam Lee",
          authorKind: "team",
          createdAt: "2026-12-15T11:00:00Z",
          updatedAt: "2026-12-15T11:00:00Z",
        },
      ]),
    );

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ["/share/tfs_first"] },
          createElement(Link, { to: "/share/tfs_second", id: "switch-share" }, "Next report"),
          createElement(
            Routes,
            null,
            createElement(Route, { path: "/share/:token", element: createElement(SharedReport) }),
          ),
        ),
      );
    });

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const sectionFirst = host.querySelector('section[aria-label="Comments"]')!;
    const replyBtn = [...sectionFirst.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Reply")!;
    act(() => {
      replyBtn.click();
    });
    expect(sectionFirst.textContent).toContain("Replying to Alex Rivera");

    await act(async () => {
      host.querySelector<HTMLAnchorElement>("#switch-share")?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const sectionSecond = host.querySelector('section[aria-label="Comments"]')!;
    expect(sectionSecond.textContent).toContain("Sam Lee");
    expect(sectionSecond.textContent).not.toContain("Replying to Alex Rivera");
  });

  it("renders InlineRetryError when guest comments fail to load and recovers in place on Retry", async () => {
    getSharedIssueMock.mockResolvedValue({
      id: "iss_comments_retry",
      projectName: "Acme Web",
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "high",
      kind: "bug",
      allowGuestComments: true,
      text: "Checkout button freezes",
      metadata: {
        url: "https://app.acme.com/checkout",
        title: "Checkout",
        viewport: { width: 1440, height: 900 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
      },
    });
    getSharedCommentsMock.mockRejectedValueOnce(new Error("Comments service unavailable")).mockResolvedValueOnce([
      {
        id: "c_retry",
        body: "Recovered comment thread",
        authorName: "Alex Rivera",
        authorKind: "team",
        createdAt: "2026-12-15T11:00:00Z",
        updatedAt: "2026-12-15T11:00:00Z",
      },
    ]);

    const host = renderAt("/share/tfs_comments_retry");
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const section = host.querySelector<HTMLElement>('section[aria-label="Comments"]');
    expect(section).not.toBeNull();
    const alert = section?.querySelector('[role="alert"]');
    expect(alert?.getAttribute("aria-live")).toBe("assertive");
    expect(alert?.textContent).toContain("Comments service unavailable");

    const retryBtn = [...(section?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.trim() === "Retry");
    expect(retryBtn).toBeDefined();
    act(() => {
      retryBtn?.focus();
    });
    await act(async () => {
      retryBtn?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(getSharedIssueMock).toHaveBeenCalledTimes(1);
    expect(getSharedCommentsMock).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(section);
    expect(section?.querySelector('[role="alert"]')).toBeNull();
    expect(section?.textContent).toContain("Recovered comment thread");
  });

  it("shows an unavailable state when the share link is invalid, expired, or revoked", async () => {
    getSharedIssueMock.mockRejectedValue(new MockApiError("Not found", 404));

    const host = renderAt("/share/tfs_revoked");
    await act(async () => {
      await Promise.resolve();
    });

    expect(host.textContent).toContain("Report unavailable");
    expect(host.textContent).toContain("invalid, expired, or has been revoked");
  });

  it("recovers from HTTP 429 rate limits when the guest retries", async () => {
    getSharedIssueMock.mockRejectedValueOnce(new MockApiError("Too many requests", 429)).mockResolvedValueOnce({
      id: "iss_429",
      projectName: "Acme Web",
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "medium",
      kind: "bug",
      allowGuestComments: false,
      text: "Checkout button freezes after applying promo code",
      metadata: {
        url: "https://app.acme.com/checkout",
        title: "Checkout",
        viewport: { width: 1440, height: 900 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
      },
    });

    const host = renderAt("/share/tfs_rate_limited");
    await act(async () => {
      await Promise.resolve();
    });

    expect(host.textContent).toContain("Too many requests. Wait a moment and try again.");
    expect(host.textContent).not.toContain("Report unavailable");

    const retry = [...host.querySelectorAll("button")].find((btn) => btn.textContent?.includes("Try again"));
    expect(retry).toBeDefined();
    await act(async () => {
      retry?.click();
      await Promise.resolve();
    });

    expect(getSharedIssueMock).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Checkout button freezes after applying promo code");
  });

  it("recovers from offline network errors when the guest retries", async () => {
    getSharedIssueMock.mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValueOnce({
      id: "iss_offline",
      projectName: "Acme Web",
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "medium",
      kind: "bug",
      allowGuestComments: false,
      text: "Checkout recovered after reconnect",
      metadata: {
        url: "https://app.acme.com/checkout",
        title: "Checkout",
        viewport: { width: 1440, height: 900 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
      },
    });

    const host = renderAt("/share/tfs_offline");
    await act(async () => {
      await Promise.resolve();
    });

    expect(host.textContent).toContain("Couldn't load this shared report. Check your connection and try again.");
    expect(host.textContent).not.toContain("Report unavailable");

    const retry = [...host.querySelectorAll("button")].find((btn) => btn.textContent?.includes("Try again"));
    expect(retry).toBeDefined();
    await act(async () => {
      retry?.click();
      await Promise.resolve();
    });

    expect(getSharedIssueMock).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("Checkout recovered after reconnect");
  });

  it("isolates SessionReplay render crashes to the replay figure and recovers on retry", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      replayError = new Error("Malformed replay payload");
      getSharedIssueMock.mockResolvedValue({
        id: "iss_crash",
        projectName: "Acme Web",
        createdAt: "2026-12-15T10:42:00Z",
        status: "open",
        priority: "high",
        kind: "bug",
        allowGuestComments: false,
        text: "Checkout button freezes after applying promo code",
        session: { key: "session", url: "http://localhost:8787/api/shared/tfs_crash/files/session" },
        screenshot: { key: "screenshot", url: "http://localhost:8787/api/shared/tfs_crash/files/screenshot" },
        audio: {
          key: "audio",
          url: "http://localhost:8787/api/shared/tfs_crash/files/audio",
          mime: "audio/webm",
          transcript: "Voice note stays readable.",
          transcriptStatus: "done",
        },
        metadata: {
          url: "https://app.acme.com/checkout",
          title: "Checkout",
          viewport: { width: 1440, height: 900 },
          devicePixelRatio: 2,
          userAgent: "Mozilla/5.0",
          language: "en-US",
          timezone: "UTC",
          consoleErrors: ["TypeError: boom"],
        },
      });

      const host = renderAt("/share/tfs_crash");
      await act(async () => {
        await Promise.resolve();
      });

      expect(host.textContent).toContain("Session replay failed: Malformed replay payload");
      expect(host.querySelector('img[alt="Last frame"]')).not.toBeNull();
      expect(host.textContent).toContain("Voice note stays readable.");
      expect(host.textContent).toContain("TypeError: boom");

      replayError = null;
      const retry = [...host.querySelectorAll("button")].find((btn) => btn.textContent?.includes("Try again"));
      expect(retry).toBeDefined();
      act(() => {
        retry?.click();
      });

      expect(host.querySelector('[data-testid="session-replay"]')).not.toBeNull();
      expect(host.textContent).not.toContain("Session replay failed");
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("treats an answer without a report as one that didn't load", async () => {
    for (const body of [null, {}]) {
      getSharedIssueMock.mockResolvedValueOnce(body as unknown as SharedIssue);
      const host = renderAt(`/share/tfs_odd_${String(body)}`);
      await act(async () => {
        await Promise.resolve();
      });
      expect(host.textContent).toContain("Couldn't load this shared report.");
    }
  });

  it("keeps focus on the page when the retry button goes away", async () => {
    getSharedIssueMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const host = renderAt("/share/tfs_focus");
    await act(async () => {
      await Promise.resolve();
    });
    const retry = [...host.querySelectorAll("button")].find((btn) => btn.textContent?.includes("Try again"))!;
    retry.focus();
    await act(async () => {
      retry.click();
      await Promise.resolve();
    });
    expect(document.activeElement?.id).toBe("main-content");
  });

  it("shows short multiline notes in the Note figure with preserved line breaks", async () => {
    const multilineNote = "Applied promo code SAVE20 on checkout.\nPay button stayed unresponsive for 15 seconds.";
    getSharedIssueMock.mockResolvedValue({
      id: "iss_multiline",
      projectName: "Acme Web",
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "medium",
      kind: "bug",
      allowGuestComments: false,
      text: multilineNote,
      metadata: {
        url: "https://app.acme.com/checkout",
        title: "Checkout",
        viewport: { width: 1440, height: 900 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
      },
    });

    const host = renderAt("/share/tfs_multiline");
    await act(async () => {
      await Promise.resolve();
    });

    const heading = host.querySelector("h1");
    expect(heading?.className).toContain("line-clamp-2");

    const noteFigure = [...host.querySelectorAll("figure")].find(
      (fig) => fig.querySelector("h2")?.textContent === "Note",
    );
    expect(noteFigure).toBeDefined();
    const noteParagraph = noteFigure?.querySelector("p");
    expect(noteParagraph?.className).toContain("whitespace-pre-wrap");
    expect(noteParagraph?.textContent).toBe(multilineNote);
  });

  it("keeps the page out of search engines and the token out of the Referer", async () => {
    getSharedIssueMock.mockRejectedValue(new MockApiError("Not found", 404));

    renderAt("/share/tfs_any");
    await act(async () => {
      await Promise.resolve();
    });

    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe("noindex, nofollow");
    expect(document.head.querySelector('meta[name="referrer"]')?.getAttribute("content")).toBe("no-referrer");
  });
});

const APP = {
  platform: "ios",
  title: "CheckoutViewController",
  app: { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" },
} as const;

async function renderSharedUrl(token: string, url: string, metadata: Partial<SharedIssue["metadata"]> = {}) {
  getSharedIssueMock.mockResolvedValue({
    id: `iss_${token}`,
    projectName: "Acme Web",
    createdAt: "2026-12-15T10:42:00Z",
    status: "open",
    priority: "medium",
    kind: "bug",
    allowGuestComments: false,
    text: "Something broke",
    metadata: {
      url,
      title: "Checkout",
      viewport: { width: 1440, height: 900 },
      devicePixelRatio: 2,
      userAgent: "Mozilla/5.0",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: [],
      ...metadata,
    },
  });

  const host = renderAt(`/share/${token}`);
  await act(async () => {
    await Promise.resolve();
  });
  return host;
}

describe("SharedReport page link", () => {
  it("links an http or https page as an external link", async () => {
    for (const [token, url, href] of [
      ["tfs_https", "https://app.example.com/settings?tab=team", "https://app.example.com/settings?tab=team"],
      ["tfs_http", "http://app.example.com/billing", "http://app.example.com/billing"],
      ["tfs_padded", "  https://app.example.com/settings  ", "https://app.example.com/settings"],
      ["tfs_upper", "HTTPS://APP.EXAMPLE.COM/Case", "https://app.example.com/Case"],
    ] as const) {
      const host = await renderSharedUrl(token, url);
      const link = host.querySelector<HTMLAnchorElement>('header a[target="_blank"]');
      expect(link?.getAttribute("href")).toBe(href);
      expect(link?.getAttribute("rel")).toBe("noreferrer");
      expect(link?.textContent).toBe(pageLabel(url));
    }
  });

  it("shows non-HTTP schemes, relative paths, and unparseable values as plain text with no header anchor", async () => {
    for (const [index, url] of [
      "custom-scheme:test",
      "custom-handler://example/test",
      "javascript:alert(1)",
      "  javascript:alert(1)  ",
      "data:text/html,<script>alert(1)</script>",
      "/api/auth/signout",
      "//example.com/path",
      "not a url",
    ].entries()) {
      const host = await renderSharedUrl(`tfs_unsafe_${index}`, url);
      const header = host.querySelector("header");
      expect([...(header?.querySelectorAll("a") ?? [])]).toEqual([]);
      const page = [...(header?.querySelectorAll("span") ?? [])].find((span) => span.textContent === pageLabel(url));
      expect(page).toBeDefined();
      const aside = host.querySelector("aside");
      expect(aside?.textContent).toContain(url);
      expect(aside?.querySelector("a")).toBeNull();
    }
  });

  it("shows a long address in full under Environment", async () => {
    const url = `https://app.acme.com/checkout?${"step=payment&".repeat(8)}`;
    const host = await renderSharedUrl("tfs_long_url", url);

    const value = [...host.querySelectorAll("dd")].find((dd) => dd.textContent === url);
    expect(value?.classList).toContain("break-all");
    expect(value?.classList).not.toContain("truncate");
  });

  it("omits the header link when metadata.url is empty or whitespace", async () => {
    for (const [index, url] of ["", "   "].entries()) {
      const host = await renderSharedUrl(`tfs_empty_${index}`, url);
      const header = host.querySelector("header");
      expect([...(header?.querySelectorAll("a") ?? [])]).toEqual([]);
    }
  });

  it("names an app's screen, linking it only when the app gave a web address", async () => {
    const deep = await renderSharedUrl("tfs_app_deep", "acme://checkout", APP);
    expect([...(deep.querySelector("header")?.querySelectorAll("a") ?? [])]).toEqual([]);
    expect(deep.querySelector("header")?.textContent).toContain("CheckoutViewController");

    const web = await renderSharedUrl("tfs_app_web", "https://acme.test/checkout", APP);
    const link = web.querySelector<HTMLAnchorElement>('header a[target="_blank"]');
    expect(link?.getAttribute("href")).toBe("https://acme.test/checkout");
    expect(link?.textContent).toBe("CheckoutViewController");
  });
});

describe("SharedReport screenshot sizing", () => {
  it("holds the place of crop and full screenshots", async () => {
    getSharedIssueMock.mockResolvedValue({
      id: "iss_shot_sized",
      projectName: "Acme Web",
      allowGuestComments: false,
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "medium",
      kind: "bug",
      text: "Button misaligned",
      crop: { key: "crop", url: "http://localhost:8787/api/shared/tfs_sized/files/crop" },
      region: { x: 10, y: 20, width: 400, height: 250 },
      screenshot: { key: "screenshot", url: "http://localhost:8787/api/shared/tfs_sized/files/screenshot" },
      metadata: {
        url: "https://app.acme.com/checkout",
        title: "Checkout",
        viewport: { width: 1440, height: 900 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
      },
    });

    const host = renderAt("/share/tfs_sized");
    await act(async () => {
      await Promise.resolve();
    });

    const cropBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Enlarge highlighted region"]');
    const cropImg = cropBtn?.querySelector<HTMLImageElement>("img");
    expect(cropBtn?.classList.contains("bg-elevated")).toBe(true);
    expect(cropImg?.getAttribute("width")).toBe("400");
    expect(cropImg?.getAttribute("height")).toBe("250");

    const fullBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Enlarge full screenshot"]');
    const fullImg = fullBtn?.querySelector<HTMLImageElement>("img");
    expect(fullBtn?.classList.contains("bg-elevated")).toBe(true);
    expect(fullImg?.getAttribute("width")).toBe("1440");
    expect(fullImg?.getAttribute("height")).toBe("900");
  });

  it("holds no place when region is missing or viewport is zero", async () => {
    getSharedIssueMock.mockResolvedValue({
      id: "iss_shot_unsized",
      projectName: "Acme Web",
      allowGuestComments: false,
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "medium",
      kind: "bug",
      text: "Button misaligned",
      crop: { key: "crop", url: "http://localhost:8787/api/shared/tfs_unsized/files/crop" },
      screenshot: { key: "screenshot", url: "http://localhost:8787/api/shared/tfs_unsized/files/screenshot" },
      metadata: {
        url: "https://app.acme.com/checkout",
        title: "Checkout",
        viewport: { width: 0, height: 0 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
      },
    });

    const host = renderAt("/share/tfs_unsized");
    await act(async () => {
      await Promise.resolve();
    });

    const cropBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Enlarge highlighted region"]');
    const cropImg = cropBtn?.querySelector<HTMLImageElement>("img");
    expect(cropBtn?.classList.contains("bg-elevated")).toBe(true);
    expect(cropImg?.getAttribute("width")).toBeNull();
    expect(cropImg?.getAttribute("height")).toBeNull();

    const fullBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Enlarge full screenshot"]');
    const fullImg = fullBtn?.querySelector<HTMLImageElement>("img");
    expect(fullBtn?.classList.contains("bg-elevated")).toBe(true);
    expect(fullImg?.getAttribute("width")).toBeNull();
    expect(fullImg?.getAttribute("height")).toBeNull();
  });
});
