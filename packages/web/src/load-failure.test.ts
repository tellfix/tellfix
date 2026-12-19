import { afterEach, describe, expect, it, vi } from "vitest";
import { init } from "./index.ts";

// The widget's code is a chunk of its own, and a chunk can fail to load: the
// host deployed over it, or the network dropped.
vi.mock("@tellfix/widget", () => {
  throw new Error("chunk gone");
});

const originalConsoleError = console.error;

afterEach(() => {
  vi.restoreAllMocks();
});

describe("init, when the widget's code cannot be loaded", () => {
  it("says so once, gives the console back and leaves the page as it was", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const handle = init({ projectKey: "pk_test" });
    handle.open();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledWith("[tellfix] the widget could not be loaded", expect.any(Error));
    logged.mockRestore();
    expect(console.error).toBe(originalConsoleError);
    expect(document.getElementById("tellfix-widget")).toBeNull();
    // Still a handle: the host's calls do nothing, and none of them throws.
    expect(() => {
      handle.identify({ id: "u1" });
      handle.open();
      handle.destroy();
    }).not.toThrow();
  });
});
