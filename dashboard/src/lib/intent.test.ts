import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { hoverIntent } from "./intent";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("hoverIntent", () => {
  it("runs once the pointer has rested", () => {
    const run = vi.fn();
    const intent = hoverIntent(run, 80);
    intent.enter();
    vi.advanceTimersByTime(79);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledOnce();
  });

  it("doesn't run for a pointer passing over", () => {
    const run = vi.fn();
    const intent = hoverIntent(run, 80);
    intent.enter();
    vi.advanceTimersByTime(40);
    intent.leave();
    vi.advanceTimersByTime(200);
    expect(run).not.toHaveBeenCalled();
  });

  it("starts over when the pointer comes back, and runs once", () => {
    const run = vi.fn();
    const intent = hoverIntent(run, 80);
    intent.enter();
    vi.advanceTimersByTime(60);
    intent.enter();
    vi.advanceTimersByTime(60);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(20);
    expect(run).toHaveBeenCalledOnce();
  });
});
