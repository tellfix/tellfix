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
