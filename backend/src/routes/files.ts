import { Hono } from "hono";

import { projectAccess } from "../lib/access.ts";
import { fileResponse } from "../lib/file-response.ts";
import { isValidStorageKey } from "../storage/types.ts";
import type { AppEnv } from "../types.ts";

// Serves stored screenshot/audio/video bytes for a driver that reads them
// through this API (local, R2 binding). Elsewhere the presigned URL points
// straight at the store. Cookie-gated, and only for members of the project's Team.
export const filesRoute = new Hono<AppEnv>().get("/*", async (c) => {
  const key = c.req.path.replace(/^\/api\/files\//, "");
  if (!isValidStorageKey(key)) return c.json({ error: "Not found" }, 404);
  // A valid key has a non-empty first segment: the project's id.
  const projectId = key.split("/")[0] as string;

  const access = await projectAccess(c, projectId, "member");
  if (access instanceof Response) return access;

  const { storage } = c.get("deps");
  if (!storage.readStream && !storage.read) return c.json({ error: "Not found" }, 404);
  return fileResponse(storage, key, { rangeHeader: c.req.header("range") });
});
