import { dirname } from "node:path";

import type { Io } from "../io.ts";

// What `tellfix init` is looking at: which framework the app in the current
// folder is built with, the file the widget goes in, and the package manager
// that installs it. All of it from the folder's own files: nothing is run.

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

/** Where the widget goes, as `init` can do it itself. */
export type Setup =
  /** The root layout, `app/layout.tsx`: `<Tellfix />` in its body. */
  | { kind: "next-app"; name: string; file: string }
  /** `pages/_app.tsx`, made when there is none. */
  | { kind: "next-pages"; name: string; file: string; typescript: boolean }
  /** The entry that renders `<App />`: `<Tellfix />` beside it. */
  | { kind: "react"; name: string; file: string }
  /** The entry of any other bundled app: `init()` in it. */
  | { kind: "bundled"; name: string; file: string }
  /** `index.html` with no build step: the script tag before `</body>`. */
  | { kind: "html"; name: string; file: string }
  /** Something `init` does not edit: it prints what to paste instead. */
  | { kind: "manual"; name: string | null; snippet: "component" | "init" | "tag"; guide: string };

export interface Detected {
  setup: Setup;
  packageManager: PackageManager;
  /** Whether there is a package.json: without one there is nothing to install into. */
  hasPackageJson: boolean;
}

const GUIDES = "https://tellfix.app/install";

/** Frameworks with a guide of their own and no single file `init` can edit
 *  safely: a server-rendered app's client entry is the framework's to make. */
const MANUAL: readonly { dep: string; name: string; guide: string }[] = [
  { dep: "nuxt", name: "Nuxt", guide: "nuxt" },
  { dep: "@sveltejs/kit", name: "SvelteKit", guide: "sveltekit" },
  { dep: "astro", name: "Astro", guide: "astro" },
  { dep: "@angular/core", name: "Angular", guide: "angular" },
  { dep: "@react-router/dev", name: "React Router", guide: "react-router" },
  { dep: "@remix-run/react", name: "Remix", guide: "react-router" },
  { dep: "gatsby", name: "Gatsby", guide: "react" },
];

/** Bundled apps by what they are built with, the first that matches named. */
const BUNDLED: readonly { dep: string; name: string }[] = [
  { dep: "vue", name: "Vue" },
  { dep: "svelte", name: "Svelte" },
  { dep: "solid-js", name: "Solid" },
  { dep: "preact", name: "Preact" },
  { dep: "lit", name: "Lit" },
  { dep: "vite", name: "Vite" },
  { dep: "webpack", name: "webpack" },
  { dep: "parcel", name: "Parcel" },
  { dep: "@rsbuild/core", name: "Rsbuild" },
  { dep: "esbuild", name: "esbuild" },
];

const REACT_ENTRIES = [
  "src/main.tsx",
  "src/main.jsx",
  "src/index.tsx",
  "src/index.jsx",
  "src/main.ts",
  "src/main.js",
  "src/index.ts",
  "src/index.js",
];
const ENTRIES = [
  "src/main.ts",
  "src/main.js",
  "src/index.ts",
  "src/index.js",
  "src/main.tsx",
  "src/main.jsx",
  "main.ts",
  "main.js",
  "index.ts",
  "index.js",
];
const EXTENSIONS = ["tsx", "jsx", "ts", "js"];

const LOCKFILES: readonly [string, PackageManager][] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  ["yarn.lock", "yarn"],
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
];

interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  packageManager?: string;
}

function parsePackageJson(text: string): PackageJson {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" && value !== null ? (value as PackageJson) : {};
  } catch {
    return {};
  }
}

/** The package manager: package.json's `packageManager` field, else the
 *  lockfile nearest above the folder (a workspace keeps one at its root),
 *  else npm. */
export async function packageManagerFor(io: Io, cwd: string, pkg: PackageJson | null): Promise<PackageManager> {
  const named = pkg?.packageManager?.split("@")[0];
  if (named === "npm" || named === "pnpm" || named === "yarn" || named === "bun") return named;
  for (let dir = cwd; ; dir = dirname(dir)) {
    for (const [file, manager] of LOCKFILES) {
      if (await io.files.exists(io.join(dir, file))) return manager;
    }
    if (dirname(dir) === dir) return "npm";
  }
}

export function installCommand(manager: PackageManager, pkg = "@tellfix/web"): string {
  return manager === "npm" ? `npm install ${pkg}` : `${manager} add ${pkg}`;
}

async function first(io: Io, cwd: string, candidates: readonly string[]): Promise<string | null> {
  for (const candidate of candidates) {
    if (await io.files.exists(io.join(cwd, candidate))) return candidate;
  }
  return null;
}

/** The React entry: the first that renders `<App />`, or else the first there is. */
async function reactEntry(io: Io, cwd: string): Promise<string | null> {
  let found: string | null = null;
  for (const candidate of REACT_ENTRIES) {
    const text = await io.files.read(io.join(cwd, candidate));
    if (text === null) continue;
    if (/<App\s*\/>/.test(text)) return candidate;
    found ??= candidate;
  }
  return found;
}

async function next(io: Io, cwd: string): Promise<Setup> {
  const name = "Next.js";
  for (const base of ["app", "src/app"]) {
    const layout = await first(
      io,
      cwd,
      EXTENSIONS.map((ext) => `${base}/layout.${ext}`),
    );
    if (layout) return { kind: "next-app", name: `${name} (App Router)`, file: layout };
  }
  for (const base of ["pages", "src/pages"]) {
    const app = await first(
      io,
      cwd,
      EXTENSIONS.map((ext) => `${base}/_app.${ext}`),
    );
    if (app) return { kind: "next-pages", name: `${name} (Pages Router)`, file: app, typescript: /\.tsx?$/.test(app) };
  }
  const typescript = await io.files.exists(io.join(cwd, "tsconfig.json"));
  for (const base of ["pages", "src/pages"]) {
    if (await io.files.exists(io.join(cwd, base))) {
      return {
        kind: "next-pages",
        name: `${name} (Pages Router)`,
        file: `${base}/_app.${typescript ? "tsx" : "jsx"}`,
        typescript,
      };
    }
  }
  return { kind: "manual", name, snippet: "component", guide: `${GUIDES}/nextjs` };
}

/** What the app in `cwd` is and where the widget goes in it. */
export async function detect(io: Io, cwd: string): Promise<Detected> {
  const text = await io.files.read(io.join(cwd, "package.json"));
  const pkg = text === null ? null : parsePackageJson(text);
  const packageManager = await packageManagerFor(io, cwd, pkg);
  const done = (setup: Setup): Detected => ({ setup, packageManager, hasPackageJson: pkg !== null });
  const html = await first(io, cwd, ["index.html"]);

  if (!pkg) {
    if (html) return done({ kind: "html", name: "HTML", file: html });
    return done({ kind: "manual", name: null, snippet: "tag", guide: GUIDES });
  }

  const deps = { ...pkg.devDependencies, ...pkg.dependencies };
  const has = (dep: string) => dep in deps;

  if (has("next")) return done(await next(io, cwd));
  const manual = MANUAL.find(({ dep }) => has(dep));
  if (manual) return done({ kind: "manual", name: manual.name, snippet: "init", guide: `${GUIDES}/${manual.guide}` });

  if (has("react") && has("react-dom")) {
    const entry = await reactEntry(io, cwd);
    if (entry) return done({ kind: "react", name: "React", file: entry });
    return done({ kind: "manual", name: "React", snippet: "component", guide: `${GUIDES}/react` });
  }

  const bundled = BUNDLED.find(({ dep }) => has(dep));
  if (bundled) {
    const entry = await first(io, cwd, ENTRIES);
    if (entry) return done({ kind: "bundled", name: bundled.name, file: entry });
    const guide = bundled.dep === "vue" ? `${GUIDES}/vue` : GUIDES;
    return done({ kind: "manual", name: bundled.name, snippet: "init", guide });
  }

  // A package.json with nothing that bundles: a site with a script or two.
  if (html) return done({ kind: "html", name: "HTML", file: html });
  return done({ kind: "manual", name: null, snippet: "tag", guide: GUIDES });
}
