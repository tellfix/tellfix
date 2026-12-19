// Builds the standalone `tellfix`: one file per platform with Bun's runtime
// inside, so it runs where there is no Node. Each is gzipped, and
// SHA256SUMS lists their checksums. These are the files
// tellfix.app/install.sh and install.ps1 download and check
// (install/, beside this folder; scripts/release.mjs uploads the builds).
//
//   bun scripts/binaries.ts          every platform, into dist-bin/
//   bun scripts/binaries.ts --host   only this machine's, as install.sh names it
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";

/** The Bun inside every binary. A release, not the canary the repo's tests
 *  run on: users get a stable runtime, and a release can build for every
 *  platform from any one. */
const BUN = "1.4.5";

/** Every build. `file` is the name install.sh and install.ps1 ask for, plus
 *  ".gz". The x64 builds are Bun's baseline ones: its default x64 build
 *  needs AVX2, which older CPUs and some VMs lack, and a CLI gains nothing
 *  from it. */
const TARGETS = [
  { target: "bun-darwin-arm64", file: "tellfix-darwin-arm64" },
  { target: "bun-darwin-x64-baseline", file: "tellfix-darwin-x64" },
  { target: "bun-linux-x64-baseline", file: "tellfix-linux-x64" },
  { target: "bun-linux-arm64", file: "tellfix-linux-arm64" },
  { target: "bun-linux-x64-musl-baseline", file: "tellfix-linux-x64-musl" },
  { target: "bun-linux-arm64-musl", file: "tellfix-linux-arm64-musl" },
  { target: "bun-windows-x64-baseline", file: "tellfix-windows-x64.exe" },
];

/** Whether this Linux runs on musl, asked the way install.sh asks: from the
 *  C library itself, since a glibc system can have musl's loader installed
 *  beside its own. */
function musl(): boolean {
  if (existsSync("/etc/alpine-release")) return true;
  const ldd = spawnSync("ldd", ["--version"], { encoding: "utf8" });
  return `${ldd.stdout ?? ""}${ldd.stderr ?? ""}`.toLowerCase().includes("musl");
}

/** This machine's build, chosen the way install.sh chooses it. */
function host(): (typeof TARGETS)[number] {
  const os = process.platform === "win32" ? "windows" : process.platform;
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const file = `tellfix-${os}-${arch}${os === "linux" && musl() ? "-musl" : ""}${os === "windows" ? ".exe" : ""}`;
  const found = TARGETS.find((candidate) => candidate.file === file);
  if (!found) throw new Error(`No tellfix build for ${file}`);
  return found;
}

const { values } = parseArgs({
  options: { host: { type: "boolean" }, out: { type: "string" } },
});
const root = join(import.meta.dirname, "..");
const out = values.out ?? join(root, "dist-bin");
// Only what this script writes goes: --out may name a folder with more in it.
mkdirSync(out, { recursive: true });
for (const name of [...TARGETS.map(({ file }) => `${file}.gz`), "SHA256SUMS"]) rmSync(join(out, name), { force: true });

// Run from a pnpm script, npx would warn about every pnpm setting it inherits.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^npm_config_/i.test(name)));

const sums: string[] = [];
for (const { target, file } of values.host ? [host()] : TARGETS) {
  const binary = join(out, file);
  execFileSync(
    "npx",
    [
      "--yes",
      `bun@${BUN}`,
      "build",
      "--compile",
      "--minify",
      `--target=${target}`,
      "src/standalone.ts",
      "--outfile",
      binary,
    ],
    { cwd: root, env, stdio: ["ignore", "ignore", "inherit"] },
  );
  const gzipped = gzipSync(readFileSync(binary), { level: 9 });
  rmSync(binary);
  writeFileSync(`${binary}.gz`, gzipped);
  sums.push(`${createHash("sha256").update(gzipped).digest("hex")}  ${file}.gz`);
  console.error(`built ${file}.gz (${(gzipped.length / 1024 / 1024).toFixed(1)} MiB)`);
}
writeFileSync(join(out, "SHA256SUMS"), `${sums.join("\n")}\n`);
