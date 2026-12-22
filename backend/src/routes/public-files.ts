import { Hono } from "hono";

import { teamBenefits, fileInHistory } from "../lib/access.ts";
import { fileResponse, protectedFile } from "../lib/file-response.ts";
import { fileKeyFromToken } from "../lib/public-files.ts";
import type { AppEnv } from "../types.ts";

// Public, read-only, one file per signed token. Mounted before the auth gate.
export const publicFiles = new Hono<AppEnv>().get("/:token", async (c) => {
  const { storage, options, billing, store } = c.get("deps");
  const key = fileKeyFromToken(c.req.param("token"), options.secret);
  if (!key) return c.json({ error: "Not found" }, 404);

  if (billing && !billing.disabled) {
    const [projectId] = key.split("/");
    const project = projectId && (await store.projects.get(projectId));
    const benefits = project && (await teamBenefits(c, project.teamId));
    if (!project) return c.json({ error: "Not found" }, 404);
    // Tickets in the customer's own tracker show these. A late payment locks
    // the dashboard, it does not break images already filed. Not cached, as
    // the plan that comes back may have a history window.
    if (!benefits) return protectedFile(storage, key, c.req.header("range"));
    if (benefits.since !== undefined) {
      if (!(await fileInHistory(c, key, benefits.since))) return c.json({ error: "Not found" }, 404);
      return protectedFile(storage, key, c.req.header("range"));
    }
  }

  if (!storage.readStream && !storage.read) return c.redirect(await storage.presignGet(key), 302);
  return fileResponse(storage, key, {
    rangeHeader: c.req.header("range"),
    headers: { "Cache-Control": "public, max-age=31536000, immutable" },
  });
});
