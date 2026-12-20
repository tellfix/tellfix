import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));

/** What a host installs beside this package: its dependencies and peers
 *  (the frameworks among them optional: an app has the one it is written
 *  in). All the rest (core, react, vue, svelte, angular, widget, shared) is
 *  bundled in, so `@tellfix/web` is
 *  the only Tellfix package for npm. */
const pkg = JSON.parse(readFileSync(here("./package.json"), "utf8")) as {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};
const installed = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.peerDependencies ?? {})];
const external = (id: string) => installed.some((name) => id === name || id.startsWith(`${name}/`));

const widgetBuild = here("../../widget/dist/index.js");
if (!existsSync(widgetBuild)) {
  throw new Error(
    `${widgetBuild} is missing: build this package with its dependencies, pnpm -F "@tellfix/web..." build`,
  );
}

// The widget is taken from its own ES build (`widget/dist`, built first: it is
// a devDependency), which has already compiled its Tailwind stylesheet and
// split its screens into lazy chunks. core, react, vue, svelte, angular and shared come from source.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@tellfix\/widget$/, replacement: widgetBuild },
      { find: /^@tellfix\/widget\/(ui|markup)$/, replacement: here("../../widget/dist/$1.js") },
    ],
  },
  build: {
    lib: {
      entry: {
        index: here("./src/index.ts"),
        react: here("./src/react.tsx"),
        vue: here("./src/vue.ts"),
        svelte: here("./src/svelte.ts"),
        angular: here("./src/angular.ts"),
        core: here("./src/core.ts"),
        ui: here("./src/ui.ts"),
        markup: here("./src/markup.ts"),
        build: here("./src/build.ts"),
        "names-loader": here("./src/names-loader.ts"),
      },
      formats: ["es"],
      fileName: (_format, name) => `${name}.js`,
    },
    rolldownOptions: {
      external,
    },
  },
});
