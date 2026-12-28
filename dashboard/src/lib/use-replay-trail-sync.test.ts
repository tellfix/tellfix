import { act, createElement, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CapturedMetadata } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { useReplayTrailSync } from "./use-replay-trail-sync";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

afterEach(() => {
  act(() => roots.splice(0).forEach((r) => r.unmount()));
  document.body.innerHTML = "";
});

type SyncResult = ReturnType<typeof useReplayTrailSync>;

function Harness({
  reportKey,
  metadata,
  onSync,
}: {
  reportKey?: string;
  metadata?: CapturedMetadata;
  onSync: (value: SyncResult) => void;
}) {
  const value = useReplayTrailSync(reportKey, metadata);
  useEffect(() => {
    onSync(value);
  });
  return null;
}

function baseMetadata(overrides: Partial<CapturedMetadata> = {}): CapturedMetadata {
  return {
    url: "https://app.acme.com/checkout",
    title: "Checkout",
    viewport: { width: 1440, height: 900 },
    devicePixelRatio: 2,
    userAgent: "Mozilla/5.0",
    language: "en-US",
    timezone: "UTC",
    consoleErrors: [],
    ...overrides,
  };
}

describe("useReplayTrailSync", () => {
  it("returns undefined markers when metadata is absent or has no failures", () => {
    let latest!: SyncResult;
    const onSync = (value: SyncResult) => {
      latest = value;
    };

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => root.render(createElement(Harness, { reportKey: "iss_empty", onSync })));
    expect(latest.replayMarkers).toBeUndefined();
    expect(latest.replayMeta).toBeNull();
    expect(latest.replayTime).toBe(0);

    const metadata = baseMetadata({
      requests: [{ at: 1_005_000, method: "GET", url: "https://app.acme.com/api/cart", status: 200, ms: 40 }],
      console: [{ at: 1_006_000, level: "warn", text: "Deprecation notice" }],
    });
    act(() => root.render(createElement(Harness, { reportKey: "iss_ok", metadata, onSync })));
    expect(latest.replayMarkers).toBeUndefined();

    act(() => latest.handleReplayMeta({ startTime: 1_000_000, totalTime: 20_000 }));
    expect(latest.replayMarkers).toBeUndefined();
  });

  it("returns an empty marker array before replay metadata loads and clamped error markers afterward", () => {
    let latest!: SyncResult;
    const onSync = (value: SyncResult) => {
      latest = value;
    };

    const longError = `TypeError: ${"x".repeat(140)}`;
    const metadata = baseMetadata({
      requests: [
        { at: 998_000, method: "GET", url: "https://app.acme.com/api/early", failed: "network" },
        { at: 1_014_000, method: "POST", url: "https://app.acme.com/api/promo", status: 500, ms: 1200 },
        { at: 1_015_000, method: "GET", url: "https://app.acme.com/api/ok", status: 200, ms: 50 },
      ],
      console: [
        { at: 1_010_000, level: "log", text: "Applying promo" },
        { at: 1_040_000, level: "error", text: longError },
      ],
    });

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => root.render(createElement(Harness, { reportKey: "iss_fail", metadata, onSync })));
    expect(latest.replayMarkers).toEqual([]);

    act(() => latest.handleReplayMeta({ startTime: 1_000_000, totalTime: 32_000 }));
    expect(latest.replayMarkers).toEqual([
      { at: 0, label: "GET /api/early (failed: network)", tone: "error" },
      { at: 14_000, label: "POST /api/promo (500)", tone: "error" },
      { at: 32_000, label: longError.slice(0, 120), tone: "error" },
    ]);
  });

  it("quantizes playback time to trail entries and skips re-renders between entries", () => {
    let latest!: SyncResult;
    let renders = 0;
    const onSync = (value: SyncResult) => {
      renders += 1;
      latest = value;
    };

    const metadata = baseMetadata({
      actions: [{ at: 1_008_000, type: "click", label: "Apply promo" }],
      requests: [{ at: 1_014_000, method: "POST", url: "https://app.acme.com/api/promo", status: 500, ms: 1200 }],
    });

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => root.render(createElement(Harness, { reportKey: "iss_cursor", metadata, onSync })));
    expect(renders).toBe(1);

    act(() => latest.handleReplayMeta({ startTime: 1_000_000, totalTime: 32_000 }));
    expect(renders).toBe(2);
    expect(latest.replayTime).toBe(Number.NEGATIVE_INFINITY);

    // Still before the first trail entry (8_000 ms): no re-render.
    act(() => latest.handleReplayTime(4_000));
    expect(renders).toBe(2);
    expect(latest.replayTime).toBe(Number.NEGATIVE_INFINITY);

    // Crosses first entry at 8_000 ms: re-renders once and snaps to 8_000.
    act(() => latest.handleReplayTime(10_500));
    expect(renders).toBe(3);
    expect(latest.replayTime).toBe(8_000);

    // Still between 8_000 and 14_000: no re-render.
    act(() => latest.handleReplayTime(13_999));
    expect(renders).toBe(3);
    expect(latest.replayTime).toBe(8_000);

    // Crosses second entry at 14_000 ms: re-renders and snaps to 14_000.
    act(() => latest.handleReplayTime(15_200));
    expect(renders).toBe(4);
    expect(latest.replayTime).toBe(14_000);
  });

  it("seeks the replay ref to clamped relative offsets and resets state when reportKey changes", () => {
    let latest!: SyncResult;
    const onSync = (value: SyncResult) => {
      latest = value;
    };

    const metadata = baseMetadata({
      console: [{ at: 1_015_000, level: "error", text: "Boom" }],
    });
    const seek = vi.fn();

    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    roots.push(root);

    act(() => root.render(createElement(Harness, { reportKey: "token_a:iss_1", metadata, onSync })));
    latest.replayRef.current = { seek };

    // No-op before replay metadata arrives.
    act(() => latest.seekReplayTo(1_015_000));
    expect(seek).not.toHaveBeenCalled();

    act(() => latest.handleReplayMeta({ startTime: 1_000_000, totalTime: 32_000 }));
    act(() => latest.seekReplayTo(1_015_000));
    expect(seek).toHaveBeenLastCalledWith(15_000);

    // Events before recording start clamp to 0.
    act(() => latest.seekReplayTo(995_000));
    expect(seek).toHaveBeenLastCalledWith(0);

    // Changing reportKey resets replayMeta, replayTime, and markers immediately.
    act(() => root.render(createElement(Harness, { reportKey: "token_b:iss_2", metadata, onSync })));
    expect(latest.replayMeta).toBeNull();
    expect(latest.replayTime).toBe(0);
    expect(latest.replayMarkers).toEqual([]);
  });
});
