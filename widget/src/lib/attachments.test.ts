import { describe, expect, it } from "vitest";
import {
  formatFileSize,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_BYTES,
  validateAddedAttachments,
} from "./attachments.ts";

function sizedFile(name: string, size: number, type = "text/plain"): File {
  const file = new File(["x"], name, { type });
  Object.defineProperty(file, "size", { value: size });
  return file;
}

describe("formatFileSize", () => {
  it("formats bytes, kilobytes, and megabytes cleanly", () => {
    expect(formatFileSize(0)).toBe("0 B");
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(142 * 1024)).toBe("142 KB");
    expect(formatFileSize(1.5 * 1024 * 1024)).toBe("1.5 MB");
    expect(formatFileSize(12 * 1024 * 1024)).toBe("12 MB");
  });
});

describe("validateAddedAttachments", () => {
  it("accepts up to 5 allowed files within per-file and total limits", () => {
    const files = [
      sizedFile("screen.png", 200_000, "image/png"),
      sizedFile("network.har", 142_000, "application/json"),
      sizedFile("invoice.pdf", 850_000, "application/pdf"),
      sizedFile("export.csv", 12_000, "text/csv"),
      sizedFile("trace.zip", 500_000, "application/zip"),
    ];
    const result = validateAddedAttachments([], files);
    expect(result.error).toBeNull();
    expect(result.files).toEqual(files);
  });

  it("rejects disallowed extensions while preserving existing and valid files", () => {
    const existing = [sizedFile("existing.log", 1024)];
    const valid = sizedFile("shot.webp", 2048, "image/webp");
    const html = sizedFile("page.html", 500, "text/html");
    const svg = sizedFile("icon.svg", 500, "image/svg+xml");
    const exe = sizedFile("installer.exe", 500, "application/octet-stream");

    const result = validateAddedAttachments(existing, [valid, html, svg, exe]);
    expect(result.files).toEqual([existing[0], valid]);
    expect(result.error).toContain("page.html");
  });

  it("rejects files exceeding 10 MB per file while keeping existing files", () => {
    const existing = [sizedFile("keep.txt", 1024)];
    const tooBig = sizedFile("huge.mp4", MAX_ATTACHMENT_BYTES + 1, "video/mp4");

    const result = validateAddedAttachments(existing, [tooBig]);
    expect(result.files).toEqual(existing);
    expect(result.error).toContain("huge.mp4");
    expect(result.error).toContain("10 MB");
  });

  it("rejects additions that exceed the 25 MB total cap while keeping earlier valid files", () => {
    const a = sizedFile("a.zip", 9 * 1024 * 1024, "application/zip");
    const b = sizedFile("b.zip", 9 * 1024 * 1024, "application/zip");
    const c = sizedFile("c.zip", 8 * 1024 * 1024, "application/zip");
    expect(a.size + b.size + c.size).toBeGreaterThan(MAX_TOTAL_ATTACHMENT_BYTES);

    const result = validateAddedAttachments([a, b], [c]);
    expect(result.files).toEqual([a, b]);
    expect(result.error).toContain("25 MB");
  });

  it("rejects additions beyond 5 files while keeping the first 5", () => {
    const existing = Array.from({ length: MAX_ATTACHMENTS - 1 }, (_, i) => sizedFile(`f${i}.txt`, 100));
    const fifth = sizedFile("f4.txt", 100);
    const sixth = sizedFile("f5.txt", 100);

    const result = validateAddedAttachments(existing, [fifth, sixth]);
    expect(result.files).toHaveLength(MAX_ATTACHMENTS);
    expect(result.files[4]).toBe(fifth);
    expect(result.error).toContain("5 files");
  });
});
