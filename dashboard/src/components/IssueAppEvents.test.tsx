import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { AppSteps, CrashBlock, VideoWithTaps } from "./IssueAppEvents";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it("shows the crash and steps, then overlays the current screen and unmasked tap on seek", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const crash = {
    key: "crash.json",
    url: "https://files.test/crash.json",
    kind: "crash" as const,
    at: 40000,
    reason: "App crash",
    appVersion: "2",
    build: "10",
    stackHead: "frame 1",
    stackLines: 1,
  };
  const events = [
    { type: "screen", name: "Home", at: 32000 },
    { type: "tap", x: 50, y: 100, at: 12000, id: "checkout" },
    { type: "screen", name: "Cart", at: 11900 },
  ];
  let tick: FrameRequestCallback | undefined;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    tick = callback;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
  try {
    act(() =>
      root.render(
        <>
          <CrashBlock crash={crash} />
          <AppSteps loaded={{ state: "ready", events }} crash={crash} />
          <VideoWithTaps url="https://files.test/clip.mp4" events={events} viewport={{ width: 100, height: 200 }} />
        </>,
      ),
    );
    expect(host.textContent).toContain("frame 1");
    expect([...host.querySelectorAll("h2")].map((el) => el.textContent?.trim())).toEqual(["Crash", "Steps · 5"]);
    expect(host.querySelector("ol")?.textContent).toContain("the app crashed");
    const video = host.querySelector("video");
    if (!video) throw new Error("Missing recording");
    Object.defineProperty(video, "duration", { value: 30 });
    const seek = (seconds: number) => {
      if (!video) return;
      video.currentTime = seconds;
      act(() => {
        video.dispatchEvent(new Event("seeked"));
        tick?.(0);
      });
    };
    seek(0);
    expect(video.parentElement?.textContent).toBe("Home");
    seek(18.2);
    expect(video.parentElement?.textContent).toBe("Cart");
    expect(video.parentElement?.querySelector("span[aria-hidden]")?.getAttribute("style")).toContain("left: 50%");
    seek(20);
    expect(video.parentElement?.querySelector("span[aria-hidden]")).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
