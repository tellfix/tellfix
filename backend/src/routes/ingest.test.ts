import { describe, expect, it, vi } from "vitest";

import { createApp } from "../create-app.ts";
import { createMemoryStore } from "../store/memory.ts";
import type { Storage } from "../storage/types.ts";

const PUBLIC_URL = "http://localhost:8787";
const SVG_MARKER = '<svg xmlns="http://www.w3.org/2000/svg"><text>svg-upload-test</text></svg>';
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

function makePayload(projectKey: string) {
  return {
    projectKey,
    text: "broken",
    metadata: {
      url: "http://host/app",
      title: "App",
      viewport: { width: 800, height: 600 },
      devicePixelRatio: 1,
      userAgent: "UA",
      language: "en",
      timezone: "UTC",
      consoleErrors: [],
    },
  };
}

async function setup() {
  const store = createMemoryStore();
  const project = await store.projects.create({
    teamId: "team-1",
    name: "Test",
    key: "pk_test_svg_guard",
    allowedOrigins: [],
  });
  const put = vi.fn<Storage["put"]>().mockResolvedValue(undefined);
  const presignGet = vi.fn<Storage["presignGet"]>().mockImplementation(async (key) => `https://cdn.test/${key}`);
  const app = createApp({
    store,
    storage: { put, presignGet },
    options: {
      publicUrl: PUBLIC_URL,
      dashboardOrigin: "http://localhost:5173",
      secret: "test-secret-000000000000000000000000",
    },
  });
  return { app, project, put };
}

describe("POST /ingest screenshot validation", () => {
  it("rejects image/svg+xml uploads with 400 and never calls storage.put", async () => {
    const { app, project, put } = await setup();
    const form = new FormData();
    form.set("json", JSON.stringify(makePayload(project.key)));
    form.set("screenshot", new File([SVG_MARKER], "screenshot.svg", { type: "image/svg+xml" }));

    const res = await app.fetch(new Request(`${PUBLIC_URL}/ingest`, { method: "POST", body: form }));
    expect(res.status).toBe(400);
    expect(put).not.toHaveBeenCalled();
  });

  it("rejects spoofed image/png uploads containing SVG bytes with 400 and never calls storage.put", async () => {
    const { app, project, put } = await setup();
    const form = new FormData();
    form.set("json", JSON.stringify(makePayload(project.key)));
    form.set("screenshot", new File([SVG_MARKER], "screenshot.png", { type: "image/png" }));

    const res = await app.fetch(new Request(`${PUBLIC_URL}/ingest`, { method: "POST", body: form }));
    expect(res.status).toBe(400);
    expect(put).not.toHaveBeenCalled();
  });

  it("stores valid PNG, JPEG, and WebP screenshots with canonical MIME type and matching extension", async () => {
    const { app, project, put } = await setup();
    const cases = [
      { bytes: PNG_BYTES, name: "s.png", type: "image/png; charset=binary", expectedMime: "image/png", ext: "png" },
      { bytes: JPEG_BYTES, name: "s.jpg", type: "image/jpeg", expectedMime: "image/jpeg", ext: "jpg" },
      { bytes: WEBP_BYTES, name: "s.webp", type: "image/webp", expectedMime: "image/webp", ext: "webp" },
    ] as const;

    for (const c of cases) {
      put.mockClear();
      const form = new FormData();
      form.set("json", JSON.stringify(makePayload(project.key)));
      form.set("screenshot", new File([c.bytes], c.name, { type: c.type }));

      const res = await app.fetch(new Request(`${PUBLIC_URL}/ingest`, { method: "POST", body: form }));
      expect(res.status).toBe(201);
      expect(put).toHaveBeenCalledTimes(1);
      const [key, , contentType] = put.mock.calls[0]!;
      expect(key).toMatch(new RegExp(`^${project.id}/[^/]+/screenshot\\.${c.ext}$`));
      expect(contentType).toBe(c.expectedMime);
    }
  });
});
