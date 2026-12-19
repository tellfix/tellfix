// Publishes @tellfix/web and @tellfix/cli to npm, each only when its version
// is not on npm yet, so shipping one is bumping its version in a pull request.
//
// CI runs it on a push to main (the publish-npm job in .github/workflows/ci.yml),
// where npm trades the job's GitHub OIDC token for a one-time publish token:
// npm's trusted publishing, so no npm token exists anywhere. By hand, logged in
// with `npm login`, when Actions is down: TELLFIX_RELEASE=publish pnpm release.
// `--dry-run` builds, packs and checks each package, and publishes nothing.
//
// Each package is packed by pnpm, which applies its publishConfig (the web
// package's exports point at ./src in the workspace and at ./dist on npm) and
// replaces workspace: versions, then the tarball goes to `npm publish`, which
// speaks OIDC. Publishing the folder with npm would ship the ./src exports.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

/** The packages on npm, by folder (scripts/workspace.test.ts holds the list too). */
export const PACKAGES = ["packages/web", "packages/cli"];

const ROOT = join(import.meta.dirname, "..");

/** @typedef {{ status: number | null, stdout: string, stderr: string }} Ran */
/** @typedef {(args: string[]) => Ran} Npm */

/** @type {Npm} */
const npm = (args) => spawnSync("npm", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Whether this exact version is on npm. Not on npm is a 404 (for a new
 *  version of a package npm has, and for a package it has never seen);
 *  anything else (no network, a registry error) throws, rather than build and
 *  publish a version that may be out already.
 *  @param {string} name
 *  @param {string} version
 *  @param {Npm} [run]
 *  @returns {boolean} */
export function isPublished(name, version, run = npm) {
  const ran = run(["view", `${name}@${version}`, "version"]);
  if (ran.status === 0) return ran.stdout.trim() !== "";
  if (/\bE404\b/.test(ran.stderr)) return false;
  throw new Error(`Could not tell whether ${name}@${version} is on npm:\n${ran.stderr}`);
}

/** Every path a packed manifest points a user at: main, types, bin and each
 *  export, with the conditions flattened.
 *  @param {Record<string, unknown>} manifest
 *  @returns {string[]} */
export function entryPoints(manifest) {
  /** @param {unknown} value @returns {string[]} */
  const paths = (value) =>
    typeof value === "string" ? [value] : value && typeof value === "object" ? Object.values(value).flatMap(paths) : [];
  return [manifest.main, manifest.types, manifest.bin, manifest.exports].flatMap(paths);
}

/** What is wrong with a packed package, as it would land on npm: its manifest
 *  (package/package.json in the tarball) and the files in it. Empty when
 *  nothing is. `built` false skips the check that each entry point is in the
 *  tarball, for a pack made before a build.
 *  @param {Record<string, unknown>} manifest
 *  @param {string[]} files paths in the tarball, without the package/ prefix
 *  @param {{ built?: boolean }} [options]
 *  @returns {string[]} */
export function packProblems(manifest, files, { built = true } = {}) {
  const problems = [];
  const entries = entryPoints(manifest);
  if (entries.length === 0) problems.push("names no entry point (main, types, bin or exports)");
  for (const entry of entries) {
    const file = entry.replace(/^\.\//, "");
    if (!file.startsWith("dist/")) problems.push(`points at ${entry}, outside dist/`);
    else if (built && !files.includes(file)) problems.push(`points at ${entry}, which is not in the tarball`);
  }
  for (const file of files) if (file.startsWith("src/")) problems.push(`ships its source: ${file}`);
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    const deps = /** @type {Record<string, string>} */ (manifest[field] ?? {});
    for (const [name, range] of Object.entries(deps)) {
      if (range.startsWith("workspace:")) problems.push(`${field} keeps ${name}@${range}`);
    }
  }
  return problems;
}

/** Packs a package with pnpm into a new folder, and reads the tarball back.
 *  @param {string} dir the package's folder
 *  @returns {{ tarball: string, manifest: Record<string, unknown>, files: string[] }} */
export function pack(dir) {
  const out = mkdtempSync(join(tmpdir(), "tellfix-pack-"));
  execFileSync("pnpm", ["pack", "--pack-destination", out], { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
  const name = readdirSync(out).find((file) => file.endsWith(".tgz"));
  if (!name) throw new Error(`pnpm pack left no tarball in ${out}`);
  const tarball = join(out, name);
  const files = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line !== "" && !line.endsWith("/"))
    .map((line) => line.replace(/^package\//, ""));
  const manifest = JSON.parse(execFileSync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" }));
  return { tarball, manifest, files };
}

/** Publishes one package if its version is new. Returns what it did.
 *  @param {string} dir relative to the repository
 *  @param {{ dryRun: boolean }} options
 *  @returns {string} */
function publish(dir, { dryRun }) {
  const { name, version } = JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8"));
  if (isPublished(name, version)) return `${name}@${version} is on npm already. Bump ${dir}'s version to publish a new one.`;
  // the package and the workspace packages its build bundles
  execFileSync("pnpm", ["--filter", `${name}...`, "--if-present", "build"], { cwd: ROOT, stdio: "inherit" });
  const packed = pack(join(ROOT, dir));
  const problems = packProblems(packed.manifest, packed.files);
  if (problems.length > 0) throw new Error(`${name}@${version} is not fit to publish:\n- ${problems.join("\n- ")}`);
  // A pre-release (0.6.0-beta.1) goes out as `next`, never as what `npm install` picks.
  const tag = version.includes("-") ? "next" : "latest";
  const args = ["publish", packed.tarball, "--access", "public", "--tag", tag, ...(dryRun ? ["--dry-run"] : [])];
  execFileSync("npm", args, { stdio: "inherit" });
  if (dryRun) return `${name}@${version} packed and checked; not published (--dry-run).`;
  // The registry can take a moment to list a new version.
  for (let attempt = 0; attempt < 10 && !isPublished(name, version); attempt++) {
    execFileSync("sleep", ["3"]);
  }
  if (!isPublished(name, version)) throw new Error(`npm took ${name}@${version} but does not list it`);
  return `Published ${name}@${version}: https://www.npmjs.com/package/${name}/v/${version}`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const dryRun = process.argv.includes("--dry-run");
  for (const dir of PACKAGES) console.log(publish(dir, { dryRun }));
}
