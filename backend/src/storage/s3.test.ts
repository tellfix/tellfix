import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";

import { S3Storage } from "./s3.ts";

const credentials = { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" };

// Presigning is local (no request goes out), so the URL shows which store,
// bucket and addressing style each option produced.
describe("S3Storage", () => {
  it("addresses AWS itself by bucket host name when no endpoint is set", async () => {
    const storage = new S3Storage({ bucket: "feedback", region: "eu-west-1", credentials });
    const url = new URL(await storage.presignGet("p/i/screenshot.png"));
    expect(url.host).toBe("feedback.s3.eu-west-1.amazonaws.com");
    expect(url.pathname).toBe("/p/i/screenshot.png");
    expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
    expect(url.searchParams.get("X-Amz-Credential")).toContain("/eu-west-1/s3/");
    // Typed by its key, inline, so a screenshot link opens as an image.
    expect(url.searchParams.get("response-content-type")).toBe("image/png");
    expect(url.searchParams.get("response-content-disposition")).toBeNull();
  });

  it("puts the bucket in the path on a custom endpoint with forcePathStyle", async () => {
    const storage = new S3Storage({
      bucket: "feedback",
      region: "us-east-1",
      endpoint: "http://minio.internal:9000",
      credentials,
      forcePathStyle: true,
    });
    const url = new URL(await storage.presignGet("p/i/audio.webm"));
    expect(url.origin).toBe("http://minio.internal:9000");
    expect(url.pathname).toBe("/feedback/p/i/audio.webm");
  });

  it("signs for the region it is given, such as R2's \"auto\"", async () => {
    const storage = new S3Storage({
      bucket: "feedback",
      region: "auto",
      endpoint: "https://acct.r2.cloudflarestorage.com",
      credentials,
      forcePathStyle: true,
      checksumsWhenRequired: true,
    });
    const url = new URL(await storage.presignGet("p/i/screenshot.png"));
    expect(url.host).toBe("acct.r2.cloudflarestorage.com");
    expect(url.searchParams.get("X-Amz-Credential")).toContain("/auto/s3/");
  });

  it("deletes each object with its own DELETE, which R2 accepts without a batch checksum", async () => {
    const requests: string[] = [];
    // S3 answers a DELETE with 204, whether or not the key held anything.
    const server = createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      res.writeHead(204).end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const storage = new S3Storage({
        bucket: "feedback",
        region: "auto",
        endpoint: `http://127.0.0.1:${port}`,
        credentials,
        forcePathStyle: true,
        checksumsWhenRequired: true,
      });
      await storage.delete(["p/i/screenshot.png", "p/i/audio.webm"]);
      expect(requests.map((r) => r.split("?")[0])).toEqual([
        "DELETE /feedback/p/i/screenshot.png",
        "DELETE /feedback/p/i/audio.webm",
      ]);
    } finally {
      server.close();
    }
  });

  it("coerces active content types like image/svg+xml to application/octet-stream on put", async () => {
    const contentTypes: string[] = [];
    const server = createServer((req, res) => {
      contentTypes.push(req.headers["content-type"] ?? "");
      req.resume();
      req.on("end", () => res.writeHead(200).end());
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const storage = new S3Storage({
        bucket: "feedback",
        region: "auto",
        endpoint: `http://127.0.0.1:${port}`,
        credentials,
        forcePathStyle: true,
        checksumsWhenRequired: true,
      });
      await storage.put("p/i/screenshot.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "image/png");
      await storage.put("p/i/bad.svg", new Uint8Array([60, 115, 118, 103]), "image/svg+xml");
      await storage.put("p/i/bad.html", new Uint8Array([60, 104, 116, 109]), "text/html; charset=utf-8");
      expect(contentTypes).toEqual([
        "image/png",
        "application/octet-stream",
        "application/octet-stream",
      ]);
    } finally {
      server.close();
    }
  });
});
