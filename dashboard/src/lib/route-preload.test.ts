import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { clearPreloadCache, pages, preloadPage, scheduleIdlePreload, shouldPreload } from "./route-preload";

interface ConnectionMock {
  saveData?: boolean;
  effectiveType?: string;
}

const originalConnectionDescriptor = Object.getOwnPropertyDescriptor(navigator, "connection");
const originalRequestIdleCallback = window.requestIdleCallback;
const originalCancelIdleCallback = window.cancelIdleCallback;

function setConnection(value: ConnectionMock | undefined) {
  Object.defineProperty(navigator, "connection", {
    value,
    configurable: true,
    writable: true,
  });
}

function restoreConnection() {
  if (originalConnectionDescriptor) {
    Object.defineProperty(navigator, "connection", originalConnectionDescriptor);
  } else {
    Reflect.deleteProperty(navigator, "connection");
  }
}

beforeEach(() => {
  clearPreloadCache();
  setConnection(undefined);
});

afterEach(() => {
  clearPreloadCache();
  restoreConnection();
  Object.defineProperty(window, "requestIdleCallback", {
    value: originalRequestIdleCallback,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(window, "cancelIdleCallback", {
    value: originalCancelIdleCallback,
    configurable: true,
    writable: true,
  });
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("route-preload", () => {
  // main.tsx runs on every page, signed out and public ones too, and the
  // tests that mount the routes never load it.
  it("leaves preloading to the project layout, not the entry", () => {
    const entry = readFileSync(fileURLToPath(new URL("../main.tsx", import.meta.url)), "utf8");
    expect(entry).toContain("createAppRouter");
    expect(entry).not.toMatch(/preload/i);
  });

  it("loads a page key once and caches the promise across repeated calls", async () => {
    const spy = vi.spyOn(pages, "Settings").mockResolvedValue({} as Awaited<ReturnType<typeof pages.Settings>>);

    const first = preloadPage("Settings");
    const second = preloadPage("Settings");

    expect(second).toBe(first);
    await first;
    await preloadPage("Settings");

    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("swallows preload fetch errors silently without rejecting", async () => {
    const spy = vi.spyOn(pages, "Team").mockRejectedValue(new TypeError("Chunk fetch failed"));

    await expect(preloadPage("Team")).resolves.toBeUndefined();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("checks navigator.connection safely for saveData and slow effectiveType", () => {
    setConnection(undefined);
    expect(shouldPreload()).toBe(true);

    setConnection({ saveData: false, effectiveType: "4g" });
    expect(shouldPreload()).toBe(true);

    setConnection({ saveData: true, effectiveType: "4g" });
    expect(shouldPreload()).toBe(false);

    setConnection({ saveData: false, effectiveType: "2g" });
    expect(shouldPreload()).toBe(false);

    setConnection({ saveData: false, effectiveType: "slow-2g" });
    expect(shouldPreload()).toBe(false);
  });

  it("skips preloadPage and scheduleIdlePreload when saveData or 2g is active", async () => {
    const settingsSpy = vi.spyOn(pages, "Settings").mockResolvedValue({} as Awaited<ReturnType<typeof pages.Settings>>);
    const reportsSpy = vi.spyOn(pages, "Reports").mockResolvedValue({} as Awaited<ReturnType<typeof pages.Reports>>);
    const ric = vi.fn(() => 1);
    Object.defineProperty(window, "requestIdleCallback", { value: ric, configurable: true, writable: true });

    setConnection({ saveData: true });
    await preloadPage("Settings");
    const cancel = scheduleIdlePreload(["Reports"]);
    cancel();

    expect(settingsSpy).not.toHaveBeenCalled();
    expect(reportsSpy).not.toHaveBeenCalled();
    expect(ric).not.toHaveBeenCalled();

    setConnection({ effectiveType: "2g" });
    await preloadPage("Settings");
    scheduleIdlePreload(["Reports"]);

    expect(settingsSpy).not.toHaveBeenCalled();
    expect(reportsSpy).not.toHaveBeenCalled();
    expect(ric).not.toHaveBeenCalled();
  });

  it("uses requestIdleCallback when available and cancels pending idle work on cleanup", async () => {
    const callbacks: IdleRequestCallback[] = [];
    const ric = vi.fn((cb: IdleRequestCallback) => {
      callbacks.push(cb);
      return 42;
    });
    const cic = vi.fn();
    Object.defineProperty(window, "requestIdleCallback", { value: ric, configurable: true, writable: true });
    Object.defineProperty(window, "cancelIdleCallback", { value: cic, configurable: true, writable: true });

    const reportsSpy = vi.spyOn(pages, "Reports").mockResolvedValue({} as Awaited<ReturnType<typeof pages.Reports>>);
    const reportSpy = vi.spyOn(pages, "Report").mockResolvedValue({} as Awaited<ReturnType<typeof pages.Report>>);

    const cancel = scheduleIdlePreload(["Reports", "Report"]);
    expect(ric).toHaveBeenCalledTimes(1);
    expect(reportsSpy).not.toHaveBeenCalled();

    cancel();
    expect(cic).toHaveBeenCalledExactlyOnceWith(42);

    // Run a second schedule to verify the callback triggers preloads.
    scheduleIdlePreload(["Reports", "Report"]);
    callbacks.at(-1)?.({ didTimeout: false, timeRemaining: () => 50 });

    expect(reportsSpy).toHaveBeenCalledTimes(1);
    expect(reportSpy).toHaveBeenCalledTimes(1);
  });

  it("falls back to setTimeout(1000) when requestIdleCallback is unavailable and clears on cleanup", () => {
    vi.useFakeTimers();
    Object.defineProperty(window, "requestIdleCallback", { value: undefined, configurable: true, writable: true });

    const reportsSpy = vi.spyOn(pages, "Reports").mockResolvedValue({} as Awaited<ReturnType<typeof pages.Reports>>);

    const cancel = scheduleIdlePreload(["Reports"]);
    vi.advanceTimersByTime(500);
    cancel();
    vi.advanceTimersByTime(1000);
    expect(reportsSpy).not.toHaveBeenCalled();

    scheduleIdlePreload(["Reports"]);
    vi.advanceTimersByTime(999);
    expect(reportsSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(reportsSpy).toHaveBeenCalledTimes(1);
  });
});
