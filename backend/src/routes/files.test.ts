import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import type { Deps } from "../deps.ts";
import { EVERYONE_TEAM } from "../lib/access.ts";
import type { FullStore, ProjectRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";
import { filesRoute } from "./files.ts";

function makeProjectRecord(id: string): ProjectRecord {
  return {
    id,
    teamId: EVERYONE_TEAM.id,
    name: "Test Project",
    key: "pk_test",
    allowedOrigins: [],
    allowedApps: [],
    sentryOrg: null,
    aiKey: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
  };
}

function makeApp(opts?: {
  read?: ReturnType<typeof vi.fn>;
  getProject?: ReturnType<typeof vi.fn>;
}) {
  const read = opts?.read ?? vi.fn().mockResolvedValue(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
  const getProject = opts?.getProject ?? vi.fn().mockResolvedValue(makeProjectRecord("proj_1"));

  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("deps", {
      storage: { read },
    } as unknown as Deps);
    c.set("store", {
      projects: { get: getProject },
    } as unknown as FullStore);
    c.set("authUser", { token: { sub: "user_1", email: "user@example.com" } } as never);
    await next();
  });
  app.route("/api/files", filesRoute);
  return { app, read, getProject };
}

describe("GET /api/files/*", () => {
  it("streams bytes for a valid project storage key", async () => {
    const { app, read, getProject } = makeApp();
    const res = await app.request("/api/files/proj_1/issue_1/screenshot.png");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([0x89, 0x50, 0x4e, 0x47]);
    expect(getProject).toHaveBeenCalledWith("proj_1");
    expect(read).toHaveBeenCalledWith("proj_1/issue_1/screenshot.png");
  });

  it("rejects percent-encoded backslashes with 404 without calling projectAccess or storage.read", async () => {
    const { app, read, getProject } = makeApp();
    const res = await app.request("/api/files/proj_1/..%5c..%5cother_proj%5csecret.png");
    expect(res.status).toBe(404);
    expect(getProject).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects null bytes, empty segments, and empty keys with 404 without invoking storage.read", async () => {
    const invalidPaths = [
      "/api/files/",
      "/api/files/proj_1//screenshot.png",
      "/api/files/proj_1/issue_1/",
      "/api/files/proj_1/issue_1/screenshot%00.png",
    ];

    for (const path of invalidPaths) {
      const { app, read, getProject } = makeApp();
      const res = await app.request(path);
      expect(res.status, path).toBe(404);
      expect(getProject, path).not.toHaveBeenCalled();
      expect(read, path).not.toHaveBeenCalled();
    }
  });
});
