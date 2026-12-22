import type { CapturedMetadata, IssueAssignee, IssueCounts, IssuePriority, ProjectTeam } from "@tellfix/shared";
import { Hono, type Context } from "hono";
import { z } from "zod";

import { projectWebhookRemover as asanaWebhookRemover } from "../integrations/asana.ts";
import { projectWebhookRemover } from "../integrations/clickup.ts";
import { projectWebhookRemover as mondayWebhookRemover } from "../integrations/monday.ts";
import { zendeskWebhookRemover } from "../integrations/zendesk.ts";
import { projectWebhookRemover as basecampWebhookRemover } from "../integrations/basecamp.ts";
import { projectWebhookRemover as wrikeWebhookRemover } from "../integrations/wrike.ts";
import { projectWebhookRemover as teamworkWebhookRemover } from "../integrations/teamwork.ts";
import {
  cachedTeamsWithAccess,
  EVERYONE_TEAM,
  getAccessCache,
  teamBenefits,
  widgetBrand,
  projectAccess,
  teamAccess,
  teamsOf,
  type TeamAccess,
} from "../lib/access.ts";
import { userHasAccess, type TeamBenefits } from "../lib/billing.ts";
import { deliveriesForIssues, enrichIssues, enrichIssueSummaries } from "../lib/collaboration.ts";
import { CSV_BOM, CSV_HEADERS, formatCsvRow, issueToCsvRow, sanitizeCsvFilename } from "../lib/csv.ts";
import { sealAiKey } from "../lib/embeddings.ts";
import { isValidEmail, MAX_TEAM_ALERT_EMAILS } from "../lib/email-validation.ts";
import { toInstallStatus } from "../lib/install-status.ts";
import { issueFilter } from "../lib/issue-search.ts";
import { isValidAllowedOrigin } from "../lib/origins.ts";
import { generateProjectKey } from "../lib/projectKey.ts";
import { SENTRY_ORG_SLUG } from "@tellfix/cli/src/sentry.ts";
import { toIssue, toProject } from "../lib/serialize.ts";
import { CANDIDATE_LIMIT, OPEN_STATUSES, similarCounts } from "../lib/similarity.ts";
import { defaultTeamName } from "../lib/teams.ts";
import { presignGetMany } from "../storage/types.ts";
import { PORTAL_SLUG_PATTERN, PortalSlugConflictError } from "../store/portal-slug.ts";
import type { IssueCursor, IssueRecord, ProjectRecord, ProjectTagRecord } from "../store/types.ts";
import type { AppEnv } from "../types.ts";

// An origin as browsers send it (exact, leftmost subdomain wildcard, or localhost port wildcard).
export const origin = z
  .string()
  .max(300)
  .refine(
    isValidAllowedOrigin,
    "must be an origin like https://app.example.com, https://*.example.com, or http://localhost:*",
  );

// A bundle ID (iOS) or application ID (Android): reverse-DNS, two parts or
// more, as the stores take them.
const appId = z
  .string()
  .max(255)
  .regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)+$/i, "must be a bundle ID or package name like com.acme.app");

const createSchema = z.object({
  name: z.string().min(1).max(100),
  teamId: z.string().min(1).optional(),
  allowedOrigins: z.array(origin).max(20).optional(),
  allowedApps: z.array(appId).max(20).optional(),
});

const alertEmail = z.string().trim().toLowerCase().refine(isValidEmail, "must be a valid email address");

/** The longest `resolutionMessage` a project may set, in characters. */
export const RESOLUTION_MESSAGE_MAX = 1000;

const updateSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    allowedOrigins: z.array(origin).max(20).optional(),
    allowedApps: z.array(appId).max(20).optional(),
    /** The Sentry organization's slug, or null (or "") to clear it. */
    sentryOrg: z
      .union([
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(SENTRY_ORG_SLUG, "must be a Sentry organization slug, like acme in acme.sentry.io"),
        z.literal("").transform(() => null),
        z.null(),
      ])
      .optional(),
    /** The project's own OpenAI key, for duplicate detection; null removes it. */
    aiKey: z.string().trim().min(20).max(400).regex(/^\S+$/, "must be one key, no spaces").nullable().optional(),
    emailCapture: z.enum(["off", "optional", "required"]).optional(),
    nameCapture: z.boolean().optional(),
    widgetBrand: z.string().trim().max(60).nullable().optional(),
    sendReceiptEmail: z.boolean().optional(),
    sendResolutionEmail: z.boolean().optional(),
    /** Optional Reply-To email address for automated reporter emails; blank or null clears it. */
    replyToEmail: z
      .union([
        alertEmail,
        z
          .string()
          .trim()
          .length(0)
          .transform(() => null),
        z.null(),
      ])
      .optional(),
    showFixedNotice: z.boolean().optional(),
    /** The project's own words for a resolved report; blank or null clears it. */
    resolutionMessage: z
      .string()
      .max(RESOLUTION_MESSAGE_MAX)
      .nullable()
      .transform((m) => m?.trim() || null)
      .optional(),
    teamAlertEmails: z
      .array(alertEmail)
      .max(MAX_TEAM_ALERT_EMAILS)
      .transform((list) => [...new Set(list)])
      .optional(),
    portalEnabled: z.boolean().optional(),
    /** Unique URL slug for `/p/:slug/features`; blank or null clears it. */
    portalSlug: z
      .union([
        z.string().trim().toLowerCase().regex(PORTAL_SLUG_PATTERN),
        z
          .string()
          .trim()
          .length(0)
          .transform(() => null),
        z.null(),
      ])
      .optional(),
    portalShowDeclined: z.boolean().optional(),
  })
  .refine(
    (b) =>
      b.name !== undefined ||
      b.allowedOrigins !== undefined ||
      b.allowedApps !== undefined ||
      b.sentryOrg !== undefined ||
      b.aiKey !== undefined ||
      b.emailCapture !== undefined ||
      b.nameCapture !== undefined ||
      b.widgetBrand !== undefined ||
      b.sendReceiptEmail !== undefined ||
      b.sendResolutionEmail !== undefined ||
      b.replyToEmail !== undefined ||
      b.showFixedNotice !== undefined ||
      b.resolutionMessage !== undefined ||
      b.teamAlertEmails !== undefined ||
      b.portalEnabled !== undefined ||
      b.portalSlug !== undefined ||
      b.portalShowDeclined !== undefined,
    { message: "nothing to update" },
  );

/** Optional filters on a project's issues (IssueFilter), and paging. Without
 *  them, the whole list. With a limit, only that many are read and serialized
 *  (each signs its media URLs); X-Total-Count says how many matched, and
 *  X-Next-Cursor, when more follow, is the `cursor` that reads the next page.
 *  A page read with a cursor leaves out X-Total-Count: the first page said it,
 *  and counting again on every page would read the whole history after all. */
/** Ids per `mergedCounts` read: well under Convex's array-argument and
 *  Postgres's bind-parameter caps. */
const MERGED_COUNT_CHUNK = 200;

const issueQuerySchema = z.object({
  status: z
    .string()
    .transform((s) => s.split(",").filter(Boolean))
    .pipe(z.array(z.enum(["new", "open", "in_progress", "resolved", "closed"])))
    .optional(),
  kind: z.enum(["bug", "feature"]).optional(),
  /** `forAgent=true`: only the reports sent to a coding agent. */
  forAgent: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  /** Words that must all appear: see lib/issue-search.ts. */
  q: z.string().max(500).optional(),
  /** Only the reports merged into this one. */
  duplicateOf: z.string().min(1).optional(),
  /** Assigned team member's user ID, or "unassigned" for unassigned reports. */
  assigneeId: z
    .string()
    .min(1)
    .transform((v) => (v === "unassigned" ? null : v))
    .optional(),
  /** Filter by a governed project tag ID. */
  tagId: z.string().min(1).optional(),
  /** `unresolved=true`: only reports with at least one unresolved discussion thread. */
  unresolved: z
    .enum(["true", "false"])
    .transform((v) => v === "true")
    .optional(),
  /** `view=summary`: lean list projection for dashboard views; default returns full `Issue[]`. */
  view: z.enum(["full", "summary"]).optional(),
  /** Opaque: a page's X-Next-Cursor, given back as it came. */
  cursor: z
    .string()
    .max(200)
    .transform((s, ctx) => {
      const cursor = readCursor(s);
      if (!cursor) ctx.addIssue({ code: "custom", message: "not a cursor this API gave" });
      return cursor ?? z.NEVER;
    })
    .optional(),
});

const EXPORT_BATCH_SIZE = 100;
const PRIORITY_ORDER: readonly IssuePriority[] = ["urgent", "high", "medium", "low", "none"];
const PRIORITY_RANK: Record<IssuePriority, number> = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };

const exportQuerySchema = issueQuerySchema.omit({ limit: true, cursor: true, view: true }).extend({
  priority: z
    .string()
    .transform((s) => s.split(",").filter(Boolean))
    .pipe(z.array(z.enum(["urgent", "high", "medium", "low", "none"])))
    .optional(),
  filter: z.enum(["all", "replay", "video", "errors", "crash", "failed_delivery"]).optional(),
  sort: z.enum(["newest", "priority"]).optional(),
  ids: z
    .string()
    .transform((s) => [
      ...new Set(
        s
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean),
      ),
    ])
    .pipe(z.array(z.string().min(1)).min(1).max(1000))
    .optional(),
});

type ExportQuickFilter = NonNullable<z.infer<typeof exportQuerySchema>["filter"]>;

function matchesQuickFilter(
  row: IssueRecord,
  quickFilter: ExportQuickFilter | undefined,
  deliveriesByIssue: ReadonlyMap<string, { status: string; destinationId: string | null }[]> | undefined,
): boolean {
  switch (quickFilter) {
    case undefined:
    case "all":
      return true;
    case "replay":
      return Boolean(row.sessionKey);
    case "video":
      return Boolean(row.videoKey);
    case "errors":
      return (row.metadata.consoleErrors?.length ?? 0) > 0;
    case "crash":
      return Boolean(row.crash && row.crashKey);
    case "failed_delivery": {
      const deliveries = deliveriesByIssue?.get(row.id) ?? [];
      return deliveries.some((d) => d.status === "failed" && d.destinationId !== null);
    }
  }
}

function compareExportRows(a: IssueRecord, b: IssueRecord, sort: "newest" | "priority"): number {
  if (sort === "priority") {
    const diff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
    if (diff !== 0) return diff;
  }
  const timeDiff = b.createdAt.getTime() - a.createdAt.getTime();
  if (timeDiff !== 0) return timeDiff;
  return b.id.localeCompare(a.id);
}

function presentProject(row: ProjectRecord, team: ProjectTeam, benefits: TeamBenefits | null) {
  const widgetBranding = benefits?.branding ?? "powered-by";
  return {
    ...toProject(row, team),
    widgetBranding,
    widgetBrand: widgetBrand(row, widgetBranding),
    historyMonths: benefits?.historyMonths,
  };
}

/** Every project in every Team the caller belongs to, leaving out Teams
 *  whose plan has lapsed: opening one would only meet the paywall. Also
 *  what the Shopify app lists (routes/shopify.ts). */
export async function listProjects(c: Context<AppEnv>, uid: string) {
  const deps = c.get("deps");
  const userTeams = await teamsOf(c, uid);
  const accessible = await cachedTeamsWithAccess(
    c,
    userTeams.map((t) => t.id),
  );
  const teams = userTeams.filter((team) => accessible.has(team.id));
  const byId = new Map(teams.map((t) => [t.id, t]));
  const benefits = getAccessCache(c).teamAccess;
  const sinceByTeam = new Map<string, number>();
  for (const team of teams) {
    const since = benefits.get(team.id)?.since;
    if (since !== undefined) sinceByTeam.set(team.id, since);
  }
  const rows = await deps.store.projects.listForTeams(
    teams.map((t) => t.id),
    sinceByTeam,
  );
  return rows.flatMap((r) => {
    const team = byId.get(r.teamId);
    if (!team) return [];
    const project = presentProject(r, { id: team.id, name: team.name, role: team.role }, benefits.get(team.id) ?? null);
    return [{ ...project, issueCount: r.issueCount, featureRequestCount: r.featureRequestCount }];
  });
}

/**
 * A new project for the signed-in caller. Into `teamId` when given. Without
 * it, into the Team the caller owns, or a new one for them when they own
 * none: their first project is how an Account comes to have a Team. Without
 * the teams module, into the one implicit Team. Otherwise the response to
 * send. Also how the Shopify app makes one.
 */
export async function createProject(
  c: Context<AppEnv>,
  input: z.infer<typeof createSchema>,
): Promise<ReturnType<typeof toProject> | Response> {
  const token = c.get("authUser").token;
  const uid = token?.sub;
  if (!uid) return c.json({ error: "Unauthorized" }, 401);
  const deps = c.get("deps");
  const { store } = deps;
  const teamId =
    input.teamId ?? (store.teams ? (await teamsOf(c, uid)).find((t) => t.role === "owner")?.id : EVERYONE_TEAM.id);
  let team: ProjectTeam;
  if (teamId || !store.teams) {
    const access = await teamAccess(c, teamId ?? EVERYONE_TEAM.id, "admin");
    if (access instanceof Response) return access;
    team = { id: access.team.id, name: access.team.name, role: access.role };
  } else {
    // Paid for by the caller's own plan or trial, not by a Team they are only in.
    if (!(await userHasAccess(deps, uid, token?.email, { ensureTrial: true }))) {
      return c.json({ error: "Subscription required", code: "subscription_required" }, 402);
    }
    const created = await store.teams.create({
      name: defaultTeamName(token?.name, token?.email),
      ownerId: uid,
    });
    team = { id: created.id, name: created.name, role: "owner" };
  }
  const row = await store.projects.create({
    teamId: team.id,
    name: input.name,
    key: generateProjectKey(),
    allowedOrigins: input.allowedOrigins ?? [],
    allowedApps: input.allowedApps ?? [],
  });
  return presentProject(row, team, await teamBenefits(c, team.id));
}

/** Where the next page starts: after the last issue of this one. */
function writeCursor({ createdAt, id }: IssueCursor): string {
  return `${createdAt.getTime().toString(36)}.${id}`;
}

function readCursor(s: string): IssueCursor | null {
  const dot = s.indexOf(".");
  const ms = Number.parseInt(s.slice(0, dot), 36);
  const id = s.slice(dot + 1);
  if (dot < 1 || !/^[0-9a-z]+$/.test(s.slice(0, dot)) || !id) return null;
  const createdAt = new Date(ms);
  return Number.isNaN(createdAt.getTime()) ? null : { createdAt, id };
}

export const projectsRoute = new Hono<AppEnv>()
  .get("/", async (c) => {
    const uid = c.get("authUser").token?.sub;
    if (!uid) return c.json({ error: "Unauthorized" }, 401);
    return c.json(await listProjects(c, uid));
  })
  .post("/", async (c) => {
    const parsed = createSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    }
    const made = await createProject(c, parsed.data);
    return made instanceof Response ? made : c.json(made, 201);
  })
  .patch("/:id", async (c) => {
    const parsed = updateSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      if (parsed.error.issues.some((issue) => issue.path[0] === "portalSlug")) {
        return c.json(
          {
            error:
              "A portal slug is 2 to 50 lowercase letters, numbers or hyphens, starting and ending with a letter or number",
            code: "portal_slug_invalid",
          },
          400,
        );
      }
      return c.json({ error: "Invalid body", issues: parsed.error.issues }, 400);
    }
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const { aiKey, ...rest } = parsed.data;
    if (
      rest.widgetBrand != null &&
      (access.benefits.branding === "powered-by" ||
        (rest.widgetBrand !== "" && access.benefits.branding !== "white-label"))
    ) {
      return c.json({ error: "Your team's plan does not include this widget branding." }, 403);
    }
    const { ai } = c.get("deps");
    if (aiKey && !ai) {
      return c.json(
        { error: "This server can't keep AI keys: set INTEGRATIONS_ENCRYPTION_KEY", code: "ai_unavailable" },
        409,
      );
    }
    const nextPortalEnabled = rest.portalEnabled ?? access.project.portalEnabled;
    const nextPortalSlug = rest.portalSlug !== undefined ? rest.portalSlug : access.project.portalSlug;
    if (nextPortalEnabled && !nextPortalSlug) {
      return c.json(
        { error: "Set a portal slug before enabling the public portal", code: "portal_slug_required" },
        400,
      );
    }
    const patch = {
      ...rest,
      ...(aiKey !== undefined && {
        aiKey: aiKey && ai ? await sealAiKey(ai.encryptionKey, access.project.id, aiKey) : null,
      }),
    };
    let row;
    try {
      row = await c.get("store").projects.update(access.project.id, patch);
    } catch (err) {
      if (err instanceof PortalSlugConflictError) {
        return c.json({ error: "That portal slug is already taken", code: "portal_slug_taken" }, 409);
      }
      throw err;
    }
    if (!row) return c.json({ error: "Not found" }, 404);
    return c.json(presentProject(row, teamOf(access), access.benefits));
  })
  .get("/:id", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    return c.json(presentProject(access.project, teamOf(access), access.benefits));
  })
  .get("/:id/install-status", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    return c.json(toInstallStatus(access.project));
  })
  .post("/:id/sample-report", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    const { store, storage } = c.get("deps");
    const token = c.get("authUser").token;
    const sampleOrigin = access.project.allowedOrigins.find((o) => !o.includes("*"));
    const sampleUrl = `${sampleOrigin ?? "https://app.example.com"}/checkout`;
    const metadata: CapturedMetadata = {
      url: sampleUrl,
      title: `Checkout - ${access.project.name}`,
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 2,
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: [
        "TypeError: Cannot read properties of undefined (reading 'discountTotal') at applyPromoCode (checkout.js:142)",
      ],
      identity: {
        name: token?.name ?? "Sample reporter",
        ...(token?.email && { email: token.email }),
      },
      fields: [{ label: "Source", value: "Sample report" }],
    };
    const issueId = crypto.randomUUID();
    // Created directly in the store without deliverIssue() so sample reports
    // never auto-dispatch to GitHub, Slack, Azure DevOps, or other integrations.
    await store.issues.create({
      id: issueId,
      projectId: access.project.id,
      kind: "bug",
      importance: null,
      text: "Sample report: Apply promo code button throws a console error on the checkout page.",
      screenshotKey: null,
      cropKey: null,
      videoKey: null,
      videoMime: null,
      videoTranscriptStatus: null,
      sessionKey: null,
      audioKey: null,
      audioMime: null,
      audioTranscriptStatus: null,
      region: null,
      metadata,
    });
    const created = await store.issues.get(issueId);
    if (!created) return c.json({ error: "Sample report could not be created" }, 500);
    return c.json(await toIssue(created, storage, undefined, access.project.sentryOrg), 201);
  })
  .delete("/:id", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    // Issues go with it, and what the store's modules keep for them; stored
    // media is orphaned for now (the Storage
    // interface has no delete yet). Its ClickUp, Asana, Zendesk, monday, Basecamp,
    // Wrike and Teamwork webhooks are removed in those tools (Zendesk's with its trigger).
    const deps = c.get("deps");
    const removeClickupWebhook = await projectWebhookRemover(deps.store, deps.integrations.clickup, access.project.id);
    const removeAsanaWebhook = await asanaWebhookRemover(
      deps.store,
      deps.integrations.asana,
      deps.options.publicUrl,
      access.project.id,
    );
    const removeZendeskWebhook = await zendeskWebhookRemover(deps.store, deps.integrations.zendesk, access.project.id);
    const removeMondayWebhook = await mondayWebhookRemover(
      deps.store,
      deps.integrations.monday,
      deps.options.publicUrl,
      access.project.id,
    );
    const removeBasecampWebhook = await basecampWebhookRemover(
      deps.store,
      deps.integrations.basecamp,
      deps.options.publicUrl,
      access.project.id,
    );
    const removeWrikeWebhook = await wrikeWebhookRemover(
      deps.store,
      deps.integrations.wrike,
      deps.options.publicUrl,
      access.project.id,
    );
    const removeTeamworkWebhook = await teamworkWebhookRemover(
      deps.store,
      deps.integrations.teamwork,
      access.project.id,
    );
    await deps.store.projects.delete(access.project.id);
    await removeClickupWebhook();
    await removeAsanaWebhook();
    await removeZendeskWebhook();
    await removeMondayWebhook();
    await removeBasecampWebhook();
    await removeWrikeWebhook();
    await removeTeamworkWebhook();
    return c.json({ ok: true });
  })
  // How many of the project's issues match the list's filters, in each status
  // (the Reports tabs) and in all: one grouped read, the same filters as
  // GET /:id/issues, so a tab's count is what it lists.
  .get("/:id/issues/counts", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    const query = issueQuerySchema.omit({ limit: true, cursor: true, view: true }).safeParse(c.req.query());
    if (!query.success) return c.json({ error: "Invalid query", issues: query.error.issues }, 400);
    const byStatus = await c
      .get("deps")
      .store.issues.countByStatus(access.project.id, { ...query.data, since: access.benefits.since });
    const total = Object.values(byStatus).reduce((sum, n) => sum + n, 0);
    return c.json({ byStatus, total } satisfies IssueCounts);
  })
  .get("/:id/issues/export.csv", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    const parsed = exportQuerySchema.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: "Invalid query", issues: parsed.error.issues }, 400);

    const { priority, filter: quickFilter, sort = "newest", ids, ...criteria } = parsed.data;
    const storeFilter = { ...criteria, since: access.benefits.since };
    const deps = c.get("deps");
    const { store, storage } = deps;
    const projectId = access.project.id;
    const filename = sanitizeCsvFilename(access.project.name);

    // Preload team member profiles once so every streamed batch resolves
    // assignees in O(1) without repeating team reads.
    const assigneeCache = new Map<string, IssueAssignee>();
    const lookedUpMissing = new Set<string>();
    if (store.teams) {
      const members = await store.teams.members(access.project.teamId);
      for (const m of members) {
        assigneeCache.set(m.userId, {
          id: m.userId,
          email: m.email,
          ...(m.name && { name: m.name }),
          ...(m.image && { image: m.image }),
        });
      }
    }

    const formatBatch = async (rows: readonly IssueRecord[]): Promise<string> => {
      if (rows.length === 0) return "";
      const rowIds = rows.map((r) => r.id);
      const unknownAssignees = [
        ...new Set(
          rows
            .map((r) => r.assigneeId)
            .filter((id): id is string => id !== null && !assigneeCache.has(id) && !lookedUpMissing.has(id)),
        ),
      ];
      const screenshotKeys = rows.flatMap((r) => {
        const key = r.screenshotKey ?? r.cropKey;
        return key ? [key] : [];
      });

      const [tagsMap, urls] = await Promise.all([
        store.collaboration ? store.collaboration.tagsForIssues(rowIds) : new Map<string, ProjectTagRecord[]>(),
        presignGetMany(storage, screenshotKeys),
        (async () => {
          if (unknownAssignees.length === 0 || !store.auth) return;
          const adapter = store.auth.adapter();
          await Promise.all(
            unknownAssignees.map(async (id) => {
              lookedUpMissing.add(id);
              const user = await adapter.getUser?.(id);
              if (user) {
                assigneeCache.set(id, {
                  id: user.id,
                  email: user.email,
                  ...(user.name && { name: user.name }),
                  ...(user.image && { image: user.image }),
                });
              }
            }),
          );
        })(),
      ]);

      return rows
        .map((row) => {
          const key = row.screenshotKey ?? row.cropKey;
          return issueToCsvRow(row, {
            assignee: row.assigneeId ? assigneeCache.get(row.assigneeId) : undefined,
            tags: tagsMap.get(row.id),
            screenshotUrl: key ? urls.get(key) : undefined,
          });
        })
        .join("");
    };

    const filterBatchQuick = async (rows: readonly IssueRecord[]): Promise<IssueRecord[]> => {
      if (!quickFilter || quickFilter === "all" || rows.length === 0) return [...rows];
      const deliveries =
        quickFilter === "failed_delivery"
          ? await deliveriesForIssues(
              store,
              rows.map((r) => r.id),
            )
          : undefined;
      return rows.filter((row) => matchesQuickFilter(row, quickFilter, deliveries));
    };

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          controller.enqueue(encoder.encode(`${CSV_BOM}${formatCsvRow(CSV_HEADERS)}`));

          if (ids) {
            const matchesBase = issueFilter(storeFilter);
            const prioritySet = priority?.length ? new Set(priority) : null;
            const collected: IssueRecord[] = [];
            for (let i = 0; i < ids.length; i += EXPORT_BATCH_SIZE) {
              const fetched = await store.issues.getMany(ids.slice(i, i + EXPORT_BATCH_SIZE));
              const inProject = fetched.filter(
                (r) =>
                  r.projectId === projectId &&
                  (storeFilter.since === undefined || r.createdAt.getTime() >= storeFilter.since) &&
                  matchesBase(r) &&
                  (!prioritySet || prioritySet.has(r.priority)),
              );
              if (inProject.length === 0) continue;
              let candidate = inProject;
              if (storeFilter.tagId && store.collaboration) {
                const tagsMap = await store.collaboration.tagsForIssues(candidate.map((r) => r.id));
                candidate = candidate.filter((r) => (tagsMap.get(r.id) ?? []).some((t) => t.id === storeFilter.tagId));
              }
              if (storeFilter.unresolved && store.collaboration) {
                const counts = await store.collaboration.unresolvedThreadCounts(candidate.map((r) => r.id));
                candidate = candidate.filter((r) => (counts.get(r.id) ?? 0) > 0);
              }
              collected.push(...(await filterBatchQuick(candidate)));
            }
            collected.sort((a, b) => compareExportRows(a, b, sort));
            for (let i = 0; i < collected.length; i += EXPORT_BATCH_SIZE) {
              const chunk = await formatBatch(collected.slice(i, i + EXPORT_BATCH_SIZE));
              if (chunk) controller.enqueue(encoder.encode(chunk));
            }
            controller.close();
            return;
          }

          const streamCursorScan = async (prioritySet: ReadonlySet<IssuePriority> | null) => {
            let after: IssueCursor | undefined;
            for (;;) {
              const batch = await store.issues.listForProject(projectId, {
                ...storeFilter,
                limit: EXPORT_BATCH_SIZE,
                ...(after && { after }),
              });
              if (batch.length === 0) break;
              const last = batch.at(-1);
              const priorityMatched = prioritySet ? batch.filter((r) => prioritySet.has(r.priority)) : batch;
              const matched = await filterBatchQuick(priorityMatched);
              if (matched.length > 0) {
                const chunk = await formatBatch(matched);
                if (chunk) controller.enqueue(encoder.encode(chunk));
              }
              if (batch.length < EXPORT_BATCH_SIZE || !last) break;
              after = { createdAt: last.createdAt, id: last.id };
            }
          };

          if (sort === "priority") {
            const buckets = priority?.length ? PRIORITY_ORDER.filter((p) => priority.includes(p)) : PRIORITY_ORDER;
            for (const bucket of buckets) {
              await streamCursorScan(new Set([bucket]));
            }
          } else {
            await streamCursorScan(priority?.length ? new Set(priority) : null);
          }

          controller.close();
        } catch (err) {
          controller.error(err);
        }
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  })
  .get("/:id/issues", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    const query = issueQuerySchema.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "Invalid query", issues: query.error.issues }, 400);
    const { limit, cursor, view, ...criteria } = query.data;
    const filter = { ...criteria, since: access.benefits.since };
    const { store } = c.get("deps");
    // The store filters and stops at the limit, so a page of a long history
    // never reads the rest of it; counting is a second, narrower read. One
    // more than the page says whether another follows. Start independent reads
    // (the page, total count on the first page, and bounded open similarity
    // candidates when the filter can include open statuses) concurrently.
    const projectId = access.project.id;
    const pageOpts = {
      ...filter,
      ...(limit !== undefined && { limit: limit + 1 }),
      ...(cursor && { after: cursor }),
    };
    const isSummary = view === "summary";
    const shouldCount = !cursor && limit !== undefined;
    // Merged reports are closed and never part of the similarity pool.
    const mayIncludeOpen =
      !filter.duplicateOf && (!filter.status?.length || filter.status.some((s) => OPEN_STATUSES.includes(s)));

    const [summaryRead, fullRead, counted, candidates] = await Promise.all([
      isSummary ? store.issues.listSummariesForProject(projectId, pageOpts) : null,
      isSummary ? null : store.issues.listForProject(projectId, pageOpts),
      shouldCount ? store.issues.countForProject(projectId, filter) : null,
      mayIncludeOpen
        ? store.issues.listSimilarityCandidates(projectId, {
            since: filter.since,
            status: OPEN_STATUSES,
            limit: CANDIDATE_LIMIT,
          })
        : [],
    ]);

    const read = summaryRead ?? fullRead ?? [];
    const more = limit !== undefined && read.length > limit;
    const summaryRows = summaryRead ? (more ? summaryRead.slice(0, limit) : summaryRead) : null;
    const fullRows = fullRead ? (more ? fullRead.slice(0, limit) : fullRead) : null;
    const rows = summaryRows ?? fullRows ?? [];
    const last = rows.at(-1);
    if (more && last) c.header("X-Next-Cursor", writeCursor(last));
    if (!cursor) {
      // The count is a read of its own, so a report written in between could
      // put it below the page; never claim fewer than were returned.
      const total = more && counted !== null ? Math.max(rows.length, counted) : rows.length;
      c.header("X-Total-Count", String(total));
    }

    const rowIds = rows.map((r) => r.id);
    const [deliveriesByIssue, merged] = await Promise.all([
      deliveriesForIssues(store, rowIds),
      (async () => {
        const counts = new Map<string, number>();
        if (filter.duplicateOf || rowIds.length === 0) return counts;
        const chunks: string[][] = [];
        for (let i = 0; i < rowIds.length; i += MERGED_COUNT_CHUNK) {
          chunks.push(rowIds.slice(i, i + MERGED_COUNT_CHUNK));
        }
        const results = await Promise.all(chunks.map((ids) => store.issues.mergedCounts(projectId, ids, filter.since)));
        for (const map of results) {
          for (const [id, n] of map) counts.set(id, n);
        }
        return counts;
      })(),
    ]);

    // How many open reports look like each open one listed, among the
    // project's newest open reports, and only for those: compared in memory
    // using the projected similarity candidates so summary rows never need
    // embeddings, transcripts, or full console logs.
    const statusById = new Map(rows.map((r) => [r.id, r.status]));
    const openInPage = candidates.flatMap((candidate) => {
      const status = statusById.get(candidate.id);
      return status !== undefined ? [{ ...candidate, status }] : [];
    });
    const similar = openInPage.length > 0 ? similarCounts(openInPage, candidates) : new Map<string, number>();

    if (summaryRows) {
      return c.json(
        await enrichIssueSummaries(c.get("deps"), summaryRows, {
          deliveriesByIssue,
          limitedHistory: filter.since !== undefined,
          similarByIssue: similar,
          mergedByIssue: merged,
          teamIds: [access.project.teamId],
        }),
      );
    }
    const org = access.project.sentryOrg;
    const listRows = fullRows ?? [];
    return c.json(
      await enrichIssues(c.get("deps"), listRows, {
        deliveriesByIssue,
        limitedHistory: filter.since !== undefined,
        sentryOrgByIssue: new Map(listRows.map((r) => [r.id, org])),
        similarByIssue: similar,
        mergedByIssue: merged,
        teamIds: [access.project.teamId],
      }),
    );
  });

function teamOf({ team, role }: TeamAccess): ProjectTeam {
  return { id: team.id, name: team.name, role };
}
