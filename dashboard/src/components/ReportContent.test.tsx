import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue, SharedIssue } from "@tellfix/shared";
import { ReportMediaColumn } from "./ReportContent";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const baseMetadata: Issue["metadata"] = {
  url: "https://app.example.com/checkout",
  title: "Checkout",
  viewport: { width: 1280, height: 720 },
  devicePixelRatio: 2,
  userAgent: "test",
  language: "en-US",
  timezone: "UTC",
  consoleErrors: [],
};

describe("ReportMediaColumn attachments", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders attachments with filename, size, type badge, lightbox preview for raster images, and safe download links", () => {
    const onZoom = vi.fn();
    const issue: Issue = {
      id: "iss_1",
      projectId: "p1",
      createdAt: "2026-07-01T00:00:00.000Z",
      status: "new",
      priority: "none",
      kind: "bug",
      text: "See attached files",
      metadata: baseMetadata,
      attachments: [
        {
          id: "att1",
          key: "p1/iss_1/attachments/att1.png",
          url: "https://files.example.com/att1.png",
          filename: "console-error.png",
          mime: "image/png",
          sizeBytes: 1_258_291,
        },
        {
          id: "att2",
          key: "p1/iss_1/attachments/att2.har",
          url: "https://files.example.com/att2.har",
          filename: "network-trace.har",
          mime: "application/json",
          sizeBytes: 145_408,
        },
      ],
    };

    act(() => {
      root.render(<ReportMediaColumn issue={issue} appEvents={null} replayCredentials="include" onZoom={onZoom} />);
    });

    expect(container.textContent).toContain("Attachments");
    expect(container.textContent).toContain("console-error.png");
    expect(container.textContent).toContain("1.2 MB");
    expect(container.textContent).toContain("PNG");
    expect(container.textContent).toContain("network-trace.har");
    expect(container.textContent).toContain("142 KB");
    expect(container.textContent).toContain("HAR");

    // Raster image has a preview button that triggers lightbox onZoom
    const previewBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Preview console-error.png"]');
    expect(previewBtn).not.toBeNull();
    act(() => previewBtn?.click());
    expect(onZoom).toHaveBeenCalledWith("https://files.example.com/att1.png");

    // Non-image has no preview button, only safe download link
    expect(container.querySelector('button[aria-label="Preview network-trace.har"]')).toBeNull();
    const downloadLinks = Array.from(container.querySelectorAll<HTMLAnchorElement>("a[download]"));
    expect(downloadLinks).toHaveLength(2);
    expect(downloadLinks[0]?.getAttribute("href")).toBe("https://files.example.com/att1.png");
    expect(downloadLinks[0]?.getAttribute("download")).toBe("console-error.png");
    expect(downloadLinks[1]?.getAttribute("href")).toBe("https://files.example.com/att2.har");
    expect(downloadLinks[1]?.getAttribute("download")).toBe("network-trace.har");
  });

  it("renders attachments on a guest SharedIssue", () => {
    const shared: SharedIssue = {
      id: "iss_2",
      projectName: "Acme",
      allowGuestComments: false,
      whiteLabel: false,
      createdAt: "2026-07-01T00:00:00.000Z",
      status: "new",
      priority: "none",
      kind: "bug",
      text: "Guest share with PDF",
      metadata: baseMetadata,
      attachments: [
        {
          id: "att3",
          key: "att3",
          url: "/api/share/tok/files/attachments/att3",
          filename: "report.pdf",
          mime: "application/pdf",
          sizeBytes: 4096,
        },
      ],
    };

    act(() => {
      root.render(<ReportMediaColumn issue={shared} appEvents={null} replayCredentials="omit" onZoom={() => {}} />);
    });

    expect(container.textContent).toContain("Attachments");
    expect(container.textContent).toContain("report.pdf");
    expect(container.textContent).toContain("4 KB");
    expect(container.textContent).toContain("PDF");
    const link = container.querySelector<HTMLAnchorElement>("a[download]");
    expect(link?.getAttribute("href")).toBe("/api/share/tok/files/attachments/att3");
  });
});
