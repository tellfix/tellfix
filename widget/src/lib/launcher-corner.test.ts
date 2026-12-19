import { afterEach, describe, expect, it, vi } from "vitest";
import { CORNER_KEY, loadCorner, saveCorner } from "./launcher-corner.ts";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("the remembered launcher corner", () => {
  it("is nothing until the end user moves it, then the corner they chose", () => {
    expect(loadCorner()).toBeNull();
    saveCorner("top-left");
    expect(localStorage.getItem(CORNER_KEY)).toBe("top-left");
    expect(loadCorner()).toBe("top-left");
    saveCorner("bottom-left");
    expect(loadCorner()).toBe("bottom-left");
    saveCorner(null);
    expect(localStorage.getItem(CORNER_KEY)).toBeNull();
    expect(loadCorner()).toBeNull();
  });

  it("ignores a stored value that is not a corner", () => {
    localStorage.setItem(CORNER_KEY, "middle");
    expect(loadCorner()).toBeNull();
  });

  it("does without storage that throws, as in a sandboxed frame", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(() => saveCorner("top-right")).not.toThrow();
    expect(loadCorner()).toBeNull();
  });
});
