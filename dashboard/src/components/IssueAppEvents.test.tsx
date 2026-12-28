import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";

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

describe("VideoWithTaps sizing and event lifecycle", () => {
  it("sets guarded width and height for landscape and portrait viewports and uses responsive classes", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      act(() =>
        root.render(<VideoWithTaps url="https://files.test/landscape.mp4" viewport={{ width: 1280, height: 720 }} />),
      );
      const video = host.querySelector("video");
      if (!video) throw new Error("Missing recording");
      expect(video.getAttribute("width")).toBe("1280");
      expect(video.getAttribute("height")).toBe("720");
      expect(video.className).toBe("block h-auto w-full rounded-xl bg-elevated");

      act(() =>
        root.render(<VideoWithTaps url="https://files.test/portrait.mp4" viewport={{ width: 390, height: 844 }} />),
      );
      expect(video.getAttribute("width")).toBe("390");
      expect(video.getAttribute("height")).toBe("844");
    } finally {
      act(() => root.unmount());
    }
  });

  it("omits width and height when viewport is zero", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      act(() => root.render(<VideoWithTaps url="https://files.test/clip.mp4" viewport={{ width: 0, height: 0 }} />));
      const video = host.querySelector("video");
      if (!video) throw new Error("Missing recording");
      expect(video.hasAttribute("width")).toBe(false);
      expect(video.hasAttribute("height")).toBe(false);
    } finally {
      act(() => root.unmount());
    }
  });

  it("releases width and height on error and restores them if url changes", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      act(() =>
        root.render(<VideoWithTaps url="https://files.test/broken.mp4" viewport={{ width: 1280, height: 720 }} />),
      );
      const video = host.querySelector("video");
      if (!video) throw new Error("Missing recording");
      expect(video.getAttribute("width")).toBe("1280");
      expect(video.getAttribute("height")).toBe("720");

      act(() => {
        video.dispatchEvent(new Event("error"));
      });
      expect(video.hasAttribute("width")).toBe(false);
      expect(video.hasAttribute("height")).toBe(false);

      act(() =>
        root.render(<VideoWithTaps url="https://files.test/next.mp4" viewport={{ width: 1280, height: 720 }} />),
      );
      expect(video.getAttribute("width")).toBe("1280");
      expect(video.getAttribute("height")).toBe("720");
    } finally {
      act(() => root.unmount());
    }
  });

  it("skips playback tracking without events and keeps the same video node when events arrive", () => {
    const host = document.createElement("div");
    const root = createRoot(host);
    const raf = vi.fn((callback: FrameRequestCallback) => {
      tick = callback;
      return 1;
    });
    let tick: FrameRequestCallback | undefined;
    vi.stubGlobal("requestAnimationFrame", raf);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    try {
      act(() =>
        root.render(
          <VideoWithTaps url="https://files.test/clip.mp4" events={[]} viewport={{ width: 390, height: 844 }} />,
        ),
      );
      const initialVideo = host.querySelector("video");
      if (!initialVideo) throw new Error("Missing recording");
      Object.defineProperty(initialVideo, "duration", { value: 30, configurable: true });
      initialVideo.currentTime = 18.2;

      act(() => {
        initialVideo.dispatchEvent(new Event("play"));
        initialVideo.dispatchEvent(new Event("seeked"));
      });
      expect(raf).not.toHaveBeenCalled();

      const events = [
        { type: "screen", name: "Cart", at: 11900 },
        { type: "tap", x: 195, y: 422, at: 12000, id: "pay" },
      ];
      act(() =>
        root.render(
          <VideoWithTaps url="https://files.test/clip.mp4" events={events} viewport={{ width: 390, height: 844 }} />,
        ),
      );
      expect(host.querySelector("video")).toBe(initialVideo);
      expect(initialVideo.currentTime).toBe(18.2);
      expect(initialVideo.parentElement?.textContent).toBe("Cart");
      expect(initialVideo.parentElement?.querySelector("span[aria-hidden]")?.getAttribute("style")).toContain(
        "left: 50%",
      );

      act(() => {
        initialVideo.dispatchEvent(new Event("seeked"));
        tick?.(0);
      });
      expect(raf).toHaveBeenCalled();
    } finally {
      act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });
});
