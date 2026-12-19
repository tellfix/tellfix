import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { everyMinute } from "./timer.ts";

describe("everyMinute", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs the job each minute, skipping a tick while a run is still going", async () => {
    let release: () => void = () => {};
    const job = vi.fn(() => new Promise<void>((resolve) => (release = resolve)));
    const stop = everyMinute(job);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(job).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(job).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(job).toHaveBeenCalledTimes(2);

    stop();
    release();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(job).toHaveBeenCalledTimes(2);
  });

  it("keeps going after a run fails", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const job = vi.fn().mockRejectedValueOnce(new Error("db down")).mockResolvedValue(undefined);
    const stop = everyMinute(job);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(job).toHaveBeenCalledTimes(2);
    expect(errors).toHaveBeenCalledWith("[timer] scheduled job failed:", expect.any(Error));
    stop();
    errors.mockRestore();
  });
});
