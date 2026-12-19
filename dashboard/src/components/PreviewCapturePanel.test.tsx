import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Issue } from "@tellfix/shared";

const { openMock, destroyMock, mountMock } = vi.hoisted(() => {
  const open = vi.fn();
  const destroy = vi.fn();
  const mount = vi.fn(() => ({
    open,
    start: vi.fn(),
    close: vi.fn(),
    identify: vi.fn(),
    setFields: vi.fn(),
    enable: vi.fn(),
    disable: vi.fn(),
    isEnabled: vi.fn(() => true),
    setSentry: vi.fn(),
    destroy,
  }));
  return { openMock: open, destroyMock: destroy, mountMock: mount };
});

vi.mock("@tellfix/widget", () => ({
  mount: mountMock,
}));

import { api } from "../lib/api";
import { PreviewCapturePanel } from "./PreviewCapturePanel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];
afterEach(() => {
  act(() => {
    for (const r of roots.splice(0)) r.unmount();
  });
  vi.clearAllMocks();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("PreviewCapturePanel", () => {
  it("mounts @tellfix/widget with a transport that sends nothing, afresh on each open, and cleans up on unmount", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const onSampleCreated = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <PreviewCapturePanel projectId="p1" projectName="Acme Store" onSampleCreated={onSampleCreated} />,
      );
    });

    const previewBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Try widget preview");
    expect(previewBtn).toBeTruthy();

    await act(async () => {
      previewBtn?.click();
    });
    await vi.waitFor(() => expect(openMock).toHaveBeenCalledTimes(1));
    expect(mountMock).toHaveBeenCalledTimes(1);

    const mountCall = mountMock.mock.calls[0] as unknown as [
      { transport: { send: (r: unknown) => Promise<{ id?: string }> }; endpoint?: string; projectKey?: string },
    ];
    expect(mountCall[0].endpoint).toBeUndefined();
    expect(mountCall[0].projectKey).toBeUndefined();
    const result = await mountCall[0].transport.send({});
    expect(result).toEqual({ id: "preview-local" });
    expect(fetchSpy).not.toHaveBeenCalled();

    // The widget may have been closed from its own controls: the button
    // still opens it, replacing the old one.
    await act(async () => {
      previewBtn?.click();
    });
    await vi.waitFor(() => expect(openMock).toHaveBeenCalledTimes(2));
    expect(destroyMock).toHaveBeenCalledTimes(1);
    expect(previewBtn?.textContent).toBe("Try widget preview");

    act(() => {
      root.unmount();
    });
    expect(destroyMock).toHaveBeenCalledTimes(2);
  });

  it("creates a sample report via api.createSampleReport and passes it to onSampleCreated", async () => {
    const sampleIssue: Issue = {
      id: "iss_sample",
      projectId: "p1",
      createdAt: "2026-07-01T00:00:00.000Z",
      status: "new",
      priority: "none",
      kind: "bug",
      text: "Sample report: Apply promo code button throws a console error",
      metadata: {
        url: "https://app.example.com/checkout",
        title: "Checkout",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "test",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: ["TypeError: undefined"],
      },
    };
    const createSpy = vi.spyOn(api, "createSampleReport").mockResolvedValue(sampleIssue);
    const onSampleCreated = vi.fn();
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => {
      root.render(
        <PreviewCapturePanel projectId="p1" projectName="Acme Store" onSampleCreated={onSampleCreated} />,
      );
    });

    const sampleBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Send sample report");
    expect(sampleBtn).toBeTruthy();

    await act(async () => {
      sampleBtn?.click();
      await Promise.resolve();
    });

    expect(createSpy).toHaveBeenCalledWith("p1");
    expect(onSampleCreated).toHaveBeenCalledWith(sampleIssue);
  });
});
