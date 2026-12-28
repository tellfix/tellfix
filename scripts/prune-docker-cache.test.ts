import { afterEach, describe, expect, it, vi } from "vitest";
import { deleteCache, selectCachesToPrune } from "./prune-docker-cache.mjs";

const entry = (id: number, key: string, createdAt: string, lastAccessedAt = createdAt, sizeInBytes = 1024) => ({
  id,
  key,
  ref: "refs/heads/main",
  created_at: createdAt,
  last_accessed_at: lastAccessedAt,
  size_in_bytes: sizeInBytes,
});

describe("selectCachesToPrune", () => {
  it("keeps the latest N index-docker-* entries per scope and prunes older ones plus stale blobs", () => {
    const caches = [
      // migrate: 4 runs -> keep 104, 103, 102; prune 101
      entry(101, "index-docker-migrate-101", "2026-12-20T00:00:00Z"),
      entry(102, "index-docker-migrate-102", "2026-12-21T00:00:00Z"),
      entry(103, "index-docker-migrate-103", "2026-12-22T00:00:00Z"),
      entry(104, "index-docker-migrate-104", "2026-12-23T00:00:00Z"),
      // api: 4 runs -> keep 204, 203, 202; prune 201
      entry(201, "index-docker-api-201", "2026-12-20T00:00:00Z"),
      entry(202, "index-docker-api-202", "2026-12-21T00:00:00Z"),
      entry(203, "index-docker-api-203", "2026-12-22T00:00:00Z"),
      entry(204, "index-docker-api-204", "2026-12-23T00:00:00Z"),
      // Hot blob created long ago but accessed during the latest run -> MUST keep
      entry(301, "buildkit-blob-pnpm-install", "2026-12-01T00:00:00Z", "2026-12-23T00:00:00Z"),
      // Blob accessed within the 15-minute safety margin of oldest kept index (2026-12-21T00:00:00Z) -> MUST keep
      entry(302, "buildkit-blob-recent-margin", "2026-12-20T23:50:00Z", "2026-12-20T23:50:00Z"),
      // Stale unreferenced blob last accessed before cutoff -> MUST prune
      entry(303, "buildkit-blob-stale-app-layer", "2026-12-20T00:00:00Z", "2026-12-20T00:05:00Z"),
      // Non-BuildKit shared caches -> MUST NEVER prune even if very old
      entry(401, "node-modules-Linux-X64-node24-abc", "2026-12-01T00:00:00Z"),
      entry(402, "playwright-Linux-X64-1.50.0", "2026-12-01T00:00:00Z"),
      entry(403, "tellfix-bun-Linux-X64-def", "2026-12-01T00:00:00Z"),
      entry(404, "frameworks-npm-Linux-ghi", "2026-12-01T00:00:00Z"),
      entry(405, "composer-Linux-X64-php8.4-jkl", "2026-12-01T00:00:00Z"),
    ];

    const result = selectCachesToPrune(caches, { keepRuns: 3 });
    expect(result.indexes.map((c) => c.id)).toEqual([101, 201]);
    expect(result.blobs.map((c) => c.id)).toEqual([303]);
    expect(result.toDelete.map((c) => c.id)).toEqual([101, 201, 303]);
  });

  it("does not prune any blobs when no index-docker-* entry has been superseded yet", () => {
    const caches = [
      entry(101, "index-docker-migrate-101", "2026-12-22T00:00:00Z"),
      entry(102, "index-docker-migrate-102", "2026-12-23T00:00:00Z"),
      entry(301, "buildkit-blob-old", "2026-12-10T00:00:00Z"),
    ];

    const result = selectCachesToPrune(caches, { keepRuns: 3 });
    expect(result.indexes).toEqual([]);
    expect(result.blobs).toEqual([]);
    expect(result.toDelete).toEqual([]);
  });
});

describe("deleteCache", () => {
  afterEach(() => vi.restoreAllMocks());

  const respond = (status: number, body = "") =>
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(status === 204 ? null : body, { status }));

  it("deletes by id, and treats an entry that is already gone as done", async () => {
    const fetched = respond(204);
    expect(await deleteCache("o/r", "t", 7)).toBe("deleted");
    expect(String(fetched.mock.calls[0]?.[0])).toBe("https://api.github.com/repos/o/r/actions/caches/7");
    respond(404);
    expect(await deleteCache("o/r", "t", 7)).toBe("gone");
  });

  it("reports a rate limit, but fails on a token that may not delete", async () => {
    respond(429);
    expect(await deleteCache("o/r", "t", 7)).toBe("limited");
    respond(403, "You have exceeded a secondary rate limit.");
    expect(await deleteCache("o/r", "t", 7)).toBe("limited");
    respond(403, "Resource not accessible by integration");
    await expect(deleteCache("o/r", "t", 7)).rejects.toThrow("HTTP 403");
  });
});
