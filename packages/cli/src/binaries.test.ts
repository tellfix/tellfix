import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import {
  BUN_SHASUMS,
  BUN_VERSION,
  TARGETS,
  bunArchiveForHost,
  bunArchiveForTarget,
  extractFileFromZip,
  verifySha256,
} from "../scripts/binaries.ts";

/** Builds a minimal valid ZIP archive containing a single file (stored or deflated). */
function makeZip(name: string, content: Buffer, method: 0 | 8): Buffer {
  const nameBuf = Buffer.from(name, "utf8");
  const payload = method === 8 ? deflateRawSync(content) : content;

  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x0403_4b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(method, 8);
  localHeader.writeUInt32LE(payload.length, 18);
  localHeader.writeUInt32LE(content.length, 22);
  localHeader.writeUInt16LE(nameBuf.length, 26);

  const centralHeader = Buffer.alloc(46);
  centralHeader.writeUInt32LE(0x0201_4b50, 0);
  centralHeader.writeUInt16LE(20, 4);
  centralHeader.writeUInt16LE(20, 6);
  centralHeader.writeUInt16LE(method, 10);
  centralHeader.writeUInt32LE(payload.length, 20);
  centralHeader.writeUInt32LE(content.length, 24);
  centralHeader.writeUInt16LE(nameBuf.length, 28);
  centralHeader.writeUInt32LE(0, 42);

  const localEntry = Buffer.concat([localHeader, nameBuf, payload]);
  const centralEntry = Buffer.concat([centralHeader, nameBuf]);

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x0605_4b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(centralEntry.length, 12);
  eocd.writeUInt32LE(localEntry.length, 16);

  return Buffer.concat([localEntry, centralEntry, eocd]);
}

describe("binaries.ts pinned Bun compiler", () => {
  it("pins Bun 1.4.5 with 64-char hex SHA-256 digests and never invokes npx", () => {
    expect(BUN_VERSION).toBe("1.4.5");
    for (const [archive, sha] of Object.entries(BUN_SHASUMS)) {
      expect(sha, archive).toMatch(/^[0-9a-f]{64}$/);
    }
    const source = readFileSync(join(import.meta.dirname, "../scripts/binaries.ts"), "utf8");
    expect(source).not.toContain('"npx"');
    expect(source).not.toContain("--yes");
  });

  it("selects the pinned archive for each supported host platform", () => {
    expect(bunArchiveForHost("linux", "x64", false)).toEqual({ archive: "bun-linux-x64-baseline.zip", binary: "bun" });
    expect(bunArchiveForHost("linux", "x64", true)).toEqual({
      archive: "bun-linux-x64-musl-baseline.zip",
      binary: "bun",
    });
    expect(bunArchiveForHost("linux", "arm64", false)).toEqual({ archive: "bun-linux-aarch64.zip", binary: "bun" });
    expect(bunArchiveForHost("linux", "arm64", true)).toEqual({ archive: "bun-linux-aarch64-musl.zip", binary: "bun" });
    expect(bunArchiveForHost("darwin", "arm64", false)).toEqual({ archive: "bun-darwin-aarch64.zip", binary: "bun" });
    expect(bunArchiveForHost("darwin", "x64", false)).toEqual({
      archive: "bun-darwin-x64-baseline.zip",
      binary: "bun",
    });
    expect(bunArchiveForHost("win32", "x64", false)).toEqual({
      archive: "bun-windows-x64-baseline.zip",
      binary: "bun.exe",
    });
  });

  it("takes the runtime inside every build from a pinned, checked archive", () => {
    // Passed to bun build as --compile-executable-path: without one, Bun
    // downloads a cross-compile target's runtime itself, unchecked.
    expect(TARGETS.map(({ target }) => [target, bunArchiveForTarget(target)])).toEqual([
      ["bun-darwin-arm64", "bun-darwin-aarch64.zip"],
      ["bun-darwin-x64-baseline", "bun-darwin-x64-baseline.zip"],
      ["bun-linux-x64-baseline", "bun-linux-x64-baseline.zip"],
      ["bun-linux-arm64", "bun-linux-aarch64.zip"],
      ["bun-linux-x64-musl-baseline", "bun-linux-x64-musl-baseline.zip"],
      ["bun-linux-arm64-musl", "bun-linux-aarch64-musl.zip"],
      ["bun-windows-x64-baseline", "bun-windows-x64-baseline.zip"],
    ]);
    const source = readFileSync(join(import.meta.dirname, "../scripts/binaries.ts"), "utf8");
    expect(source).toContain("--compile-executable-path=");
    expect(() => bunArchiveForTarget("bun-freebsd-x64")).toThrow(/Unsupported build target/);
  });

  it("verifies exact SHA-256 digests and throws on mismatch", () => {
    const data = Buffer.from("pinned bun release bytes");
    const goodHash = createHash("sha256").update(data).digest("hex");
    expect(() => verifySha256(data, goodHash, "bun-test.zip")).not.toThrow();
    expect(() => verifySha256(data, "0".repeat(64), "bun-test.zip")).toThrow(/SHA-256 mismatch/);
  });

  it("extracts stored and deflated binaries from a ZIP archive", () => {
    const content = Buffer.from("#!/bin/sh\necho bun-1.4.5\n");
    expect(extractFileFromZip(makeZip("bun-linux-x64-baseline/bun", content, 0), "bun")).toEqual(content);
    expect(extractFileFromZip(makeZip("bun-linux-x64-baseline/bun", content, 8), "bun")).toEqual(content);
    expect(() => extractFileFromZip(makeZip("other/file.txt", content, 8), "bun")).toThrow(/does not contain bun/);
  });
});
