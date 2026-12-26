import { parseIngest } from "@tellfix/server";
import { Hono } from "hono";

import { isProjectMember } from "../lib/access.ts";
import { createRateLimit } from "../lib/rate-limit.ts";
import type { AppEnv } from "../types.ts";
import { acceptReport, ingestBodyLimit } from "./ingest.ts";

// Reports from the Tellfix browser extension (extension/ in this repo).
//
// The extension puts the widget on any page, including pages that never
// installed it, so the widget's /ingest won't do: its project key is checked
// against the project's allowed origins, and the page's own Content Security
// Policy may not let it call us at all. The extension's background uploads
// instead, with the API token its person signed in for (the CLI's device
// login, routes/oauth.ts). The upload is /ingest's, field for field.
//
// The token decides what is allowed: the project must be one of its owner's,
// and then any page may report to it, since a member reporting on a staging
// or preview site is the point. Reports are stored and counted as the
// widget's are (acceptReport), marked as the extension's, and say who sent
// them from the account, not from anything the page could set.

/** Reports one account may send in a window, per instance. A person files a
 *  few a minute at most; this stops a page that got hold of the extension's
 *  bridge from flooding a project in their name. */
export const EXTENSION_REPORTS_PER_WINDOW = 20;
const WINDOW_MS = 60_000;

/** One per app, with its own rate limit. */
export function createExtensionRoute() {
  const limit = createRateLimit(EXTENSION_REPORTS_PER_WINDOW, WINDOW_MS);
  return new Hono<AppEnv>().post("/reports", ingestBodyLimit, async (c) => {
    // A token only: this route skips the origin allowlist, which a page
    // borrowing the dashboard's cookie must never get to do.
    if (c.get("authVia") !== "token") {
      return c.json({ error: "Send the extension's API token", code: "token_required" }, 403);
    }
    const who = c.get("authUser").token;
    const uid = who?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    if (limit.limited(uid, Date.now())) {
      c.header("Retry-After", String(WINDOW_MS / 1000));
      return c.json({ error: "Too many reports: wait a minute and try again" }, 429);
    }

    const deps = c.get("deps");
    const parsed = await parseIngest(c.req.raw, deps.options.limits);
    if (!parsed.ok) return c.json(parsed.body, parsed.status);

    // Not found either way, so a key reveals nothing about a project the
    // caller is not in.
    const project = await deps.store.projects.getByKey(parsed.payload.projectKey);
    if (!project || !(await isProjectMember(c, project))) return c.json({ error: "Not found" }, 404);

    parsed.payload.metadata = {
      ...parsed.payload.metadata,
      source: "extension",
      identity: {
        id: uid,
        ...(who.email && { email: who.email }),
        ...(who.name && { name: who.name }),
      },
    };
    const { id } = await acceptReport(c, project, parsed);
    const url = `${deps.options.dashboardOrigin.replace(/\/+$/, "")}/projects/${encodeURIComponent(project.id)}/issues/${encodeURIComponent(id)}`;
    return c.json({ id, url }, 201);
  });
}
