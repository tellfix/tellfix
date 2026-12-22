import { Hono } from "hono";

import { projectAccess, fileInHistory } from "../lib/access.ts";
import { fileResponse, protectedFile } from "../lib/file-response.ts";
import { isValidStorageKey } from "../storage/types.ts";
import type { AppEnv } from "../types.ts";

// Team-only attachment links for local storage, R2 bindings and plans
// whose report history must be checked again when opening a link.
export const filesRoute = new Hono<AppEnv>().get("/*", async (c) => {
  const key = c.req.path.replace(/^\/api\/files\//, "");
  if (!isValidStorageKey(key)) return c.json({ error: "Not found" }, 404);
  // A valid key has a non-empty first segment: the project's id.
  const projectId = key.split("/")[0] as string;

  const access = await projectAccess(c, projectId, "member");
  if (access instanceof Response) return access;

  const { storage, billing } = c.get("deps");
  // A bulk reply can include both limited and unrestricted projects. It
  // uses the authenticated route for all of them, even on URL-only stores.
  const remote = !storage.readStream && !storage.read;
  if (access.benefits.since !== undefined || (remote && billing && !billing.disabled)) {
    if (!(await fileInHistory(c, key, access.benefits.since))) return c.json({ error: "Not found" }, 404);
    return protectedFile(storage, key, c.req.header("range"));
  }
  if (remote) return c.json({ error: "Not found" }, 404);
  return fileResponse(storage, key, { rangeHeader: c.req.header("range") });
});
