import { describe, expect, it } from "vitest";
import { LOGO_MAX_BYTES, validateAndSanitizeLogo } from "./logo.ts";

// Minimal valid 1x1 PNG header + bytes
const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
// Minimal valid RIFF....WEBP header
const VALID_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

describe("validateAndSanitizeLogo", () => {
  it("accepts valid PNG and WebP raster images", () => {
    const png = validateAndSanitizeLogo(VALID_PNG, "image/png");
    expect(png.ok).toBe(true);
    if (png.ok) {
      expect(png.logo.ext).toBe("png");
      expect(png.logo.mime).toBe("image/png");
    }

    const webp = validateAndSanitizeLogo(VALID_WEBP, "image/webp");
    expect(webp.ok).toBe(true);
    if (webp.ok) {
      expect(webp.logo.ext).toBe("webp");
      expect(webp.logo.mime).toBe("image/webp");
    }
  });

  it("rejects empty files, oversized files, and unsupported formats", () => {
    expect(validateAndSanitizeLogo(new Uint8Array(0), "image/png").ok).toBe(false);
    expect(validateAndSanitizeLogo(new Uint8Array(LOGO_MAX_BYTES + 1), "image/png").ok).toBe(false);
    // JPEG magic bytes are not allowed
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    expect(validateAndSanitizeLogo(jpeg, "image/jpeg").ok).toBe(false);
    // Spoofed content-type with non-image bytes
    expect(validateAndSanitizeLogo(new TextEncoder().encode("not an image"), "image/png").ok).toBe(false);
  });

  it("sanitizes SVG logos by stripping scripts, event handlers, foreignObject, and external references", () => {
    const malicious = new TextEncoder().encode(
      `<?xml version="1.0"?>
      <!DOCTYPE svg SYSTEM "http://evil.example/xxe.dtd">
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload="alert(1)">
        <script>alert('xss')</script>
        <foreignObject><body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(2)"/></body></foreignObject>
        <a href="javascript:alert(3)"><rect width="24" height="24" fill="#4F46E5" onclick="alert(4)"/></a>
        <image href="https://evil.example/tracker.png" width="10" height="10"/>
        <use xlink:href="https://evil.example/sprite.svg#icon"/>
        <path d="M4 12 L20 12" stroke="#ffffff" stroke-width="2" style="background:url(https://evil.example/a)"/>
      </svg>`,
    );

    const result = validateAndSanitizeLogo(malicious, "image/svg+xml");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.logo.ext).toBe("svg");
    expect(result.logo.mime).toBe("image/svg+xml");

    const sanitized = new TextDecoder().decode(result.logo.bytes);
    expect(sanitized).toContain("<svg");
    expect(sanitized).toContain("<path");
    expect(sanitized).not.toMatch(/<script/i);
    expect(sanitized).not.toMatch(/<foreignObject/i);
    expect(sanitized).not.toMatch(/<!DOCTYPE/i);
    expect(sanitized).not.toMatch(/\bonload\s*=/i);
    expect(sanitized).not.toMatch(/\bonclick\s*=/i);
    expect(sanitized).not.toMatch(/javascript:/i);
    expect(sanitized).not.toMatch(/evil\.example/i);
  });

  it("rejects SVG payloads without a valid <svg> root", () => {
    const html = new TextEncoder().encode("<html><body><script>alert(1)</script></body></html>");
    expect(validateAndSanitizeLogo(html, "image/svg+xml").ok).toBe(false);
  });
});
