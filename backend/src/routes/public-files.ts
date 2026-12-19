import { Hono } from "hono";

import { fileResponse } from "../lib/file-response.ts";
import { fileKeyFromToken } from "../lib/public-files.ts";
import type { AppEnv } from "../types.ts";

// Public, read-only, one file per signed token. Mounted before the auth gate.
export const publicFiles = new Hono<AppEnv>().get("/:token", async (c) => {
  const { storage, options } = c.get("deps");
  const key = fileKeyFromToken(c.req.param("token"), options.secret);
  if (!key) return c.json({ error: "Not found" }, 404);

  if (!storage.readStream && !storage.read) return c.redirect(await storage.presignGet(key), 302);
  return fileResponse(storage, key, {
    rangeHeader: c.req.header("range"),
    headers: { "Cache-Control": "public, max-age=31536000, immutable" },
  });
});
