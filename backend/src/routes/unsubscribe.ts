import { Hono } from "hono";

import type { Deps } from "../deps.ts";
import { readUnsubscribeToken } from "../notify/reporter.ts";
import type { AppEnv } from "../types.ts";

// The link at the foot of a "your bug was fixed" email (notify/reporter.ts).
// Public: the signed token is the whole of the permission. Opening the link
// only asks; the button posts, so a mail scanner that follows every link
// unsubscribes nobody. A POST straight to the link (RFC 8058's one-click)
// works too.
export const unsubscribeRoute = new Hono<AppEnv>()
  .get("/:token", async (c) => {
    const target = await targetOf(c.get("deps"), c.req.param("token"));
    if (!target) return c.html(page("This link doesn't work", "It may have been copied incompletely."), 404);
    return c.html(
      page(
        `Stop emails from ${target.projectName}?`,
        `${target.email} will no longer hear from ${target.projectName} when a bug it reported is fixed.`,
        true,
      ),
    );
  })
  .post("/:token", async (c) => {
    const deps = c.get("deps");
    const target = await targetOf(deps, c.req.param("token"));
    if (!target) return c.html(page("This link doesn't work", "It may have been copied incompletely."), 404);
    await deps.store.projects.optOut(target.projectId, target.email);
    return c.html(
      page("You're unsubscribed", `${target.projectName} won't email ${target.email} about fixed bugs again.`),
    );
  });

async function targetOf(
  deps: Deps,
  token: string,
): Promise<{ projectId: string; projectName: string; email: string } | null> {
  const read = readUnsubscribeToken(deps.options.secret, token);
  if (!read) return null;
  const project = await deps.store.projects.get(read.projectId);
  if (!project) return null;
  return { projectId: project.id, projectName: project.name, email: read.email };
}

/** A small page of its own: the dashboard may not be on this origin. */
function page(title: string, body: string, confirm = false): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <title>${escapeHtml(title)}</title>
  </head>
  <body style="margin:0;padding:48px 16px;background:#f5f5f5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0a0a0a;">
    <main style="max-width:420px;margin:0 auto;background:#fff;border:1px solid #e5e5e5;border-radius:16px;padding:32px;">
      <h1 style="margin:0 0 12px;font-size:20px;line-height:1.3;font-weight:600;overflow-wrap:anywhere;">${escapeHtml(title)}</h1>
      <p style="margin:0;font-size:15px;line-height:1.6;color:#525252;overflow-wrap:anywhere;">${escapeHtml(body)}</p>${
        confirm
          ? `
      <form method="post" style="margin:24px 0 0;">
        <button type="submit" style="font:inherit;font-size:15px;font-weight:600;padding:10px 20px;border:0;border-radius:10px;background:#0a0a0a;color:#fff;cursor:pointer;">Unsubscribe</button>
      </form>`
          : ""
      }
    </main>
  </body>
</html>`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
