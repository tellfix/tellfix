import { describe, expect, it } from "vitest";

import { isChunkLoadError, noteChunkReload, shouldReloadForChunk } from "./chunk-reload";

function memoryStorage(initial?: string) {
  const items = new Map<string, string>(initial ? [["tellfix:chunk-reload", initial]] : []);
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
  };
}

describe("isChunkLoadError", () => {
  it.each([
    ["Chrome", new TypeError("Failed to fetch dynamically imported module: https://x/assets/Reports-1.js")],
    ["Safari", new TypeError("Importing a module script failed.")],
    ["Safari, given a page", new TypeError("'text/html' is not a valid JavaScript MIME type.")],
    ["Firefox", new TypeError("error loading dynamically imported module: https://x/assets/Reports-1.js")],
    ["Vite CSS", new Error("Unable to preload CSS for /assets/Report-1.css")],
  ])("knows %s's wording", (_, error) => {
    expect(isChunkLoadError(error)).toBe(true);
  });

  it("leaves every other failure alone", () => {
    expect(isChunkLoadError(new Error("Render boom"))).toBe(false);
    expect(isChunkLoadError("Failed to fetch dynamically imported module")).toBe(false);
    expect(isChunkLoadError(null)).toBe(false);
  });
});

describe("shouldReloadForChunk", () => {
  const now = 1_000_000_000;

  it("reloads the first time", () => {
    expect(shouldReloadForChunk(memoryStorage(), now, true)).toBe(true);
  });

  it("doesn't reload again straight after reloading", () => {
    const storage = memoryStorage();
    noteChunkReload(storage, now);
    expect(shouldReloadForChunk(storage, now + 5_000, true)).toBe(false);
    expect(shouldReloadForChunk(storage, now + 61_000, true)).toBe(true);
  });

  it("doesn't reload offline", () => {
    expect(shouldReloadForChunk(memoryStorage(), now, false)).toBe(false);
  });

  it("doesn't reload when storage is blocked", () => {
    const blocked = {
      getItem: () => {
        throw new Error("SecurityError");
      },
    };
    expect(shouldReloadForChunk(blocked, now, true)).toBe(false);
  });
});
