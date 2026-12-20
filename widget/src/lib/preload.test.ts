import { expect, it, vi } from "vitest";
import { preloadable } from "./preload.ts";

it("retries a failed hover preload when the visitor clicks before it settles", async () => {
  let rejectPreload!: (error: Error) => void;
  const preload = new Promise<string>((_, reject) => {
    rejectPreload = reject;
  });
  const fetchUi = vi.fn(async () => "ready").mockReturnValueOnce(preload);
  const ui = preloadable(fetchUi);
  ui.preload();
  const opening = ui.load();
  expect(fetchUi).toHaveBeenCalledTimes(1);
  rejectPreload(new Error("offline"));
  await expect(opening).resolves.toBe("ready");
  expect(fetchUi).toHaveBeenCalledTimes(2);
});

it("surfaces a failed retry without starting another request", async () => {
  const fetchUi = vi.fn(async () => {
    throw new Error("offline");
  });
  const ui = preloadable(fetchUi);
  ui.preload();
  await expect(ui.load()).rejects.toThrow("offline");
  expect(fetchUi).toHaveBeenCalledTimes(2);
});

it("forgets a cached import when reset() is called so a retry starts fresh", async () => {
  const fetchUi = vi.fn<() => Promise<string>>().mockResolvedValueOnce("first").mockResolvedValueOnce("second");
  const ui = preloadable(fetchUi);
  await expect(ui.load()).resolves.toBe("first");
  await expect(ui.load()).resolves.toBe("first");
  expect(fetchUi).toHaveBeenCalledTimes(1);

  ui.reset();
  await expect(ui.load()).resolves.toBe("second");
  expect(fetchUi).toHaveBeenCalledTimes(2);
});
