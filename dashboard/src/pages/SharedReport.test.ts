import { act, createElement, useEffect, useImperativeHandle, type Ref } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Link, MemoryRouter, Route, Routes, useNavigate } from "react-router";
import type { SessionReplayHandle, SessionReplayMarker, SessionReplayMeta } from "@tellfix/replay";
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
const seekReplayMock = vi.fn<(ms: number) => void>();
let capturedReplayCredentials: RequestCredentials | undefined;
let capturedReplayMarkers: readonly SessionReplayMarker[] | undefined;
let capturedOnReplayMeta: ((meta: SessionReplayMeta) => void) | undefined;
let capturedOnReplayTimeChange: ((ms: number) => void) | undefined;
let replayError: Error | null = null;

vi.mock("@tellfix/replay", () => ({
  SessionReplay: (props: {
    ref?: Ref<SessionReplayHandle>;
    url: string;
    credentials?: RequestCredentials;
    onMeta?: (meta: SessionReplayMeta) => void;
    onTimeChange?: (ms: number) => void;
    markers?: readonly SessionReplayMarker[];
  }) => {
    useImperativeHandle(props.ref, () => ({ seek: seekReplayMock }), []);
    if (replayError) throw replayError;
    capturedReplayCredentials = props.credentials;
    capturedReplayMarkers = props.markers;
    capturedOnReplayMeta = props.onMeta;
    capturedOnReplayTimeChange = props.onTimeChange;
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
  seekReplayMock.mockReset();
  capturedReplayCredentials = undefined;
  capturedReplayMarkers = undefined;
  capturedOnReplayMeta = undefined;
  capturedOnReplayTimeChange = undefined;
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
      whiteLabel: false,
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
      whiteLabel: false,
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
      whiteLabel: false,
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
      whiteLabel: false,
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
    // Not the Escape that closes an input method's suggestions, though.
    act(() => {
      bodyInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", isComposing: true, bubbles: true, cancelable: true }),
      );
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

    // Cancelling the reply takes its error away, and still keeps the draft.
    act(() => {
      [...section.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Cancel")!.click();
    });
    expect(section.textContent).not.toContain("Parent comment not found");
    expect(bodyInput.value).toBe("Draft that must stay");
  });

  describe.each(["comment", "reply"] as const)("keyboard focus while posting a %s", (kind) => {
    /** A filled-in form with focus on its submit button, and the answer to its post still to come. */
    async function renderFilledForm() {
      getSharedIssueMock.mockResolvedValue({
        id: "iss_focus",
        projectName: "Acme Web",
        createdAt: "2026-12-15T10:42:00Z",
        status: "open",
        priority: "high",
        kind: "bug",
        allowGuestComments: true,
        whiteLabel: false,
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
      let succeed!: (comment: SharedComment) => void;
      let fail!: (error: Error) => void;
      createSharedCommentMock.mockReturnValue(
        new Promise<SharedComment>((resolve, reject) => {
          succeed = resolve;
          fail = reject;
        }),
      );

      const host = renderAt("/share/tfs_focus");
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const section = host.querySelector('section[aria-label="Comments"]')!;
      const form = section.querySelector("form")!;
      const nameInput = form.querySelector<HTMLInputElement>("#guest-comment-name")!;
      const emailInput = form.querySelector<HTMLInputElement>("#guest-comment-email")!;
      const bodyInput = form.querySelector<HTMLTextAreaElement>("#guest-comment-body")!;
      const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
      if (kind === "reply") {
        act(() => section.querySelector<HTMLButtonElement>('button[aria-label="Reply to Alex Rivera"]')!.click());
      }
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(nameInput, "Pat");
        nameInput.dispatchEvent(new Event("input", { bubbles: true }));
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(bodyInput, "Every time");
        bodyInput.dispatchEvent(new Event("input", { bubbles: true }));
      });
      act(() => submitBtn.focus());
      return { section, form, fields: [nameInput, emailInput, bodyInput], bodyInput, submitBtn, succeed, fail };
    }

    const created: SharedComment = {
      id: "c_new",
      ...(kind === "reply" && { parentCommentId: "c_root" }),
      body: "Every time",
      authorName: "Pat",
      authorKind: "guest",
      createdAt: "2026-12-15T11:10:00Z",
      updatedAt: "2026-12-15T11:10:00Z",
    };

    it("blocks a second submit without disabling anything, then moves focus to the comment box", async () => {
      const { form, fields, bodyInput, submitBtn, succeed } = await renderFilledForm();

      await act(async () => submitBtn.click());
      // A browser takes focus from a disabled control; jsdom doesn't, so check for the attribute.
      expect([...fields, submitBtn].filter((control) => control.disabled)).toEqual([]);
      expect(fields.map((field) => field.readOnly)).toEqual([true, true, true]);
      expect(submitBtn.getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement).toBe(submitBtn);

      await act(async () => {
        submitBtn.click();
        form.requestSubmit();
      });
      expect(createSharedCommentMock).toHaveBeenCalledTimes(1);

      await act(async () => succeed(created));
      expect(bodyInput.value).toBe("");
      expect(document.activeElement).toBe(bodyInput);
      expect(fields.map((field) => field.readOnly)).toEqual([false, false, false]);
    });

    it("keeps focus on the submit button after a failed post, ready to retry", async () => {
      const { section, bodyInput, submitBtn, fail } = await renderFilledForm();

      await act(async () => submitBtn.click());
      expect(submitBtn.disabled).toBe(false);
      await act(async () => fail(new MockApiError("Couldn't post that", 500)));

      expect(section.textContent).toContain("Couldn't post that");
      expect(document.activeElement).toBe(submitBtn);
      expect(submitBtn.disabled).toBe(false);
      expect(submitBtn.getAttribute("aria-disabled")).toBe("false");

      createSharedCommentMock.mockResolvedValue(created);
      await act(async () => submitBtn.click());
      expect(createSharedCommentMock).toHaveBeenCalledTimes(2);
      expect(document.activeElement).toBe(bodyInput);
    });

    it("leaves focus alone when the guest has moved on before the post finishes", async () => {
      const { section, submitBtn, succeed } = await renderFilledForm();

      await act(async () => submitBtn.click());
      act(() => (section as HTMLElement).focus());
      await act(async () => succeed(created));

      expect(document.activeElement).toBe(section);
    });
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
      whiteLabel: false,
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
      whiteLabel: false,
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
      whiteLabel: false,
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
      whiteLabel: false,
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
        whiteLabel: false,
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
      whiteLabel: false,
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

  it("omits Tellfix branding during loading, transient errors, and ready state on a white-label plan", async () => {
    const whiteLabelIssue: SharedIssue = {
      id: "iss_wl",
      projectName: "Acme Web",
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "high",
      kind: "bug",
      allowGuestComments: false,
      whiteLabel: true,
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
    };

    getSharedIssueMock.mockResolvedValue(whiteLabelIssue);
    const host = renderAt("/share/tfs_wl");

    // Loading state: plan is still unknown, so no Tellfix branding on page or tab.
    expect(host.innerHTML + document.title).not.toMatch(/tellfix/i);
    expect(document.title).toBe("Shared report");

    await act(async () => {
      await Promise.resolve();
    });

    // Ready state: project name replaces Tellfix logo/wordmark, tab title drops suffix.
    expect(host.innerHTML + document.title).not.toMatch(/tellfix/i);
    expect(host.querySelector('img[src="/assets/tellfix-logo.png"]')).toBeNull();
    expect(host.querySelector("header span")?.textContent).toBe("Acme Web");
    expect(document.title).toBe("Checkout button freezes after applying promo code");

    // Transient 500 and 429 errors keep Tellfix branding suppressed.
    for (const status of [500, 429] as const) {
      getSharedIssueMock.mockRejectedValueOnce(new MockApiError("Transient error", status));
      const failed = renderAt(`/share/tfs_wl_${status}`);
      await act(async () => {
        await Promise.resolve();
      });
      expect(failed.querySelector('[role="alert"]')).not.toBeNull();
      expect(failed.innerHTML + document.title).not.toMatch(/tellfix/i);
      expect(document.title).toBe("Shared report");
    }
  });

  it("keeps Tellfix branding when whiteLabel is false and on unavailable (404/410) states", async () => {
    getSharedIssueMock.mockResolvedValue({
      id: "iss_branded",
      projectName: "Acme Web",
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "medium",
      kind: "bug",
      allowGuestComments: false,
      whiteLabel: false,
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

    const host = renderAt("/share/tfs_branded");
    await act(async () => {
      await Promise.resolve();
    });

    expect(host.querySelector('img[src="/assets/tellfix-logo.png"]')).not.toBeNull();
    expect(host.querySelector("header span")?.textContent).toBe("tellfix");
    expect(document.title).toBe("Checkout button freezes · Tellfix");

    for (const status of [404, 410] as const) {
      getSharedIssueMock.mockRejectedValueOnce(new MockApiError("Gone", status));
      const unavailable = renderAt(`/share/tfs_missing_${status}`);
      await act(async () => {
        await Promise.resolve();
      });
      expect(unavailable.querySelector('img[src="/assets/tellfix-logo.png"]')).not.toBeNull();
      expect(unavailable.querySelector("main span")?.textContent).toBe("tellfix");
      expect(document.title).toBe("Report unavailable · Tellfix");
    }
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
    whiteLabel: false,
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
      whiteLabel: false,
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
      whiteLabel: false,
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

describe("SharedReport replay and trail sync", () => {
  const START = Date.parse("2026-12-15T10:41:28Z");

  function syncedIssue(overrides: Partial<SharedIssue> = {}): SharedIssue {
    return {
      id: "iss_sync",
      projectName: "Acme Web",
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "high",
      kind: "bug",
      allowGuestComments: false,
      whiteLabel: false,
      text: "Checkout button freezes after applying promo code",
      session: { key: "session", url: "http://localhost:8787/api/shared/tfs_sync/files/session" },
      metadata: {
        url: "https://app.acme.com/checkout",
        title: "Checkout",
        viewport: { width: 1440, height: 900 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
        actions: [{ at: START + 8_000, type: "click", label: "Apply promo", target: "button#apply" }],
        requests: [
          {
            at: START + 14_000,
            method: "POST",
            url: "https://app.acme.com/api/promo",
            status: 500,
            ms: 1200,
          },
        ],
        console: [
          {
            at: START + 15_000,
            level: "error",
            text: "TypeError: Cannot read properties of undefined (reading 'applyDiscount')",
          },
        ],
        slowInteractions: [{ at: START + 19_000, type: "click", target: "button.checkout-submit", ms: 480 }],
      },
      ...overrides,
    };
  }

  it("renders red failure markers, syncs active trail rows on playback, and seeks on row click", async () => {
    getSharedIssueMock.mockResolvedValue(syncedIssue());

    const host = renderAt("/share/tfs_sync");
    await act(async () => {
      await Promise.resolve();
    });

    expect(capturedReplayCredentials).toBe("omit");
    expect(capturedReplayMarkers).toEqual([]);
    expect(capturedOnReplayMeta).toBeDefined();
    expect(capturedOnReplayTimeChange).toBeDefined();

    // Once replay metadata loads, red failure markers and relative clocks appear.
    act(() => {
      capturedOnReplayMeta?.({ startTime: START, totalTime: 32_000 });
    });

    expect(capturedReplayMarkers).toEqual([
      { at: 14_000, label: "POST /api/promo (500)", tone: "error" },
      {
        at: 15_000,
        label: "TypeError: Cannot read properties of undefined (reading 'applyDiscount')",
        tone: "error",
      },
    ]);
    expect(host.textContent).toContain("0:08");
    expect(host.textContent).toContain("0:14");
    expect(host.textContent).toContain("0:15");
    expect(host.textContent).toContain("0:19");

    // Advancing playback highlights the latest trail row at or before the clock.
    act(() => {
      capturedOnReplayTimeChange?.(14_500);
    });
    const activeAt14 = host.querySelector('li[data-active="true"]');
    expect(activeAt14?.textContent).toContain("POST /api/promo");

    act(() => {
      capturedOnReplayTimeChange?.(19_500);
    });
    const activeAt19 = host.querySelector('li[data-active="true"]');
    expect(activeAt19?.textContent).toContain("button.checkout-submit");

    // Clicking any timestamped trail row seeks the replay to that exact offset.
    const consoleErrorButton = [...host.querySelectorAll<HTMLButtonElement>("aside button")].find((btn) =>
      btn.textContent?.includes("applyDiscount"),
    );
    expect(consoleErrorButton).toBeDefined();
    act(() => {
      consoleErrorButton?.click();
    });
    expect(seekReplayMock).toHaveBeenCalledWith(15_000);

    const actionButton = [...host.querySelectorAll<HTMLButtonElement>("aside button")].find((btn) =>
      btn.textContent?.includes("Apply promo"),
    );
    expect(actionButton).toBeDefined();
    act(() => {
      actionButton?.click();
    });
    expect(seekReplayMock).toHaveBeenLastCalledWith(8_000);
  });

  it("shows relative before timestamps on action and slow rows when no session replay exists", async () => {
    getSharedIssueMock.mockResolvedValue(
      syncedIssue({
        id: "iss_no_replay",
        session: undefined,
      }),
    );

    const host = renderAt("/share/tfs_no_replay");
    await act(async () => {
      await Promise.resolve();
    });

    // START is 32s before createdAt; action at START+8s is 24s before, slow at START+19s is 13s before.
    expect(host.textContent).toContain("24 s before");
    expect(host.textContent).toContain("13 s before");

    // Action and slow rows render as non-interactive divs without seek buttons.
    const actionItem = [...host.querySelectorAll("aside li")].find((li) => li.textContent?.includes("Apply promo"));
    expect(actionItem?.querySelector("button")).toBeNull();
    const slowItem = [...host.querySelectorAll("aside li")].find((li) =>
      li.textContent?.includes("button.checkout-submit"),
    );
    expect(slowItem?.querySelector("button")).toBeNull();
  });

  it("resets replay metadata and active trail state when navigating to a different share token", async () => {
    getSharedIssueMock
      .mockResolvedValueOnce(syncedIssue({ id: "iss_first" }))
      .mockResolvedValueOnce(syncedIssue({ id: "iss_second" }));

    let go!: (to: string) => void;
    function NavCapture({ onReady }: { onReady: (navigate: (to: string) => void) => void }) {
      const navigate = useNavigate();
      useEffect(() => {
        onReady((to) => {
          void navigate(to);
        });
      }, [navigate, onReady]);
      return null;
    }

    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          { initialEntries: ["/share/tfs_first"] },
          createElement(NavCapture, {
            onReady: (navigate) => {
              go = navigate;
            },
          }),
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
    });

    act(() => {
      capturedOnReplayMeta?.({ startTime: START, totalTime: 32_000 });
      capturedOnReplayTimeChange?.(14_500);
    });
    expect(host.querySelector('li[data-active="true"]')).not.toBeNull();

    await act(async () => {
      go("/share/tfs_second");
      await Promise.resolve();
    });

    // Before the second report's SessionReplay emits onMeta, markers are empty and no row is active.
    expect(capturedReplayMarkers).toEqual([]);
    expect(host.querySelector('li[data-active="true"]')).toBeNull();
  });
});
