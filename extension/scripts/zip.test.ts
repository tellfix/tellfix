import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { zip } from "./zip.ts";

/** The entries of a zip, read back from its central directory. */
function unzip(buf: Buffer): Record<string, string> {
  const end = buf.length - 22;
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    const packed = buf.readUInt32LE(at + 20);
    const nameLength = buf.readUInt16LE(at + 28);
    const name = buf.toString("utf8", at + 46, at + 46 + nameLength);
    const local = buf.readUInt32LE(at + 42);
    const start = local + 30 + buf.readUInt16LE(local + 26);
    out[name] = inflateRawSync(buf.subarray(start, start + packed)).toString("utf8");
    at += 46 + nameLength;
  }
  return out;
}

describe("zip", () => {
  const files = [
    { name: "popup.js", data: Buffer.from("console.log(1)") },
    { name: "icons/icon-16.png", data: Buffer.from("png") },
    { name: "manifest.json", data: Buffer.from("{}") },
  ];

  it("holds every file, in name order", () => {
    const entries = unzip(zip(files));
    expect(Object.keys(entries)).toEqual(["icons/icon-16.png", "manifest.json", "popup.js"]);
    expect(entries["popup.js"]).toBe("console.log(1)");
  });

  it("makes the same bytes from the same files, whatever their order", () => {
    expect(zip(files).equals(zip(files.toReversed()))).toBe(true);
  });
});
