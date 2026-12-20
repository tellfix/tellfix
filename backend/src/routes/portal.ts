import type { PublicPortal, PublicVoteResult } from "@tellfix/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";

import { hashToken } from "../auth/tokens.ts";
import { cachedTeamHasAccess } from "../lib/access.ts";
import { isValidEmail } from "../lib/email-validation.ts";
import { checkRateLimit, clientIp, type RateRule } from "../lib/rate-limit.ts";
import { toPublicFeature } from "../lib/serialize.ts";
import { requireModule } from "../store/modules.ts";
import type { ProjectRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

// Public per-project voting portal and roadmap, mounted at `/api/portal`
// BEFORE `apiAuth()` (following `/api/shared`). Every request re-checks that
// the project exists, `portalEnabled` is true, and its Team still has access,
// so disabling a portal or unpublishing a feature takes effect at once.
// Never returns raw attached issues, reporter identities, emails, or app metadata.

export const PORTAL_RATE_LIMIT: Record<"readIp" | "readProject" | "voteIp" | "voteProject", RateRule> = {
  readIp: { max: 120, windowMs: 60_000 },
  readProject: { max: 600, windowMs: 60_000 },
  voteIp: { max: 30, windowMs: 60_000 },
  voteProject: { max: 300, windowMs: 60_000 },
};

const voteSchema = z.object({
  voterId: z.string().trim().min(8).max(128).optional(),
  email: z
    .union([
      z.string().trim().toLowerCase().refine(isValidEmail, "must be a valid email address"),
      z
        .string()
        .trim()
        .length(0)
        .transform(() => null),
      z.null(),
    ])
    .optional(),
  action: z.enum(["toggle", "vote", "unvote"]).default("toggle"),
});

async function rateLimit(c: Context<AppEnv>, key: string, rule: RateRule): Promise<Response | null> {
  const check = await checkRateLimit(c.get("deps").hitCounter, key, rule, new Date());
  if (!check.limited) return null;
  c.header("Retry-After", String(check.retryAfterSeconds));
  return c.json({ error: "Too many requests" }, 429);
}

async function limitByIp(c: Context<AppEnv>, kind: "readIp" | "voteIp"): Promise<Response | null> {
  const ip = clientIp(c);
  if (ip === "unknown") return null;
  return rateLimit(c, `portal:${kind}:${ip}`, PORTAL_RATE_LIMIT[kind]);
}

async function livePortalProject(c: Context<AppEnv>, slug: string): Promise<ProjectRecord | null> {
  const project = await c.get("store").projects.getByPortalSlug(slug);
  if (!project || !project.portalEnabled || !project.portalSlug) return null;
  if (!(await cachedTeamHasAccess(c, project.teamId))) return null;
  return project;
}

export const portalRoute = new Hono<AppEnv>()
  .use("*", async (c, next) => {
    await next();
    c.res.headers.set("Cache-Control", "no-store");
  })
  .get("/:slug/features", async (c) => {
    const ipLimited = await limitByIp(c, "readIp");
    if (ipLimited) return ipLimited;

    const project = await livePortalProject(c, c.req.param("slug"));
    if (!project || !project.portalSlug) return c.json({ error: "Not found" }, 404);

    const projectLimited = await rateLimit(c, `portal:readProject:${project.id}`, PORTAL_RATE_LIMIT.readProject);
    if (projectLimited) return projectLimited;

    const rawVoter = c.req.header("x-portal-voter")?.trim();
    const voterHash =
      rawVoter && rawVoter.length >= 8 && rawVoter.length <= 128
        ? await hashToken(`fp:${project.id}:${rawVoter}`)
        : null;

    const rows = await requireModule(c.get("store"), "features").listPublicForProject(project.id, voterHash);
    const visible = project.portalShowDeclined ? rows : rows.filter((row) => row.status !== "declined");

    return c.json<PublicPortal>({
      projectName: project.name,
      slug: project.portalSlug,
      showDeclined: project.portalShowDeclined,
      features: visible.map((row) => toPublicFeature(row, row)),
    });
  })
  .post("/:slug/features/:id/vote", async (c) => {
    const ipLimited = await limitByIp(c, "voteIp");
    if (ipLimited) return ipLimited;

    const project = await livePortalProject(c, c.req.param("slug"));
    if (!project || !project.portalSlug) return c.json({ error: "Not found" }, 404);

    const projectLimited = await rateLimit(c, `portal:voteProject:${project.id}`, PORTAL_RATE_LIMIT.voteProject);
    if (projectLimited) return projectLimited;

    const parsed = voteSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);

    const store = c.get("store");
    const features = requireModule(store, "features");
    const feature = await features.get(c.req.param("id"));
    if (
      !feature ||
      feature.projectId !== project.id ||
      !feature.isPublic ||
      (feature.status === "declined" && !project.portalShowDeclined)
    ) {
      return c.json({ error: "Not found" }, 404);
    }

    const { voterId, email, action } = parsed.data;
    const normalizedEmail = email ?? null;
    const ip = clientIp(c);
    let voterHash: string;
    if (voterId) {
      voterHash = await hashToken(`fp:${project.id}:${voterId}`);
    } else if (normalizedEmail) {
      voterHash = await hashToken(`email:${project.id}:${normalizedEmail}`);
    } else if (ip !== "unknown") {
      voterHash = await hashToken(`ip:${project.id}:${ip}:${c.req.header("user-agent") ?? ""}`);
    } else {
      return c.json({ error: "Voter identifier or email is required" }, 400);
    }

    const [result, requestCount] = await Promise.all([
      features.toggleVote({
        featureId: feature.id,
        projectId: project.id,
        voterHash,
        voterEmail: normalizedEmail,
        action,
      }),
      store.issues.countForProject(project.id, { featureId: feature.id }),
    ]);

    return c.json<PublicVoteResult>({
      featureId: feature.id,
      voted: result.voted,
      voteCount: result.voteCount,
      requestCount,
      demandCount: requestCount + result.voteCount,
    });
  });
