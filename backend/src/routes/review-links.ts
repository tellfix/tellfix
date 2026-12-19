import type { CreatedReviewLink, ReviewLinks } from "@tellfix/shared";
import { Hono } from "hono";
import { z } from "zod";

import { hashToken } from "../auth/tokens.ts";
import { projectAccess } from "../lib/access.ts";
import { newReviewToken } from "../lib/review-links.ts";
import { toReviewLink } from "../lib/serialize.ts";
import { requireModule } from "../store/modules.ts";
import type { AppEnv } from "../types.ts";

// A project's review links, as its team manages them: every member sees them,
// admins make and revoke them and decide whether the widget is for link
// visitors only. Mounted at /api/projects when the store has the module.

const DAY_MS = 24 * 60 * 60_000;

/** A blank email is no email. */
const optionalEmail = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? null : value),
  z.email().trim().max(254).nullable().default(null),
);

const createSchema = z.object({
  name: z.string().trim().min(1).max(100),
  email: optionalEmail,
  // Days until it stops working; null for never. Left out, 30.
  expiresInDays: z.number().int().min(1).max(366).nullable().default(30),
});

const requiredSchema = z.object({ required: z.boolean() });

export const reviewLinksRoute = new Hono<AppEnv>()
  .get("/:id/review-links", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    const store = requireModule(c.get("store"), "reviewLinks");
    const [required, rows] = await Promise.all([
      store.required(access.project.id),
      store.listForProject(access.project.id),
    ]);
    return c.json<ReviewLinks>({ required, links: rows.map(toReviewLink) });
  })
  .post("/:id/review-links", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const parsed = createSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid input", issues: parsed.error.issues }, 400);
    const { name, email, expiresInDays } = parsed.data;

    const token = newReviewToken();
    const row = await requireModule(c.get("store"), "reviewLinks").create({
      projectId: access.project.id,
      name,
      email,
      tokenHash: await hashToken(token),
      createdBy: access.uid,
      expiresAt: expiresInDays === null ? null : new Date(Date.now() + expiresInDays * DAY_MS),
    });
    // The token is in this response and nowhere else.
    c.header("Cache-Control", "no-store");
    return c.json<CreatedReviewLink>({ ...toReviewLink(row), token }, 201);
  })
  .delete("/:id/review-links/:linkId", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const row = await requireModule(c.get("store"), "reviewLinks").revoke(
      access.project.id,
      c.req.param("linkId"),
      new Date(),
    );
    return row ? c.json(toReviewLink(row)) : c.json({ error: "Not found" }, 404);
  })
  .put("/:id/review-links/required", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const parsed = requiredSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "required must be true or false" }, 400);
    await requireModule(c.get("store"), "reviewLinks").setRequired(access.project.id, parsed.data.required);
    return c.json({ required: parsed.data.required });
  });
