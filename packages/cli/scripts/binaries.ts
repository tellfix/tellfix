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
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync, inflateRawSync } from "node:zlib";

/** The Bun inside every binary. A release, not the canary the repo's tests
 *  run on: users get a stable runtime, and a release can build for every
 *  platform from any one. */
export const BUN_VERSION = "1.4.5";

/** Official SHA-256 checksums from Bun's bun-v1.4.5 SHASUMS256.txt release asset. */
export const BUN_SHASUMS: Readonly<Record<string, string>> = {
  "bun-darwin-aarch64.zip": "b5d6bc2e13caf14e57c89661e89efd073ff16165b41bfe43882616410609cd10",
  "bun-darwin-x64-baseline.zip": "fb0121739a7e80e7511b6bfe4d2116422b48ba18a013acadef0c425348e95891",
  "bun-linux-aarch64.zip": "18656a3bf0ea5641f5796ae4213b75255579a70a0fded2f337933785568cdf84",
  "bun-linux-aarch64-musl.zip": "d655765d3a0c0fdf707e27c7aa1a4f2c84f1bbc1f759db7e6e3d3c5be414396c",
  "bun-linux-x64-baseline.zip": "dcb23a18a1c2fff12d57bcef696dbbb42eb67fde29f43816ecb595459a24c463",
  "bun-linux-x64-musl-baseline.zip": "96fb94108eed872ff623ed39007d6b5699a83a5d0086fcfba84921c18145e3e6",
  "bun-windows-aarch64.zip": "41f57d49c3c6811888d9633c569e40b4eb1f7e92b5e5336e3abd3af03187d77a",
  "bun-windows-x64-baseline.zip": "3c081c73865e7a3453a9d514cc2ba3d699880621bcf67bb17241ff5194cb1d4b",
};

/** Every build. `file` is the name install.sh and install.ps1 ask for, plus
 *  ".gz". The x64 builds are Bun's baseline ones: its default x64 build
 *  needs AVX2, which older CPUs and some VMs lack, and a CLI gains nothing
 *  from it. */
export const TARGETS = [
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

/** The pinned Bun release archive name and executable basename for a host OS/arch. */
export function bunArchiveForHost(
  platform: NodeJS.Platform,
  arch: string,
  isMusl: boolean,
): { archive: string; binary: string } {
  const os = platform === "win32" ? "windows" : platform;
  if (os !== "darwin" && os !== "linux" && os !== "windows") {
    throw new Error(`Unsupported build host platform: ${platform}`);
  }
  const cpu = arch === "arm64" ? "aarch64" : arch === "x64" ? "x64" : null;
  if (!cpu) throw new Error(`Unsupported build host architecture: ${arch}`);
  const libc = os === "linux" && isMusl ? "-musl" : "";
  const baseline = cpu === "x64" ? "-baseline" : "";
  const archive = `bun-${os}-${cpu}${libc}${baseline}.zip`;
  if (!(archive in BUN_SHASUMS)) throw new Error(`No pinned SHA-256 digest for ${archive}`);
  return { archive, binary: os === "windows" ? "bun.exe" : "bun" };
}

/** Verifies `bytes` match `expectedSha256` (hex), throwing on mismatch. */
export function verifySha256(bytes: Uint8Array, expectedSha256: string, label: string): void {
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== expectedSha256.toLowerCase()) {
    throw new Error(`SHA-256 mismatch for ${label}: expected ${expectedSha256}, got ${actual}`);
  }
}

/** Extracts a single file matching `basename` (e.g. `bun` or `bun.exe`) from a ZIP buffer. */
export function extractFileFromZip(zip: Buffer, basename: string): Buffer {
  // Locate the End of Central Directory (EOCD) record (signature 0x06054b50).
  const minEocd = Math.max(0, zip.length - 65_557);
  let eocdOffset = -1;
  for (let i = zip.length - 22; i >= minEocd; i -= 1) {
    if (zip.readUInt32LE(i) === 0x0605_4b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) throw new Error("Invalid ZIP archive: missing end-of-central-directory record");

  const entryCount = zip.readUInt16LE(eocdOffset + 10);
  let offset = zip.readUInt32LE(eocdOffset + 16);

  for (let i = 0; i < entryCount; i += 1) {
    if (zip.readUInt32LE(offset) !== 0x0201_4b50) {
      throw new Error("Invalid ZIP archive: malformed central directory entry");
    }
    const method = zip.readUInt16LE(offset + 10);
    const compressedSize = zip.readUInt32LE(offset + 20);
    const nameLen = zip.readUInt16LE(offset + 28);
    const extraLen = zip.readUInt16LE(offset + 30);
    const commentLen = zip.readUInt16LE(offset + 32);
    const localHeaderOffset = zip.readUInt32LE(offset + 42);
    const name = zip.subarray(offset + 46, offset + 46 + nameLen).toString("utf8");
    offset += 46 + nameLen + extraLen + commentLen;

    if (name === basename || name.endsWith(`/${basename}`)) {
      if (zip.readUInt32LE(localHeaderOffset) !== 0x0403_4b50) {
        throw new Error("Invalid ZIP archive: malformed local file header");
      }
      const localNameLen = zip.readUInt16LE(localHeaderOffset + 26);
      const localExtraLen = zip.readUInt16LE(localHeaderOffset + 28);
      const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
      const compressed = zip.subarray(dataStart, dataStart + compressedSize);
      if (method === 0) return Buffer.from(compressed);
      if (method === 8) return inflateRawSync(compressed);
      throw new Error(`Unsupported ZIP compression method ${method} for ${name}`);
    }
  }
  throw new Error(`ZIP archive does not contain ${basename}`);
}

/** The pinned Bun release archive that holds the runtime for a `bun build
 *  --compile --target`. Each target's runtime is passed to Bun with
 *  --compile-executable-path, so Bun never fetches an unchecked one itself. */
export function bunArchiveForTarget(target: string): string {
  const match = /^bun-(darwin|linux|windows)-(x64|arm64)(-musl)?(-baseline)?$/.exec(target);
  if (!match) throw new Error(`Unsupported build target: ${target}`);
  const [, os, arch, libc = "", baseline = ""] = match;
  const archive = `bun-${os}-${arch === "arm64" ? "aarch64" : "x64"}${libc}${baseline}.zip`;
  if (!(archive in BUN_SHASUMS)) throw new Error(`No pinned SHA-256 digest for ${archive}`);
  return archive;
}

/** Where downloaded Bun archives are kept between builds: per user, since a
 *  folder another user made in a shared tmp can't be written to. Each archive
 *  is checked against BUN_SHASUMS before use, wherever it came from. */
function bunCacheDir(): string {
  const base =
    process.env.XDG_CACHE_HOME ||
    (process.platform === "darwin" ? join(homedir(), "Library", "Caches") : join(homedir(), ".cache"));
  return join(base, "tellfix-bun", BUN_VERSION);
}

/** The pinned Bun release archive, downloaded or from the cache, checked
 *  against its exact SHA-256 digest, and its `binary` extracted to `path`. */
async function pinnedBun(archive: string, binary: string, path: string): Promise<string> {
  const expectedSha256 = BUN_SHASUMS[archive];
  if (!expectedSha256) throw new Error(`No pinned SHA-256 digest for ${archive}`);

  const cacheDir = bunCacheDir();
  const archivePath = join(cacheDir, archive);
  let zipBytes: Buffer | null = null;
  if (existsSync(archivePath)) {
    const cached = readFileSync(archivePath);
    if (createHash("sha256").update(cached).digest("hex") === expectedSha256) zipBytes = cached;
  }

  if (!zipBytes) {
    const url = `https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/${archive}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Could not download ${url}: HTTP ${response.status}`);
    zipBytes = Buffer.from(await response.arrayBuffer());
    verifySha256(zipBytes, expectedSha256, archive);
    try {
      mkdirSync(cacheDir, { recursive: true });
      writeFileSync(archivePath, zipBytes);
    } catch {
      // Only a cache: the build goes on without it.
    }
  }

  verifySha256(zipBytes, expectedSha256, archive);
  writeFileSync(path, extractFileFromZip(zipBytes, binary));
  if (process.platform !== "win32") chmodSync(path, 0o755);
  return path;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: { host: { type: "boolean" }, out: { type: "string" } },
  });
  const root = join(import.meta.dirname, "..");
  const out = values.out ?? join(root, "dist-bin");
  // Only what this script writes goes: --out may name a folder with more in it.
  mkdirSync(out, { recursive: true });
  // A signature of an older SHA256SUMS goes too: it would not match the new one.
  for (const name of [...TARGETS.map(({ file }) => `${file}.gz`), "SHA256SUMS", "SHA256SUMS.sigstore.json"])
    rmSync(join(out, name), { force: true });

  const bunDir = mkdtempSync(join(tmpdir(), "tellfix-bun-bin-"));
  try {
    const compiler = bunArchiveForHost(process.platform, process.arch, process.platform === "linux" && musl());
    const bunBin = await pinnedBun(compiler.archive, compiler.binary, join(bunDir, compiler.binary));
    const sums: string[] = [];
    for (const { target, file } of values.host ? [host()] : TARGETS) {
      const binary = join(out, file);
      // The runtime inside the binary, from its own checked archive.
      const archive = bunArchiveForTarget(target);
      const runtime = await pinnedBun(
        archive,
        target.startsWith("bun-windows-") ? "bun.exe" : "bun",
        join(bunDir, `${target}.runtime`),
      );
      execFileSync(
        bunBin,
        [
          "build",
          "--compile",
          "--minify",
          `--target=${target}`,
          `--compile-executable-path=${runtime}`,
          "src/standalone.ts",
          "--outfile",
          binary,
        ],
        { cwd: root, stdio: ["ignore", "ignore", "inherit"] },
      );
      const gzipped = gzipSync(readFileSync(binary), { level: 9 });
      rmSync(binary);
      writeFileSync(`${binary}.gz`, gzipped);
      sums.push(`${createHash("sha256").update(gzipped).digest("hex")}  ${file}.gz`);
      console.error(`built ${file}.gz (${(gzipped.length / 1024 / 1024).toFixed(1)} MiB)`);
    }
    writeFileSync(join(out, "SHA256SUMS"), `${sums.join("\n")}\n`);
  } finally {
    rmSync(bunDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  await main();
}
