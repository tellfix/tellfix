import type { PublicPortal, PublicVoteResult } from "@tellfix/shared";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import { hashToken } from "../auth/tokens.ts";
import { teamBenefits } from "../lib/access.ts";
import { isValidEmail } from "../lib/email-validation.ts";
import { checkRateLimit, clientIp, ipNetwork, type RateRule } from "../lib/rate-limit.ts";
import { toPublicFeature } from "../lib/serialize.ts";
import { requireModule } from "../store/modules.ts";
import type { AppEnv } from "../types.ts";

// Public per-project voting portal and roadmap, mounted at `/api/portal`
// BEFORE `apiAuth()` (following `/api/shared`). Every request re-checks that
// the project exists, `portalEnabled` is true, and its Team still has access,
// so disabling a portal or unpublishing a feature takes effect at once.
// Never returns raw attached issues, reporter identities, emails, or app metadata.
//
// A voter is a random id their browser keeps. Nothing proves two ids are two
// people, so what holds votes down is `newVotes`. The email a voter may leave
// decides nothing here, and nothing in an answer depends on it.

/** Per network (`ipNetwork`), except the two `Project` rules: a budget for
 *  everyone together, spent only by requests the per-network rules let
 *  through, and too big for one network to use up. Requests with no known IP
 *  skip the per-network rules, as ingest's do. */
export const PORTAL_RATE_LIMIT: Record<"readIp" | "readProject" | "voteIp" | "voteProject" | "newVotes", RateRule> = {
  readIp: { max: 120, windowMs: 60_000 },
  readProject: { max: 600, windowMs: 60_000 },
  voteIp: { max: 30, windowMs: 60_000 },
  voteProject: { max: 300, windowMs: 60_000 },
  /** New votes on one feature. Room for an office behind one address. */
  newVotes: { max: 20, windowMs: 24 * 60 * 60_000 },
};

/** A vote is an id, an email and an action: a few hundred bytes. */
const MAX_VOTE_BYTES = 4096;

const GUEST_HEADERS = {
  "Cache-Control": "no-store",
  "X-Robots-Tag": "noindex, nofollow",
} as const;

const voterIdSchema = z.string().trim().min(8).max(128);

const voteSchema = z.object({
  voterId: voterIdSchema,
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

/** `rule` counted for whoever is asking; not at all when that is unknown. */
async function limitByNetwork(c: Context<AppEnv>, key: string, rule: RateRule): Promise<Response | null> {
  const ip = clientIp(c);
  return ip === "unknown" ? null : rateLimit(c, `portal:${key}:${ipNetwork(ip)}`, rule);
}

async function livePortal(c: Context<AppEnv>, slug: string) {
  const project = await c.get("store").projects.getByPortalSlug(slug);
  if (!project?.portalEnabled || !project.portalSlug) return null;
  // A lapsed plan closes the portal, as it locks the dashboard.
  const benefits = await teamBenefits(c, project.teamId);
  return (
    benefits && {
      project,
      slug: project.portalSlug,
      since: benefits.since,
      whiteLabel: benefits.branding === "white-label",
    }
  );
}

const voterHashOf = (projectId: string, voterId: string) => hashToken(`fp:${projectId}:${voterId}`);

export const portalRoute = new Hono<AppEnv>()
  .use("*", async (c, next) => {
    await next();
    for (const [name, value] of Object.entries(GUEST_HEADERS)) c.res.headers.set(name, value);
  })
  .get("/:slug/features", async (c) => {
    const tooMany = await limitByNetwork(c, "readIp", PORTAL_RATE_LIMIT.readIp);
    if (tooMany) return tooMany;

    const live = await livePortal(c, c.req.param("slug"));
    if (!live) return c.json({ error: "Not found" }, 404);
    const { project, slug, since, whiteLabel } = live;

    const projectLimited = await rateLimit(c, `portal:readProject:${project.id}`, PORTAL_RATE_LIMIT.readProject);
    if (projectLimited) return projectLimited;

    const voter = voterIdSchema.safeParse(c.req.header("x-portal-voter"));
    const voterHash = voter.success ? await voterHashOf(project.id, voter.data) : null;

    const rows = await requireModule(c.get("store"), "features").listPublicForProject(project.id, voterHash, since);
    const visible = project.portalShowDeclined ? rows : rows.filter((row) => row.status !== "declined");

    return c.json<PublicPortal>({
      projectName: project.name,
      slug,
      showDeclined: project.portalShowDeclined,
      notifies: project.sendResolutionEmail,
      whiteLabel,
      features: visible.map((row) => toPublicFeature(row, row)),
    });
  })
  .post(
    "/:slug/features/:id/vote",
    bodyLimit({ maxSize: MAX_VOTE_BYTES, onError: (c) => c.json({ error: "Body too large" }, 413) }),
    async (c) => {
      const tooMany = await limitByNetwork(c, "voteIp", PORTAL_RATE_LIMIT.voteIp);
      if (tooMany) return tooMany;

      const live = await livePortal(c, c.req.param("slug"));
      if (!live) return c.json({ error: "Not found" }, 404);
      const { project, since } = live;

      const parsed = voteSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
      const { voterId, email, action } = parsed.data;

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

      const voterHash = await voterHashOf(project.id, voterId);
      if (action !== "unvote" && !(await features.hasVoted(feature.id, voterHash))) {
        const spent = await limitByNetwork(c, `newVotes:${feature.id}`, PORTAL_RATE_LIMIT.newVotes);
        if (spent) {
          return c.json(
            { error: "Your network has reached today's votes for this feature. Try again tomorrow.", code: "vote_cap" },
            429,
          );
        }
      }

      const projectLimited = await rateLimit(c, `portal:voteProject:${project.id}`, PORTAL_RATE_LIMIT.voteProject);
      if (projectLimited) return projectLimited;

      const [result, requestCount] = await Promise.all([
        features.toggleVote({
          featureId: feature.id,
          projectId: project.id,
          voterHash,
          // An address nobody will write to is not kept.
          voterEmail: (project.sendResolutionEmail && email) || null,
          action,
        }),
        store.issues.countForProject(project.id, { featureId: feature.id, since }),
      ]);
      if (!result) return c.json({ error: "Not found" }, 404);

      return c.json<PublicVoteResult>({
        featureId: feature.id,
        voted: result.voted,
        voteCount: result.voteCount,
        requestCount,
        demandCount: requestCount + result.voteCount,
      });
    },
  );
