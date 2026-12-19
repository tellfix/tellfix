// The source Firefox Add-ons asks for with a bundled extension: what its
// reviewers need to rebuild firefox.zip and check it matches, and nothing
// else of the repository. Writes dist/source.zip:
//
//   README.md                 how to build (this package's README)
//   package.json, pnpm-lock.yaml, pnpm-workspace.yaml, tsconfig.base.json
//   extension/                this package
//   widget/                   the widget it ships, built from source
//   packages/core, packages/react, packages/shared   what the widget is made of
//
// Only files git tracks, so nothing local (node_modules, .env, builds) gets in.
// Run with `pnpm -F @tellfix/extension source`.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { zip } from "./zip.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "../..");
const out = process.env.TELLFIX_EXTENSION_OUT || join(HERE, "../dist");

/** The repository paths the build reads. */
export const SOURCE_PATHS = [
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  "extension",
  "widget",
  "packages/core",
  "packages/react",
  "packages/shared",
];

const files = execFileSync("git", ["ls-files", "-z", "--", ...SOURCE_PATHS], { cwd: REPO, encoding: "utf8" })
  .split("\0")
  .filter(Boolean);

const entries = files.map((name) => ({ name, data: readFileSync(join(REPO, name)) }));
entries.push({ name: "README.md", data: readFileSync(join(HERE, "../README.md")) });

mkdirSync(out, { recursive: true });
writeFileSync(join(out, "source.zip"), zip(entries));
console.log(`wrote ${join(out, "source.zip")}: ${entries.length} files`);
