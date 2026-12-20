// @tellfix/web/build - keeps React component names in a production build.
//
// A report names the component under what the user marked (`SettingsPage ›
// BillingCard › SaveButton`). React only knows a component by its function's
// name, and a minifier renames functions, so a production build reports `a › b`.
// This entry runs at build time, in Node: it gives every component a module
// declares at its top level a `displayName` string, which no minifier
// touches. Nothing here is loaded by the page.
//
//   Vite:     plugins: [react(), tellfixNames()]
//   Next.js:  export default withTellfixNames(nextConfig)
//   webpack:  a rule with the loader `@tellfix/web/names-loader`

/** Files the transform reads by default: JSX and TSX, outside node_modules. */
const COMPONENT_FILE = /\.[jt]sx$/;
const DEPENDENCY = /[\\/]node_modules[\\/]/;
/** A `"use server"` file may only export server actions: it is left alone. */
const SERVER_ACTIONS = /^(?:\s|\/\/[^\n]*\n|\/\*[\s\S]*?\*\/)*["']use server["']/;
/** A Pages Router page with a data function. Next drops from the browser
 *  bundle whatever only that function uses (a database client, say), so a
 *  line that names every binding would pull it back in: there only exported
 *  bindings, which the page keeps anyway, are named. */
const DATA_FUNCTION = /\bexport\b[^;\n]*\b(?:getServerSideProps|getStaticProps|getStaticPaths)\b/;

// Declarations at the start of a line, the way formatted code writes a
// module's top level: functions, classes, and `const`/`let`/`var` bindings
// (which cover arrow functions, `memo(...)` and `forwardRef(...)`).
const DECLARATION =
  /^(?:export\s+(?:default\s+)?)?(?:(?:async\s+)?function\s*\*?\s*|(?:abstract\s+)?class\s+|(?:const|let|var)\s+)([A-Z][\w$]*)/gm;

/** Names a module declares at its top level that could be components (a
 *  React component's name starts with a capital letter), in order. Some are
 *  constants (`API_URL`): the line `nameComponents()` adds skips anything
 *  that is not a function or a React object. */
export function componentNames(code: string): string[] {
  const exportedOnly = DATA_FUNCTION.test(code);
  const names = new Set<string>();
  for (const match of code.matchAll(DECLARATION)) {
    if (exportedOnly && !match[0].startsWith("export")) continue;
    names.add(match[1] as string);
  }
  return [...names];
}

/** React's own component objects, by their `$$typeof`. An element (`const
 *  Icon = <Svg />`) has one too, but it is no component, and React freezes it
 *  in development, where setting a property on it throws. */
const REACT_TYPES = `[Symbol.for("react.memo"), Symbol.for("react.forward_ref"), Symbol.for("react.lazy")]`;

/** `code` with a `displayName` set on each component it declares at its top
 *  level, or `undefined` when there is nothing to name (no component, a
 *  `"use server"` file, a file in node_modules, or one `include` leaves out).
 *
 *  The lines are appended after the module's own code, so every line before
 *  them keeps its place and the source map stays right. Each one checks its
 *  binding first: only functions, classes and React's own objects (`memo`,
 *  `forwardRef`, `lazy`) are named, and a `displayName` already set is kept. */
export function nameComponents(code: string, file = "", include: RegExp = COMPONENT_FILE): string | undefined {
  if (file) {
    const path = file.split("?")[0] as string;
    if (!include.test(path) || DEPENDENCY.test(path)) return undefined;
  }
  if (SERVER_ACTIONS.test(code)) return undefined;
  const names = componentNames(code);
  if (names.length === 0) return undefined;
  const lines = names.map(
    (name) =>
      `if ((typeof ${name} === "function" || (typeof ${name} === "object" && ${name} !== null && ${REACT_TYPES}.includes(${name}.$$typeof))) && !${name}.displayName) ${name}.displayName = ${JSON.stringify(name)};`,
  );
  return `${code}${code.endsWith("\n") ? "" : "\n"}// Added by @tellfix/web/build: component names a minifier keeps.\n${lines.join("\n")}\n`;
}

export type NamesOptions = {
  /** Which files to name, by path. Default: `.jsx` and `.tsx` files outside
   *  node_modules. */
  include?: RegExp;
};

/** The parts of a Vite (or Rollup, or Rolldown) plugin this one uses, so the
 *  package needs no Vite types. */
export type NamesVitePlugin = {
  name: string;
  enforce: "pre";
  apply: "build";
  transform: (code: string, id: string) => { code: string; map: null } | undefined;
};

/** A Vite plugin that keeps component names in `vite build`. Put it in
 *  `plugins` beside `@vitejs/plugin-react`; it reads your source before that
 *  plugin compiles it, and does nothing in `vite dev`, which keeps names. */
export function tellfixNames(options: NamesOptions = {}): NamesVitePlugin {
  return {
    name: "tellfix-names",
    enforce: "pre",
    apply: "build",
    transform(code, id) {
      const named = nameComponents(code, id, options.include);
      // The appended lines move no code, so `map: null` keeps the old map.
      return named === undefined ? undefined : { code: named, map: null };
    },
  };
}

/** The loader's name, as webpack and Turbopack resolve it. */
export const NAMES_LOADER = "@tellfix/web/names-loader";

type WebpackRule = { test?: unknown; exclude?: unknown; enforce?: string; use?: unknown };
type WebpackConfig = { module?: { rules?: unknown[] } };
type WebpackContext = { dev?: boolean; isServer?: boolean };
type TurbopackRules = Record<string, unknown>;

/** A Turbopack rule of yours for a glob, as a list of rule objects, so ours
 *  can go after it. A list of loaders (`["my-loader"]`, the shorthand)
 *  becomes one rule with those loaders. */
function ownRules(own: unknown): unknown[] {
  if (own === undefined) return [];
  if (!Array.isArray(own)) return [own];
  const isLoader = (item: unknown) =>
    typeof item === "string" || (typeof item === "object" && item !== null && "loader" in item);
  return own.length > 0 && own.every(isLoader) ? [{ loaders: own }] : own;
}

/** The parts of a Next.js config this helper reads and writes. */
export type NextConfigLike = {
  turbopack?: { rules?: TurbopackRules };
  webpack?: ((config: never, context: never) => unknown) | null;
};

/** A Next.js config that keeps component names in `next build`, with
 *  Turbopack (the default) or `--webpack`. It adds a loader for your own
 *  `.jsx` and `.tsx` files in the browser bundle of a production build, and
 *  keeps the rest of your config as it is. */
export function withTellfixNames<T extends NextConfigLike>(config?: T): T;
/** A config written as a function of the build phase is wrapped as one. */
export function withTellfixNames<A extends unknown[], T extends NextConfigLike>(
  config: (...args: A) => T | Promise<T>,
): (...args: A) => Promise<T>;
export function withTellfixNames<T extends NextConfigLike>(
  config: T | ((...args: unknown[]) => T | Promise<T>) = {} as T,
): T | ((...args: unknown[]) => Promise<T>) {
  if (typeof config === "function") return async (...args) => withTellfixNames(await config(...args));
  const rule = {
    loaders: [NAMES_LOADER],
    condition: { all: ["production", "browser", { not: "foreign" }] },
  };
  const rules: TurbopackRules = { ...config.turbopack?.rules };
  for (const glob of ["*.jsx", "*.tsx"]) rules[glob] = [...ownRules(rules[glob]), rule];
  const userWebpack = config.webpack as
    | ((config: WebpackConfig, context: WebpackContext) => WebpackConfig)
    | null
    | undefined;
  return {
    ...config,
    turbopack: { ...config.turbopack, rules },
    webpack(webpackConfig: WebpackConfig, context: WebpackContext) {
      if (!context.dev && !context.isServer) {
        webpackConfig.module ??= {};
        webpackConfig.module.rules ??= [];
        const added: WebpackRule = {
          test: COMPONENT_FILE,
          exclude: DEPENDENCY,
          enforce: "pre",
          use: [{ loader: NAMES_LOADER }],
        };
        webpackConfig.module.rules.push(added);
      }
      return userWebpack ? userWebpack(webpackConfig, context) : webpackConfig;
    },
  };
}
