import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import type { SharedComment, SharedIssue } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSharedIssueMock = vi.fn<(token: string) => Promise<SharedIssue>>();
const getSharedCommentsMock = vi.fn<(token: string) => Promise<SharedComment[]>>();
const createSharedCommentMock =
  vi.fn<(token: string, input: { guestName: string; guestEmail?: string; body: string }) => Promise<SharedComment>>();
let capturedReplayCredentials: RequestCredentials | undefined;

vi.mock("@tellfix/replay", () => ({
  SessionReplay: (props: { url: string; credentials?: RequestCredentials }) => {
    capturedReplayCredentials = props.credentials;
    return createElement("div", { "data-testid": "session-replay", "data-url": props.url });
  },
}));

vi.mock("../lib/api", () => ({
  api: {
    getSharedIssue: (token: string) => getSharedIssueMock(token),
    getSharedComments: (token: string) => getSharedCommentsMock(token),
    createSharedComment: (token: string, input: { guestName: string; guestEmail?: string; body: string }) =>
      createSharedCommentMock(token, input),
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
});

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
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

  it("shows an unavailable state when the share link is invalid, expired, or revoked", async () => {
    getSharedIssueMock.mockRejectedValue(new Error("HTTP 404"));

    const host = renderAt("/share/tfs_revoked");
    await act(async () => {
      await Promise.resolve();
    });

    expect(host.textContent).toContain("Report unavailable");
    expect(host.textContent).toContain("invalid, expired, or has been revoked");
  });

  it("keeps the page out of search engines and the token out of the Referer", async () => {
    getSharedIssueMock.mockRejectedValue(new Error("HTTP 404"));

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
  it("reserves aspect ratio, dimensions, and elevated placeholder for crop and full screenshots", async () => {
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
    expect(cropBtn?.style.aspectRatio).toBe("400 / 250");
    expect(cropImg?.getAttribute("width")).toBe("400");
    expect(cropImg?.getAttribute("height")).toBe("250");
    expect(cropImg?.classList.contains("block")).toBe(true);
    expect(cropImg?.classList.contains("h-full")).toBe(true);
    expect(cropImg?.classList.contains("object-contain")).toBe(true);

    const fullBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Enlarge full screenshot"]');
    const fullImg = fullBtn?.querySelector<HTMLImageElement>("img");
    expect(fullBtn?.classList.contains("bg-elevated")).toBe(true);
    expect(fullBtn?.style.aspectRatio).toBe("1440 / 900");
    expect(fullImg?.getAttribute("width")).toBe("1440");
    expect(fullImg?.getAttribute("height")).toBe("900");
    expect(fullImg?.classList.contains("block")).toBe(true);
    expect(fullImg?.classList.contains("h-full")).toBe(true);
    expect(fullImg?.classList.contains("object-contain")).toBe(true);
  });

  it("omits aspect ratio and intrinsic dimensions when region is missing or viewport is zero", async () => {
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
    expect(cropBtn?.style.aspectRatio).toBe("");
    expect(cropImg?.getAttribute("width")).toBeNull();
    expect(cropImg?.getAttribute("height")).toBeNull();
    expect(cropImg?.classList.contains("object-contain")).toBe(false);

    const fullBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Enlarge full screenshot"]');
    const fullImg = fullBtn?.querySelector<HTMLImageElement>("img");
    expect(fullBtn?.classList.contains("bg-elevated")).toBe(true);
    expect(fullBtn?.style.aspectRatio).toBe("");
    expect(fullImg?.getAttribute("width")).toBeNull();
    expect(fullImg?.getAttribute("height")).toBeNull();
    expect(fullImg?.classList.contains("object-contain")).toBe(false);
  });
});
