import { describe, expect, it, vi } from "vitest";
import type { AppBundle } from "./lib/load-app.ts";

// A browser that never sent a report asks nothing about fixed ones, and a
// visitor who opted out isn't asked about either: neither loads the UI.

const loads = vi.hoisted(() => ({ count: 0 }));
vi.mock("./lib/load-app.ts", () => ({
  loadApp: () => {
    loads.count += 1;
    return new Promise<AppBundle>(() => {});
  },
}));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("widget.js with nothing to tell", () => {
  it("doesn't ask while opted out, and doesn't load the UI", async () => {
    localStorage.setItem("tellfix:reports:pk_quiet", JSON.stringify(["r1"]));
    const asked: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        asked.push(url);
        return Response.json(
          url.endsWith("/fixed") ? { fixed: ["r1"], forget: [], message: null } : { show: true, review: "none" },
        );
      }),
    );
    document.body.innerHTML = `<script data-project="pk_quiet" data-endpoint="http://x/ingest" data-opt-in="on"></script>`;

    await import("./embed.ts");
    await flush();
    await flush();
    expect(asked).toEqual(["http://x/ingest/access"]);
    expect(loads.count).toBe(0);
    vi.unstubAllGlobals();
  });
});
