import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

const entry = (file: string) => fileURLToPath(new URL(file, import.meta.url));

/** Everything the package declares as a dependency or peer stays external in
 *  the ES build, so a host installs one copy of each. */
const pkg = JSON.parse(readFileSync(entry("./package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};
const externals = [
  ...Object.keys(pkg.dependencies ?? {}),
  ...Object.keys(pkg.peerDependencies ?? {}),
  "react-dom/client",
  "react/jsx-runtime",
];

/** The capture libraries, which `widget.js` and `widget-app.js` must not
 *  contain. embed.ts hands core a loader that fetches each mode's sibling
 *  script (`widget-capture-screenshot.js` or `widget-capture-record.js`), so
 *  core's default loader is never called there; external, its `import()`s stay
 *  as dead expressions instead of pulling either library into the bundle. */
const captureLibs = ["rrweb", "modern-screenshot"];

// Six builds from one source:
//
// - default: the thin vanilla-DOM script-tag loader `widget.js`, with zero
//   React, zero screens, and only minimal launcher CSS.
// - `--mode app`: `widget-app.js`, an IIFE with React 19, @tellfix/react, all
//   seven screens, and the full stylesheet, loaded lazily by `widget.js` on
//   first user interaction.
// - `--mode capture-screenshot`: `widget-capture-screenshot.js`,
//   modern-screenshot as its own IIFE, fetched only when taking a screenshot.
// - `--mode capture-record`: `widget-capture-record.js`, rrweb as its own IIFE,
//   fetched only when recording a session.
// - `--mode extension`: `extension/widget-ext.js`, the copy the browser
//   extension (extension/) ships and injects into the pages it reports on.
//   One IIFE with the capture libraries bundled in: an extension may only run
//   code from its own package, so nothing is fetched later.
// - `--mode lib`: ES modules of the library entries (`.`, `./ui`, `./markup`)
//   for bundler hosts, with React and the other @tellfix packages left
//   external so the host ends up with one copy of each.
export default defineConfig(({ command, mode }) => {
  const lib = mode === "lib";
  const app = mode === "app";
  const captureScreenshot = mode === "capture-screenshot";
  const captureRecord = mode === "capture-record";
  const extension = mode === "extension";
  return {
    plugins: [react(), tailwindcss()],
    resolve: {
      alias: { "@": entry("./src") },
    },
    // Vite doesn't inject process.env.NODE_ENV in lib builds; the bundled React
    // in the IIFE needs it. The ES build leaves React to the host's bundler.
    define: command === "build" && !lib ? { "process.env.NODE_ENV": JSON.stringify("production") } : {},
    build: extension
      ? {
          lib: {
            entry: entry("./src/extension-entry.ts"),
            name: "TellfixExtension",
            formats: ["iife"],
            fileName: () => "extension/widget-ext.js",
          },
          cssCodeSplit: false,
          emptyOutDir: false,
        }
      : app
      ? {
          lib: {
            entry: entry("./src/app-entry.ts"),
            name: "TellfixApp",
            formats: ["iife"],
            fileName: () => "widget-app.js",
          },
          rollupOptions: { external: captureLibs },
          cssCodeSplit: false,
          emptyOutDir: false,
        }
      : captureScreenshot
      ? {
          lib: {
            entry: entry("./src/capture-screenshot-entry.ts"),
            name: "TellfixCaptureScreenshot",
            formats: ["iife"],
            fileName: () => "widget-capture-screenshot.js",
          },
          emptyOutDir: false,
        }
      : captureRecord
      ? {
          lib: {
            entry: entry("./src/capture-record-entry.ts"),
            name: "TellfixCaptureRecord",
            formats: ["iife"],
            fileName: () => "widget-capture-record.js",
          },
          emptyOutDir: false,
        }
      : lib
      ? {
          // One build for every entry, so the screens `./ui` exports and the
          // chunk `<TellfixWidget />` loads lazily share their modules.
          lib: {
            entry: {
              index: entry("./src/index.ts"),
              ui: entry("./src/ui.ts"),
              markup: entry("./src/markup.ts"),
            },
            formats: ["es"],
            fileName: (_format, name) => `${name}.js`,
          },
          rollupOptions: {
            external: externals,
            // The stylesheet in a chunk of its own, which `src/ui.ts` reaches
            // last, so it is imported after the screens: the lazy chunk a host
            // bundles gzips ~0.7 KB smaller with their class names ahead of
            // the CSS.
            output: {
              manualChunks: (id) => (id.includes("/src/lib/stylesheet.ts") ? "stylesheet" : undefined),
            },
          },
          cssCodeSplit: false,
          // the IIFE build has already emptied dist/
          emptyOutDir: false,
        }
      : {
          lib: {
            entry: entry("./src/embed.ts"),
            name: "Tellfix",
            formats: ["iife"],
            fileName: () => "widget.js",
          },
          rollupOptions: { external: captureLibs },
          cssCodeSplit: false,
          emptyOutDir: true,
        },
  };
});
