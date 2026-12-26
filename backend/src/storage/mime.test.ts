import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConvexCaller } from "../convex-caller.ts";
import { ConvexStorage } from "./convex.ts";
import { contentDispositionForKey, isAttachmentKey, mimeForKey, safeStorageContentType } from "./mime.ts";

describe("storage mime helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("allows safe non-active MIME types and coerces active ones to application/octet-stream", () => {
    expect(safeStorageContentType("image/png")).toBe("image/png");
    expect(safeStorageContentType("image/jpeg")).toBe("image/jpeg");
    expect(safeStorageContentType("image/webp")).toBe("image/webp");
    expect(safeStorageContentType("image/gif")).toBe("image/gif");
    expect(safeStorageContentType("IMAGE/PNG; charset=binary")).toBe("image/png");
    expect(safeStorageContentType("video/webm; codecs=vp8,opus")).toBe("video/webm");
    expect(safeStorageContentType("audio/webm;codecs=opus")).toBe("audio/webm");
    expect(safeStorageContentType("application/json")).toBe("application/json");
    expect(safeStorageContentType("application/gzip")).toBe("application/gzip");
    expect(safeStorageContentType("application/pdf")).toBe("application/pdf");
    expect(safeStorageContentType("text/plain")).toBe("text/plain");
    expect(safeStorageContentType("text/csv")).toBe("text/csv");
    expect(safeStorageContentType("application/zip")).toBe("application/zip");
    expect(safeStorageContentType("application/msword")).toBe("application/msword");
    expect(safeStorageContentType("application/vnd.openxmlformats-officedocument.wordprocessingml.document")).toBe(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );
    // Every audio and video type ingest takes keeps its type, for playback.
    expect(safeStorageContentType("audio/3gpp")).toBe("audio/3gpp");
    expect(safeStorageContentType("audio/x-wav")).toBe("audio/x-wav");
    expect(safeStorageContentType("video/quicktime")).toBe("video/quicktime");
    expect(safeStorageContentType("video/x-matroska; codecs=avc1")).toBe("video/x-matroska");

    expect(safeStorageContentType("image/svg+xml")).toBe("application/octet-stream");
    expect(safeStorageContentType("image/svg+xml; charset=utf-8")).toBe("application/octet-stream");
    expect(safeStorageContentType("text/html")).toBe("application/octet-stream");
    expect(safeStorageContentType("application/javascript")).toBe("application/octet-stream");
    expect(safeStorageContentType("text/xml")).toBe("application/octet-stream");
    expect(safeStorageContentType("")).toBe("application/octet-stream");
    expect(safeStorageContentType("audio/")).toBe("application/octet-stream");
    expect(safeStorageContentType("audio/<script>")).toBe("application/octet-stream");
  });

  it("never maps svg or html extensions in mimeForKey and maps safe attachment extensions", () => {
    expect(mimeForKey("p/i/screenshot.png")).toBe("image/png");
    expect(mimeForKey("p/i/screenshot.jpg")).toBe("image/jpeg");
    expect(mimeForKey("p/i/screenshot.webp")).toBe("image/webp");
    expect(mimeForKey("p/i/attachments/a.gif")).toBe("image/gif");
    expect(mimeForKey("p/i/attachments/a.pdf")).toBe("application/pdf");
    expect(mimeForKey("p/i/attachments/a.har")).toBe("application/json");
    expect(mimeForKey("p/i/attachments/a.log")).toBe("text/plain");
    expect(mimeForKey("p/i/attachments/a.csv")).toBe("text/csv");
    expect(mimeForKey("p/i/attachments/a.zip")).toBe("application/zip");
    expect(mimeForKey("p/i/screenshot.svg")).toBe("application/octet-stream");
    expect(mimeForKey("p/i/page.html")).toBe("application/octet-stream");
  });

  it("forces Content-Disposition: attachment on non-image attachments only", () => {
    expect(isAttachmentKey("p/i/attachments/a1.pdf")).toBe(true);
    expect(isAttachmentKey("p/i/screenshot.png")).toBe(false);

    expect(contentDispositionForKey("p/i/attachments/a1.pdf")).toBe("attachment");
    expect(contentDispositionForKey("p/i/attachments/a1.har")).toBe("attachment");
    expect(contentDispositionForKey("p/i/attachments/a1.txt")).toBe("attachment");
    expect(contentDispositionForKey("p/i/attachments/a1.zip")).toBe("attachment");
    expect(contentDispositionForKey("p/i/attachments/a1.mp4")).toBe("attachment");

    // Raster image attachments can render inline (thumbnails/lightbox)
    expect(contentDispositionForKey("p/i/attachments/a1.png")).toBeUndefined();
    expect(contentDispositionForKey("p/i/attachments/a1.jpg")).toBeUndefined();
    expect(contentDispositionForKey("p/i/attachments/a1.webp")).toBeUndefined();
    expect(contentDispositionForKey("p/i/attachments/a1.gif")).toBeUndefined();

    // Built-in capture artifacts stay inline
    expect(contentDispositionForKey("p/i/screenshot.png")).toBeUndefined();
    expect(contentDispositionForKey("p/i/session.json.gz")).toBeUndefined();
  });

  it("coerces active Content-Type headers in ConvexStorage.put", async () => {
    const mutation = vi
      .fn<ConvexCaller["mutation"]>()
      .mockResolvedValueOnce("https://convex.test/upload")
      .mockResolvedValueOnce(undefined);
    const query = vi.fn<ConvexCaller["query"]>();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ storageId: "st_1" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const storage = new ConvexStorage({ mutation, query });
    await storage.put("p/i/bad.svg", new Uint8Array([60, 115, 118, 103]), "image/svg+xml");

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://convex.test/upload",
      expect.objectContaining({
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
      }),
    );
  });
});
