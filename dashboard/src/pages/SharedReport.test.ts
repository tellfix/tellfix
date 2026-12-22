import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import type { SharedIssue } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSharedIssueMock = vi.fn<(token: string) => Promise<SharedIssue>>();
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
  },
  fileText: vi.fn(),
}));

import { pageLabel } from "../lib/issue";
import { SharedReport } from "./SharedReport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

beforeEach(() => {
  getSharedIssueMock.mockReset();
  capturedReplayCredentials = undefined;
  replayError = null;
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

  it("shows short multiline notes in the Note figure with preserved line breaks", async () => {
    const multilineNote = "Applied promo code SAVE20 on checkout.\nPay button stayed unresponsive for 15 seconds.";
    getSharedIssueMock.mockResolvedValue({
      id: "iss_multiline",
      projectName: "Acme Web",
      createdAt: "2026-12-15T10:42:00Z",
      status: "open",
      priority: "medium",
      kind: "bug",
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
