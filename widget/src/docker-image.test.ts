// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// The script tag ships its sibling files: widget.js loads widget-app.js on
// first open, and widget-app.js loads widget-capture-screenshot.js or
// widget-capture-record.js on first capture of that mode, and widget-capture.js
// is for a page still running a widget.js from before that split. In the
// Docker image any missing sibling falls through to the dashboard's index.html.
describe("the Docker image", () => {
  it("serves widget-app.js and the capture bundles beside widget.js", () => {
    const dockerfile = readFileSync(new URL("../../Dockerfile", import.meta.url), "utf8");
    const copies = dockerfile
      .split("\n")
      .filter((line) => line.startsWith("COPY --from=build /app/widget/dist/"))
      .join("\n");
    expect(copies).toMatch(/\/widget\.js\b/);
    expect(copies).toMatch(/\/widget-app\.js\b/);
    expect(copies).toMatch(/\/widget-capture-screenshot\.js\b/);
    expect(copies).toMatch(/\/widget-capture-record\.js\b/);
    expect(copies).toMatch(/\/widget-capture\.js\b/);
  });
});
