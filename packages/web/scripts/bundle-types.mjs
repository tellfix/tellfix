// Folds the internal packages' type declarations into dist/, so the published
// `@tellfix/web` names no other Tellfix package, and fails the build if any
// file in dist still does (those packages are not on npm). Runs after `tsc` has written
// dist/*.d.ts for this package, and after core, react, vue, svelte, angular, shared and widget have
// built theirs (they are devDependencies, so pnpm builds them first).
//
// Each one is copied to dist/types/<name>/, and every `@tellfix/<name>` import
// in dist is rewritten to a relative path into that folder.
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const web = fileURLToPath(new URL("../", import.meta.url));
const dist = join(web, "dist");
const types = join(dist, "types");

/** `@tellfix/<name>` → where that package's built declarations are. */
const internal = {
  core: join(web, "../core/dist"),
  react: join(web, "../react/dist"),
  vue: join(web, "../vue/dist"),
  svelte: join(web, "../svelte/dist"),
  angular: join(web, "../angular/dist"),
  shared: join(web, "../shared/dist"),
  widget: join(web, "../../widget/dist"),
};

const declarations = (dir) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".d.ts"))
    .map((entry) => join(entry.parentPath, entry.name));

rmSync(types, { recursive: true, force: true });
for (const [name, from] of Object.entries(internal)) {
  for (const file of declarations(from)) cpSync(file, join(types, name, relative(from, file)));
}

const specifier = /(from\s+|import\s*\(\s*)(["'])@tellfix\/([a-z]+)(?:\/([a-z]+))?\2/g;
const unknown = [];
for (const file of declarations(dist)) {
  const text = readFileSync(file, "utf8");
  const next = text.replace(specifier, (match, lead, quote, name, entry = "index") => {
    if (!(name in internal)) {
      unknown.push(`${relative(web, file)}: ${match}`);
      return match;
    }
    let path = relative(dirname(file), join(types, name, `${entry}.js`))
      .split(sep)
      .join("/");
    if (!path.startsWith(".")) path = `./${path}`;
    return `${lead}${quote}${path}${quote}`;
  });
  if (next !== text) writeFileSync(file, next);
}

// Vite bundled the code; a JS file that still imports @tellfix/* would break
// for every host.
for (const entry of readdirSync(dist, { withFileTypes: true })) {
  if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
  const text = readFileSync(join(dist, entry.name), "utf8");
  for (const [match] of text.matchAll(/(?:from\s*|import\s*\(\s*)["']@tellfix\/[^"']*["']/g)) {
    unknown.push(`dist/${entry.name}: ${match}`);
  }
}

if (unknown.length > 0) {
  console.error(`bundle-types: dist still imports another Tellfix package\n  ${unknown.join("\n  ")}`);
  process.exit(1);
}
