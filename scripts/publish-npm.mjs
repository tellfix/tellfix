// Publishes @tellfix/web and @tellfix/cli to npm, each only when its version
// is not on npm yet, so shipping one is bumping its version in a pull request.
//
// CI runs it on a push to main (the publish-npm job in .github/workflows/ci.yml),
// where npm trades the job's GitHub OIDC token for a one-time publish token:
// npm's trusted publishing, so no npm token exists anywhere, and the package
// gets a provenance attestation. By hand, logged in with `npm login` (npm asks
// for a 2FA code), when Actions is down: TELLFIX_RELEASE=publish pnpm release,
// which refuses anything but a clean checkout of origin/main.
// `--dry-run` builds, packs and checks each package, and publishes nothing.
// `--pending` only lists the packages whose version npm doesn't have (and, in
// GitHub Actions, sets the step output pending=true|false).
//
// Each package is packed by pnpm, which applies its publishConfig (the web
// package's exports point at ./src in the workspace and at ./dist on npm) and
// replaces workspace: versions, then the tarball goes to `npm publish`, which
// speaks OIDC. Publishing the folder with npm would ship the ./src exports.
import { execFileSync, spawnSync } from "node:child_process";
import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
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

/** The packages (by folder) whose version npm doesn't have yet.
 *  @param {Npm} [run]
 *  @returns {string[]} */
export function pending(run = npm) {
  return PACKAGES.filter((dir) => {
    const { name, version } = JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8"));
    return !isPublished(name, version, run);
  });
}

/** The dist-tag a version goes out under: a pre-release (0.6.0-beta.1) as
 *  `next`, never as what `npm install` picks.
 *  @param {string} version
 *  @returns {"next" | "latest"} */
export function distTag(version) {
  return version.includes("-") ? "next" : "latest";
}

/** Why a publish by hand must not run from this checkout, or null when it
 *  may: only a clean tree at origin/main, as `pnpm publish` used to insist.
 *  @param {{ status: string, branch: string, head: string, main: string }} git
 *    `git status --porcelain`, the current branch, and the HEAD and origin/main commits
 *  @returns {string | null} */
export function checkoutRefusal({ status, branch, head, main }) {
  if (status.trim() !== "")
    return `The working tree has changes; publish from a clean checkout of origin/main:\n${status}`;
  if (branch !== "main")
    return `On ${branch || "a detached HEAD"}, not main; publish from a clean checkout of origin/main.`;
  if (head !== main) return "main is not at origin/main; run `git fetch origin && git reset --hard origin/main` first.";
  return null;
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

/** Check the actual archive, including any notices required by the bundled widget.
 *  @param {string} dir
 *  @param {Record<string, unknown>} manifest
 *  @param {(file: string) => string | undefined} readPacked */
export function checkLicences(dir, manifest, readPacked) {
  if (manifest.license !== "MIT") throw new Error("The packed manifest must declare MIT");
  const licence = readPacked("LICENSE");
  if (!licence?.startsWith("MIT License\n") || licence !== readFileSync(join(dir, "LICENSE"), "utf8")) {
    throw new Error("The packed LICENSE must match the package's MIT licence");
  }
  if (manifest.name === "@tellfix/web") {
    const notices = readPacked("THIRD_PARTY_NOTICES");
    if (!notices?.trim() || notices !== readFileSync(join(dir, "THIRD_PARTY_NOTICES"), "utf8")) {
      throw new Error("The packed web SDK must include its THIRD_PARTY_NOTICES");
    }
  }
}

/** Packs a package with pnpm into a new folder, and reads the tarball back.
 *  The folder is the caller's to remove (`out`).
 *  @param {string} dir the package's folder
 *  @returns {{ out: string, tarball: string, manifest: Record<string, unknown>, files: string[] }} */
export function pack(dir) {
  const out = mkdtempSync(join(tmpdir(), "tellfix-pack-"));
  try {
    return packInto(dir, out);
  } catch (error) {
    rmSync(out, { recursive: true, force: true });
    throw error;
  }
}

/** @param {string} dir @param {string} out */
function packInto(dir, out) {
  execFileSync("pnpm", ["pack", "--pack-destination", out], { cwd: dir, stdio: ["ignore", "ignore", "inherit"] });
  const name = readdirSync(out).find((file) => file.endsWith(".tgz"));
  if (!name) throw new Error(`pnpm pack left no tarball in ${out}`);
  const tarball = join(out, name);
  const files = execFileSync("tar", ["-tzf", tarball], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line !== "" && !line.endsWith("/"))
    .map((line) => line.replace(/^package\//, ""));
  const manifest = JSON.parse(execFileSync("tar", ["-xzOf", tarball, "package/package.json"], { encoding: "utf8" }));
  checkLicences(dir, manifest, (file) =>
    files.includes(file) ? execFileSync("tar", ["-xzOf", tarball, `package/${file}`], { encoding: "utf8" }) : undefined,
  );
  return { out, tarball, manifest, files };
}

/** Waits a little while for npm to list a version it just took.
 *  @param {string} name
 *  @param {string} version
 *  @param {{ run?: Npm, attempts?: number, delayMs?: number }} [options]
 *  @returns {boolean} whether npm lists it */
export function waitUntilListed(name, version, { run = npm, attempts = 20, delayMs = 3000 } = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
    try {
      if (isPublished(name, version, run)) return true;
    } catch {
      // a registry hiccup after a publish that went through: ask again
    }
  }
  return false;
}

/** Publishes one package if its version is new. Returns what it did.
 *  @param {string} dir relative to the repository
 *  @param {{ dryRun: boolean }} options
 *  @returns {string} */
function publish(dir, { dryRun }) {
  const { name, version } = JSON.parse(readFileSync(join(ROOT, dir, "package.json"), "utf8"));
  if (isPublished(name, version))
    return `${name}@${version} is on npm already. Bump ${dir}'s version to publish a new one.`;
  // the package and the workspace packages its build bundles
  execFileSync("pnpm", ["--filter", `${name}...`, "--if-present", "build"], { cwd: ROOT, stdio: "inherit" });
  const packed = pack(join(ROOT, dir));
  try {
    const problems = packProblems(packed.manifest, packed.files);
    if (problems.length > 0) throw new Error(`${name}@${version} is not fit to publish:\n- ${problems.join("\n- ")}`);
    const args = ["publish", packed.tarball, "--access", "public", "--tag", distTag(version)];
    // Trusted publishing attests provenance on its own; asked for outright so
    // a change on npm's side can't drop it. Only CI can: npm refuses it by hand.
    if (process.env.GITHUB_ACTIONS === "true") args.push("--provenance");
    if (dryRun) args.push("--dry-run");
    execFileSync("npm", args, { stdio: "inherit" });
  } finally {
    rmSync(packed.out, { recursive: true, force: true });
  }
  if (dryRun) return `${name}@${version} packed and checked; not published (--dry-run).`;
  // npm took it: a slow listing is no reason to fail the job (a rerun would only skip it).
  if (!waitUntilListed(name, version)) {
    return `Published ${name}@${version}, but npm doesn't list it yet; check https://www.npmjs.com/package/${name}/v/${version}`;
  }
  return `Published ${name}@${version}: https://www.npmjs.com/package/${name}/v/${version}`;
}

/** @param {string[]} args @returns {string} */
const git = (args) => execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const dryRun = process.argv.includes("--dry-run");
  if (process.argv.includes("--pending")) {
    const dirs = pending();
    console.log(dirs.length > 0 ? `Not on npm yet: ${dirs.join(", ")}` : "Every package's version is on npm.");
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `pending=${dirs.length > 0}\n`);
    process.exit(0);
  }
  if (process.env.CI !== "true" && !dryRun) {
    const refusal = checkoutRefusal({
      status: git(["status", "--porcelain"]),
      branch: git(["branch", "--show-current"]),
      head: git(["rev-parse", "HEAD"]),
      main: git(["rev-parse", "origin/main"]),
    });
    if (refusal) {
      console.error(refusal);
      process.exit(1);
    }
  }
  // Each package on its own: one that fails doesn't keep the other from going out.
  let failed = false;
  for (const dir of PACKAGES) {
    try {
      console.log(publish(dir, { dryRun }));
    } catch (error) {
      failed = true;
      console.error(`${dir}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  if (failed) process.exit(1);
}
