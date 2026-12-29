import type {
  CapturedMetadata,
  PublicFeatureComment,
  PublicPortal,
  PublicSubmissionResult,
  PublicVoteResult,
} from "@tellfix/shared";
import { METADATA_LIMITS } from "@tellfix/server";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import { hashToken } from "../auth/tokens.ts";
import { teamBenefits } from "../lib/access.ts";
import { isValidEmail, normalizeEmail } from "../lib/email-validation.ts";
import { checkRateLimit, clientIp, ipNetwork, type RateRule } from "../lib/rate-limit.ts";
import { toPublicFeature, toPublicFeatureComment } from "../lib/serialize.ts";
import { requireModule } from "../store/modules.ts";
import type { AppEnv } from "../types.ts";
import { acceptReport } from "./ingest.ts";
import { guestCommentSchema, loadTeamDisplayNames, singleLine } from "./shares.ts";

// Public per-project voting portal and roadmap, mounted at `/api/portal`
// BEFORE `apiAuth()` (following `/api/shared`). Every request re-checks that
// the project exists, `portalEnabled` is true, and its Team still has access,
// so disabling a portal or unpublishing a feature takes effect at once.
// Never returns raw attached issues, reporter identities, emails, or app metadata.
//
// A voter is a random id their browser keeps. Nothing proves two ids are two
// people, so what holds votes down is `newVotes`. The email a voter may leave
// decides nothing here, and nothing in an answer depends on it.

const DAY_MS = 24 * 60 * 60_000;

/** Per network (`ipNetwork`), except the `Project` rules: a budget for
 *  everyone together, spent only by requests the per-network rules let
 *  through, and too big for one network to use up. Requests with no known IP
 *  skip the per-network rules, as ingest's do. */
export const PORTAL_RATE_LIMIT: Record<
  | "readIp"
  | "readProject"
  | "voteIp"
  | "voteProject"
  | "newVotes"
  | "submitIp"
  | "submitIpDay"
  | "submitProject"
  | "submitProjectDay"
  | "commentIp"
  | "commentIpDay"
  | "commentProject"
  | "commentProjectDay",
  RateRule
> = {
  readIp: { max: 120, windowMs: 60_000 },
  readProject: { max: 600, windowMs: 60_000 },
  voteIp: { max: 30, windowMs: 60_000 },
  voteProject: { max: 300, windowMs: 60_000 },
  /** New votes on one feature. Room for an office behind one address. */
  newVotes: { max: 20, windowMs: DAY_MS },
  submitIp: { max: 10, windowMs: 60_000 },
  /** A day's ideas from one network: a fifth of the project's. */
  submitIpDay: { max: 20, windowMs: DAY_MS },
  submitProject: { max: 30, windowMs: 60_000 },
  submitProjectDay: { max: 100, windowMs: DAY_MS },
  commentIp: { max: 10, windowMs: 60_000 },
  /** A day's comments from one network: a fifth of the project's. */
  commentIpDay: { max: 20, windowMs: DAY_MS },
  commentProject: { max: 30, windowMs: 60_000 },
  commentProjectDay: { max: 100, windowMs: DAY_MS },
};

/** Guest comments one public feature keeps; deleting some makes room. */
export const MAX_PORTAL_FEATURE_COMMENTS = 200;

/** A vote is an id, an email and an action: a few hundred bytes. */
const MAX_VOTE_BYTES = 4096;
/** Idea submission: title, description, optional name and email. */
const MAX_SUBMISSION_BYTES = 16_384;
/** Ample for a name, an email and 4,000 characters of comment, escaped. */
const MAX_COMMENT_BYTES = 32_768;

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

const submissionSchema = z.object({
  title: z.string().transform(singleLine).pipe(z.string().min(1).max(200)),
  description: z
    .string()
    .trim()
    .max(4000)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  guestName: z
    .string()
    .transform(singleLine)
    .pipe(z.string().max(80))
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null)),
  guestEmail: z
    .string()
    .trim()
    .max(254)
    .nullable()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : null))
    .refine((v) => v === null || isValidEmail(v), { message: "Invalid email address" }),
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
      allowSubmissions: project.portalAllowSubmissions,
      allowComments: project.portalAllowComments,
      notifies: project.sendResolutionEmail,
      whiteLabel,
      // With comments off, how many were left before says nothing either.
      features: visible.map((row) =>
        toPublicFeature(row, project.portalAllowComments ? row : { ...row, commentCount: 0 }),
      ),
    });
  })
  .post(
    "/:slug/submissions",
    bodyLimit({ maxSize: MAX_SUBMISSION_BYTES, onError: (c) => c.json({ error: "Body too large" }, 413) }),
    async (c) => {
      const tooManyIp = await limitByNetwork(c, "submitIp", PORTAL_RATE_LIMIT.submitIp);
      if (tooManyIp) return tooManyIp;

      const live = await livePortal(c, c.req.param("slug"));
      if (!live) return c.json({ error: "Not found" }, 404);
      const { project } = live;

      if (!project.portalAllowSubmissions) {
        return c.json({ error: "Idea submissions are disabled for this portal" }, 403);
      }

      const parsed = submissionSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);

      // Only an idea that would be kept spends these.
      const spent =
        (await limitByNetwork(c, `submitIpDay:${project.id}`, PORTAL_RATE_LIMIT.submitIpDay)) ??
        (await rateLimit(c, `portal:submitProject:${project.id}`, PORTAL_RATE_LIMIT.submitProject)) ??
        (await rateLimit(c, `portal:submitProjectDay:${project.id}`, PORTAL_RATE_LIMIT.submitProjectDay));
      if (spent) return spent;

      const { title, description, guestName, guestEmail } = parsed.data;
      const normalizedEmail = guestEmail ? normalizeEmail(guestEmail) : null;
      const identity =
        guestName || normalizedEmail
          ? {
              ...(normalizedEmail && { email: normalizedEmail }),
              ...(guestName && { name: guestName }),
            }
          : undefined;

      // Kept like any other feature request, so it is counted, alerts the team
      // and reaches its trackers. It stays unattached, and off the public
      // portal, until the team publishes it.
      const portalUrl = `${c.get("deps").options.dashboardOrigin.replace(/\/$/, "")}/p/${encodeURIComponent(live.slug)}/features`;
      const metadata: CapturedMetadata = {
        url: portalUrl,
        title: `${project.name} · Public portal`,
        viewport: { width: 0, height: 0 },
        devicePixelRatio: 1,
        userAgent: (c.req.header("user-agent") ?? "").slice(0, METADATA_LIMITS.userAgent),
        language: "",
        timezone: "",
        consoleErrors: [],
        ...(identity && { identity }),
      };
      await acceptReport(c, project, {
        ok: true,
        payload: {
          projectKey: project.key,
          kind: "feature",
          text: description ? `${title}\n\n${description}` : title,
          metadata,
        },
        files: {},
        form: new FormData(),
      });

      return c.json<PublicSubmissionResult>({ submitted: true }, 201);
    },
  )
  .get("/:slug/features/:id/comments", async (c) => {
    const tooMany = await limitByNetwork(c, "readIp", PORTAL_RATE_LIMIT.readIp);
    if (tooMany) return tooMany;

    const live = await livePortal(c, c.req.param("slug"));
    if (!live) return c.json({ error: "Not found" }, 404);
    const { project } = live;

    if (!project.portalAllowComments) {
      return c.json({ error: "Public comments are disabled for this portal" }, 403);
    }

    const projectLimited = await rateLimit(c, `portal:readProject:${project.id}`, PORTAL_RATE_LIMIT.readProject);
    if (projectLimited) return projectLimited;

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

    const rows = await features.listComments(feature.id);
    const teamNames = await loadTeamDisplayNames(
      store,
      project.teamId,
      rows.map((r) => r.authorId),
    );
    return c.json<PublicFeatureComment[]>(rows.map((r) => toPublicFeatureComment(r, teamNames)));
  })
  .post(
    "/:slug/features/:id/comments",
    bodyLimit({ maxSize: MAX_COMMENT_BYTES, onError: (c) => c.json({ error: "Body too large" }, 413) }),
    async (c) => {
      const tooManyIp = await limitByNetwork(c, "commentIp", PORTAL_RATE_LIMIT.commentIp);
      if (tooManyIp) return tooManyIp;

      const live = await livePortal(c, c.req.param("slug"));
      if (!live) return c.json({ error: "Not found" }, 404);
      const { project } = live;

      if (!project.portalAllowComments) {
        return c.json({ error: "Public comments are disabled for this portal" }, 403);
      }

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

      const parsed = guestCommentSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);

      const parentCommentId = parsed.data.parentCommentId ?? null;
      if (parentCommentId !== null) {
        const parent = await features.getComment(parentCommentId);
        if (!parent || parent.featureId !== feature.id) {
          return c.json({ error: "Parent comment not found" }, 404);
        }
        if (parent.parentCommentId !== null) {
          return c.json({ error: "Replies cannot be nested more than one level" }, 400);
        }
      }

      const existing = await features.listComments(feature.id);
      if (existing.filter((row) => row.guestName !== null).length >= MAX_PORTAL_FEATURE_COMMENTS) {
        return c.json({ error: "This feature can't take any more guest comments" }, 403);
      }

      // Only a comment that would be kept spends these.
      const spent =
        (await limitByNetwork(c, `commentIpDay:${project.id}`, PORTAL_RATE_LIMIT.commentIpDay)) ??
        (await rateLimit(c, `portal:commentProject:${project.id}`, PORTAL_RATE_LIMIT.commentProject)) ??
        (await rateLimit(c, `portal:commentProjectDay:${project.id}`, PORTAL_RATE_LIMIT.commentProjectDay));
      if (spent) return spent;

      const created = await features.createComment({
        featureId: feature.id,
        projectId: project.id,
        authorId: null,
        guestName: parsed.data.guestName,
        // Nothing writes to a commenter, so an address sent along is not kept.
        guestEmail: null,
        parentCommentId,
        body: parsed.data.body,
      });

      return c.json<PublicFeatureComment>(toPublicFeatureComment(created, new Map()), 201);
    },
  )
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
