// Gathers what the Worker serves as static assets into backend/.worker-assets:
// the built dashboard, plus the script tag's files beside it. widget.js loads
// widget-app.js from next to itself on first open, and that loads
// widget-capture-screenshot.js or widget-capture-record.js on first capture.
// widget-capture.js is for a page still running a widget.js from before that
// split. The same layout the Docker `web` image serves from /srv/app. Run
// after building dashboard and widget.
import { cpSync, existsSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const out = join(root, "backend/.worker-assets");
const sources: [string, string][] = [
  [join(root, "dashboard/dist"), out],
  [join(root, "widget/dist/widget.js"), join(out, "widget.js")],
  [join(root, "widget/dist/widget-app.js"), join(out, "widget-app.js")],
  [join(root, "widget/dist/widget-capture-screenshot.js"), join(out, "widget-capture-screenshot.js")],
  [join(root, "widget/dist/widget-capture-record.js"), join(out, "widget-capture-record.js")],
  [join(root, "widget/dist/widget-capture.js"), join(out, "widget-capture.js")],
];

/** Cloudflare's `_headers`. widget.js keeps one URL across releases, so it
 *  keeps the default (revalidated on every load). It asks for each sibling
 *  with a hash of the file's contents (`widget-app.js?v=1a2b3c4d5e`), so those
 *  can be kept: a new release asks under a new URL. widget-capture.js is
 *  asked for without one and keeps the default. */
const headers = ["widget-app.js", "widget-capture-screenshot.js", "widget-capture-record.js"]
  .map((file) => `/${file}\n  Cache-Control: public, max-age=31536000, immutable\n`)
  .join("\n");

for (const [from] of sources) {
  if (!existsSync(from)) {
    console.error(`${from} is missing: build the dashboard and the widget first.`);
    process.exit(1);
  }
}
rmSync(out, { recursive: true, force: true });
for (const [from, to] of sources) cpSync(from, to, { recursive: true });
writeFileSync(join(out, "_headers"), headers);
console.log(`Worker assets ready in ${out}`);
