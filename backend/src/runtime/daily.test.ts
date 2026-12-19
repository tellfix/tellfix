import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runDaily } from "./daily.ts";

describe("runDaily", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("runs a minute after boot, then once a day", async () => {
    const task = vi.fn(async () => {});
    const stop = runDaily("test", task);
    expect(task).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(task).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
    expect(task).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(2 * 24 * 60 * 60 * 1000);
    expect(task).toHaveBeenCalledTimes(2);
  });

  it("skips a run while the last is still going, and keeps going after a failure", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    let finish = () => {};
    const task = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (finish = resolve)))
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue(undefined);
    const stop = runDaily("test", task, { firstDelayMs: 10, everyMs: 100 });
    await vi.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledWith("[test] failed:", expect.any(Error));
    await vi.advanceTimersByTimeAsync(100);
    expect(task).toHaveBeenCalledTimes(3);
    stop();
  });
});
