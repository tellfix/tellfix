// Builds the extension for Chrome, Firefox and Safari from this one source:
//
//   dist/chrome/   and dist/chrome.zip     (the Chrome Web Store, and Edge)
//   dist/firefox/  and dist/firefox.zip    (Firefox Add-ons)
//   dist/safari/   and dist/safari.zip     (Safari Web Extension Packager)
//
// Run with `pnpm -F @tellfix/extension build`, or `node scripts/build.ts` here
// (Node 22.18 or later runs the TypeScript as it is). Settings, all optional:
//
//   TELLFIX_API_URL                 the Tellfix to talk to (default
//                                   https://app.tellfix.app), for
//                                   self-hosting and development
//   TELLFIX_EXTENSION_OUT           where to build (default ./dist)
//   TELLFIX_EXTENSION_EXTRA_HOSTS   more host permissions, comma-separated:
//                                   only for the browser test's build
//
// Everything the extension runs is in its package: the widget is built from
// ../widget (`vite build --mode extension`) with its libraries inside, and
// nothing is loaded from the network at run time.

import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

import { BROWSERS, manifest, type Browser } from "../src/manifest.ts";
import { asciiOnly } from "./ascii.ts";
import { zip } from "./zip.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const WIDGET = join(ROOT, "../widget");

const apiUrl = process.env.TELLFIX_API_URL || "https://app.tellfix.app";
const out = process.env.TELLFIX_EXTENSION_OUT || join(ROOT, "dist");
const extraHosts = (process.env.TELLFIX_EXTENSION_EXTRA_HOSTS ?? "")
  .split(",")
  .map((host) => host.trim())
  .filter(Boolean);
const { version } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { version: string };

/** The widget as the extension injects it, built from its own package. */
async function buildWidget(): Promise<string> {
  await build({ root: WIDGET, configFile: join(WIDGET, "vite.config.ts"), mode: "extension", logLevel: "warn" });
  return join(WIDGET, "dist/extension/widget-ext.js");
}

/** One of the extension's own scripts, as a classic script with no imports. */
async function buildScript(entry: string, name: string, dir: string, browser: Browser): Promise<void> {
  await build({
    configFile: false,
    root: ROOT,
    logLevel: "warn",
    define: {
      __TELLFIX_API_URL__: JSON.stringify(apiUrl),
      __TELLFIX_BROWSER__: JSON.stringify(browser),
    },
    build: {
      outDir: dir,
      emptyOutDir: false,
      // Readable as shipped: the stores' reviewers read these files.
      minify: false,
      lib: {
        entry: join(ROOT, "src", entry),
        name: `tellfix_${name.replace(/[^a-zA-Z0-9_]/g, "_")}`,
        formats: ["iife"],
        fileName: () => `${name}.js`,
      },
    },
  });
}

/** Every file under `dir`, as zip entries named from `dir`. */
function filesOf(dir: string, prefix = ""): { name: string; data: Uint8Array }[] {
  return readdirSync(join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name;
    return entry.isDirectory() ? filesOf(dir, name) : [{ name, data: readFileSync(join(dir, name)) }];
  });
}

const widget = await buildWidget();
for (const browser of BROWSERS) {
  const dir = join(out, browser);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, "icons"), { recursive: true });

  await buildScript("background.ts", "background", dir, browser);
  await buildScript("content.ts", "content", dir, browser);
  await buildScript("early-collector.ts", "early-collector", dir, browser);
  await buildScript("popup.ts", "popup", dir, browser);
  for (const file of ["popup.html", "popup.css"]) copyFileSync(join(ROOT, "src", file), join(dir, file));
  for (const icon of readdirSync(join(ROOT, "icons")))
    copyFileSync(join(ROOT, "icons", icon), join(dir, "icons", icon));
  for (const script of ["background.js", "content.js", "early-collector.js", "popup.js"]) {
    writeFileSync(join(dir, script), asciiOnly(readFileSync(join(dir, script), "utf8")));
  }
  writeFileSync(join(dir, "widget-ext.js"), asciiOnly(readFileSync(widget, "utf8")));
  writeFileSync(
    join(dir, "manifest.json"),
    `${JSON.stringify(manifest({ browser, version, apiUrl, extraHosts }), null, 2)}\n`,
  );

  writeFileSync(join(out, `${browser}.zip`), zip(filesOf(dir)));
  console.log(`built ${join(out, browser)} and ${browser}.zip, for ${apiUrl}`);
}
