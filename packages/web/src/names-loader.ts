// @tellfix/web/names-loader - the webpack (and Turbopack) loader behind
// `withTellfixNames()`: it runs `nameComponents()` from ./build on each file.
// Your own webpack config can use it directly:
//
//   { test: /\.[jt]sx$/, exclude: /node_modules/, enforce: "pre", use: ["@tellfix/web/names-loader"] }

import { nameComponents } from "./build.ts";

/** What webpack and Turbopack hand a loader as `this`. */
type LoaderContext = { resourcePath?: string };

// webpack calls a loader with the file as `this`.
function tellfixNamesLoader(this: LoaderContext | undefined, source: string): string {
  return nameComponents(source, this?.resourcePath ?? "") ?? source;
}

export default tellfixNamesLoader;
