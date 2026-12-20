import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import type { SharedIssue } from "@tellfix/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getSharedIssueMock = vi.fn<(token: string) => Promise<SharedIssue>>();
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
  },
  fileText: vi.fn(),
}));

import { SharedReport } from "./SharedReport";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

beforeEach(() => {
  getSharedIssueMock.mockReset();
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
