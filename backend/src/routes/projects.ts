import {
  ISSUE_KINDS,
  ISSUE_PRIORITIES,
  ISSUE_STATUSES,
  type CapturedMetadata,
  type IssueCounts,
  type ProjectAnalytics,
  type ProjectTeam,
} from "@tellfix/shared";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

import { prepareProjectWebhookRemovers } from "../integrations/webhook-cleanup-registry.ts";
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
import { csvDisposition } from "../lib/csv.ts";
import { readCursor, writeCursor } from "../lib/cursor.ts";
import { sealAiKey } from "../lib/embeddings.ts";
import { isValidEmail, MAX_TEAM_ALERT_EMAILS } from "../lib/email-validation.ts";
import { toInstallStatus } from "../lib/install-status.ts";
import { exportById, exportMatching, streamExport } from "../lib/issue-export.ts";
import { priorityRank } from "../lib/issue-search.ts";
import { isValidAllowedOrigin } from "../lib/origins.ts";
import { LOGO_MAX_BYTES, validateAndSanitizeLogo } from "../lib/logo.ts";
import { generateProjectKey } from "../lib/projectKey.ts";
import { publicFileUrl } from "../lib/public-files.ts";
import { SENTRY_ORG_SLUG } from "@tellfix/cli/src/sentry.ts";
import { toIssue, toProject } from "../lib/serialize.ts";
import { CANDIDATE_LIMIT, OPEN_STATUSES, similarCounts } from "../lib/similarity.ts";
import { widgetTargetingSchema } from "../lib/targeting.ts";
import { defaultTeamName } from "../lib/teams.ts";
import { untilBodyEnds } from "../runtime/background.ts";
import { PORTAL_SLUG_PATTERN, PortalSlugConflictError } from "../store/portal-slug.ts";
import type { ProjectRecord } from "../store/types.ts";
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

/** Caps on project-configured custom widget form fields. */
export const WIDGET_FORM_FIELD_LIMITS = {
  count: 10,
  id: 64,
  label: 60,
  placeholder: 120,
  options: 20,
  option: 100,
} as const;

const widgetFormFieldSchema = z
  .object({
    id: z.string().trim().min(1).max(WIDGET_FORM_FIELD_LIMITS.id),
    label: z.string().trim().min(1).max(WIDGET_FORM_FIELD_LIMITS.label),
    type: z.enum(["select", "text", "textarea", "checkbox"]),
    placeholder: z.string().trim().max(WIDGET_FORM_FIELD_LIMITS.placeholder).optional(),
    options: z
      .array(z.string().trim().min(1).max(WIDGET_FORM_FIELD_LIMITS.option))
      .max(WIDGET_FORM_FIELD_LIMITS.options)
      .optional(),
    required: z.boolean(),
    appliesTo: z.enum(["bug", "feature", "both"]),
  })
  .superRefine((field, ctx) => {
    if (field.type === "select" && (!field.options || field.options.length === 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: "dropdown fields require at least one option",
      });
    }
  })
  .transform((field) => {
    const placeholder = field.type === "text" || field.type === "textarea" ? field.placeholder || undefined : undefined;
    const options = field.type === "select" && field.options ? [...new Set(field.options)] : undefined;
    return {
      id: field.id,
      label: field.label,
      type: field.type,
      ...(placeholder !== undefined && { placeholder }),
      ...(options !== undefined && { options }),
      required: field.required,
      appliesTo: field.appliesTo,
    };
  });

const widgetFormFieldsSchema = z
  .array(widgetFormFieldSchema)
  .max(WIDGET_FORM_FIELD_LIMITS.count)
  .superRefine((fields, ctx) => {
    const seen = new Set<string>();
    for (let i = 0; i < fields.length; i++) {
      const id = fields[i]?.id;
      if (id && seen.has(id)) {
        ctx.addIssue({
          code: "custom",
          path: [i, "id"],
          message: "field ids must be unique",
        });
      }
      if (id) seen.add(id);
    }
    // A report's fields reach webhooks as an object by label: two alike on one
    // form would leave only the last answer.
    fields.forEach((field, i) => {
      const twin = fields
        .slice(0, i)
        .some(
          (other) =>
            other.label.toLowerCase() === field.label.toLowerCase() &&
            (other.appliesTo === "both" || field.appliesTo === "both" || other.appliesTo === field.appliesTo),
        );
      if (twin) {
        ctx.addIssue({ code: "custom", path: [i, "label"], message: "labels must be unique on each form" });
      }
    });
  });

const WIDGET_LOCALE_SETTINGS = ["auto", "en", "es", "fr", "de", "pt", "ja", "nl", "it"] as const;

const copyOverrideField = (max: number) =>
  z
    .string()
    .max(max)
    .nullable()
    .transform((v) => {
      if (v === null) return undefined;
      const cleaned = v.replace(/[\r\n\t]+/g, " ").trim();
      return cleaned.length > 0 ? cleaned : undefined;
    })
    .optional();

const widgetCopySchema = z
  .object({
    panelTitle: copyOverrideField(60),
    screenshotLabel: copyOverrideField(40),
    submitLabel: copyOverrideField(30),
    confirmationMessage: copyOverrideField(120),
  })
  .strict()
  .transform((obj) => {
    const out: Partial<Record<"panelTitle" | "screenshotLabel" | "submitLabel" | "confirmationMessage", string>> = {};
    if (obj.panelTitle) out.panelTitle = obj.panelTitle;
    if (obj.screenshotLabel) out.screenshotLabel = obj.screenshotLabel;
    if (obj.submitLabel) out.submitLabel = obj.submitLabel;
    if (obj.confirmationMessage) out.confirmationMessage = obj.confirmationMessage;
    return out;
  });

const updateSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    allowedOrigins: z.array(origin).max(20).optional(),
    allowedApps: z.array(appId).max(20).optional(),
    widgetTargeting: widgetTargetingSchema.optional(),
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
    widgetFormFields: widgetFormFieldsSchema.optional(),
    widgetBrand: z.string().trim().max(60).nullable().optional(),
    widgetLocale: z.enum(WIDGET_LOCALE_SETTINGS).optional(),
    widgetCopy: widgetCopySchema.optional(),
    /** 6-digit #RRGGBB accent color; blank or null resets to default monochrome. */
    widgetColor: z
      .union([
        z
          .string()
          .trim()
          .regex(/^#[0-9A-Fa-f]{6}$/, "must be a 6-digit hex color like #4F46E5")
          .transform((v) => v.toUpperCase()),
        z
          .string()
          .trim()
          .length(0)
          .transform(() => null),
        z.null(),
      ])
      .optional(),
    widgetLauncherStyle: z.enum(["circle", "pill", "tab"]).optional(),
    /** Custom launcher text (max 24 chars); blank or null resets to default. */
    widgetLauncherLabel: z
      .string()
      .max(24)
      .nullable()
      .transform((v) => v?.trim() || null)
      .optional(),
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
    portalAllowSubmissions: z.boolean().optional(),
    portalAllowComments: z.boolean().optional(),
  })
  .refine(
    (b) =>
      b.name !== undefined ||
      b.allowedOrigins !== undefined ||
      b.allowedApps !== undefined ||
      b.widgetTargeting !== undefined ||
      b.sentryOrg !== undefined ||
      b.aiKey !== undefined ||
      b.emailCapture !== undefined ||
      b.nameCapture !== undefined ||
      b.widgetFormFields !== undefined ||
      b.widgetBrand !== undefined ||
      b.widgetLocale !== undefined ||
      b.widgetCopy !== undefined ||
      b.widgetColor !== undefined ||
      b.widgetLauncherStyle !== undefined ||
      b.widgetLauncherLabel !== undefined ||
      b.sendReceiptEmail !== undefined ||
      b.sendResolutionEmail !== undefined ||
      b.replyToEmail !== undefined ||
      b.showFixedNotice !== undefined ||
      b.resolutionMessage !== undefined ||
      b.teamAlertEmails !== undefined ||
      b.portalEnabled !== undefined ||
      b.portalSlug !== undefined ||
      b.portalShowDeclined !== undefined ||
      b.portalAllowSubmissions !== undefined ||
      b.portalAllowComments !== undefined,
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

const issueBaseQuerySchema = z.object({
  status: z
    .string()
    .transform((s) => s.split(",").filter(Boolean))
    .pipe(z.array(z.enum(ISSUE_STATUSES)))
    .optional(),
  priority: z
    .string()
    .transform((s) => s.split(",").filter(Boolean))
    .pipe(z.array(z.enum(ISSUE_PRIORITIES)))
    .optional(),
  filter: z.enum(["replay", "video", "errors", "crash", "failed_delivery"]).optional(),
  sort: z.enum(["newest", "priority"]).optional(),
  kind: z.enum(ISSUE_KINDS).optional(),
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
  /** `unattached=true`: only requests not attached to any feature (`featureId === null`). */
  unattached: z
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

const issueCountsQuerySchema = issueBaseQuerySchema.omit({ limit: true, cursor: true, view: true, sort: true });

const analyticsQuerySchema = z.object({
  range: z.enum(["7d", "14d", "30d", "3m", "6m", "12m"]).default("30d"),
  kind: z.enum(["bug", "feature"]).optional(),
});

const exportQuerySchema = issueBaseQuerySchema.omit({ limit: true, cursor: true, view: true });

/** Most reports one export takes by id. */
const EXPORT_IDS_MAX = 10_000;

const exportByIdSchema = z.object({ ids: z.array(z.string().min(1).max(200)).min(1).max(EXPORT_IDS_MAX) });

const issueQuerySchema = issueBaseQuerySchema.superRefine((data, ctx) => {
  if (!data.cursor) return;
  const sort = data.sort ?? "newest";
  if (sort === "priority" && data.cursor.priorityRank === undefined) {
    ctx.addIssue({ code: "custom", path: ["cursor"], message: "cursor does not match sort=priority" });
  } else if (sort === "newest" && data.cursor.priorityRank !== undefined) {
    ctx.addIssue({ code: "custom", path: ["cursor"], message: "cursor does not match sort=newest" });
  }
});

function presentProject(c: Context<AppEnv>, row: ProjectRecord, team: ProjectTeam, benefits: TeamBenefits | null) {
  const widgetBranding = benefits?.branding ?? "powered-by";
  const logoUrl = row.widgetLogoKey ? publicFileUrl(c.get("deps").options, row.widgetLogoKey) : null;
  return {
    ...toProject(row, team, logoUrl),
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
    const project = presentProject(
      c,
      r,
      { id: team.id, name: team.name, role: team.role },
      benefits.get(team.id) ?? null,
    );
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
  return presentProject(c, row, team, await teamBenefits(c, team.id));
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
    return c.json(presentProject(c, row, teamOf(access), access.benefits));
  })
  .post(
    "/:id/logo",
    bodyLimit({
      maxSize: LOGO_MAX_BYTES + 16 * 1024,
      onError: (c) => c.json({ error: "Logo must be 256 KB or smaller." }, 413),
    }),
    async (c) => {
      const access = await projectAccess(c, c.req.param("id"), "admin");
      if (access instanceof Response) return access;

      const contentType = c.req.header("content-type") ?? "";
      let bytes: Uint8Array;
      let declaredMime: string | undefined;

      if (contentType.toLowerCase().includes("multipart/form-data")) {
        const form = await c.req.formData().catch(() => null);
        const file = form?.get("file");
        if (!(file instanceof File)) {
          return c.json({ error: "Missing logo file." }, 400);
        }
        bytes = new Uint8Array(await file.arrayBuffer());
        declaredMime = file.type;
      } else {
        bytes = new Uint8Array(await c.req.arrayBuffer());
        declaredMime = contentType;
      }

      const checked = validateAndSanitizeLogo(bytes, declaredMime);
      if (!checked.ok) {
        return c.json({ error: checked.error }, 400);
      }

      const { storage, store } = c.get("deps");
      const key = `${access.project.id}/brand/${crypto.randomUUID()}.${checked.logo.ext}`;
      await storage.put(key, checked.logo.bytes, checked.logo.mime);

      let row: ProjectRecord | null;
      try {
        row = await store.projects.update(access.project.id, { widgetLogoKey: key });
      } catch (err) {
        await storage.delete?.([key]).catch(() => undefined);
        throw err;
      }
      if (!row) {
        await storage.delete?.([key]).catch(() => undefined);
        return c.json({ error: "Not found" }, 404);
      }

      const oldKey = access.project.widgetLogoKey;
      if (oldKey && oldKey !== key && storage.delete) {
        await storage.delete([oldKey]).catch((err: unknown) => {
          console.error(`[projects] removing previous logo ${oldKey} failed:`, err);
        });
      }

      return c.json(presentProject(c, row, teamOf(access), access.benefits));
    },
  )
  .delete("/:id/logo", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "admin");
    if (access instanceof Response) return access;
    const { storage, store } = c.get("deps");
    const oldKey = access.project.widgetLogoKey;
    const row = await store.projects.update(access.project.id, { widgetLogoKey: null });
    if (!row) return c.json({ error: "Not found" }, 404);
    if (oldKey && storage.delete) {
      await storage.delete([oldKey]).catch((err: unknown) => {
        console.error(`[projects] removing logo ${oldKey} failed:`, err);
      });
    }
    return c.json(presentProject(c, row, teamOf(access), access.benefits));
  })
  .get("/:id", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    return c.json(presentProject(c, access.project, teamOf(access), access.benefits));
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
    const removeWebhooks = await prepareProjectWebhookRemovers(deps, access.project.id);
    await deps.store.projects.delete(access.project.id);
    if (access.project.widgetLogoKey && deps.storage.delete) {
      await deps.storage.delete([access.project.widgetLogoKey]).catch((err: unknown) => {
        console.error(`[projects] removing project logo ${access.project.widgetLogoKey} failed:`, err);
      });
    }
    await removeWebhooks();
    return c.json({ ok: true });
  })
  // How many of the project's issues match the list's filters, in each status
  // (the Reports tabs) and in all: one grouped read, the same filters as
  // GET /:id/issues, so a tab's count is what it lists.
  .get("/:id/issues/counts", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    const query = issueCountsQuerySchema.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "Invalid query", issues: query.error.issues }, 400);
    const { unattached, ...rest } = query.data;
    const filter = { ...rest, ...(unattached ? { featureId: null } : {}), since: access.benefits.since };
    const byStatus = await c.get("deps").store.issues.countByStatus(access.project.id, filter);
    const total = Object.values(byStatus).reduce((sum, n) => sum + n, 0);
    return c.json({ byStatus, total } satisfies IssueCounts);
  })
  // On-demand feedback analytics rollups for the project, clamped to the
  // team's plan retention window (`access.benefits.since`).
  .get("/:id/analytics", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    const query = analyticsQuerySchema.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "Invalid query", issues: query.error.issues }, 400);
    const { store } = c.get("deps");
    const analytics = await store.issues.getAnalytics(access.project.id, {
      range: query.data.range,
      kind: query.data.kind,
      since: access.benefits.since,
    });
    if (store.teams && analytics.breakdowns.byAssignee.some((entry) => entry.assigneeId !== null)) {
      const members = await store.teams.members(access.project.teamId);
      const memberById = new Map(members.map((m) => [m.userId, m]));
      for (const entry of analytics.breakdowns.byAssignee) {
        if (!entry.assigneeId) continue;
        const member = memberById.get(entry.assigneeId);
        if (member) {
          entry.name = member.name;
          entry.email = member.email;
        }
      }
    }
    return c.json(analytics satisfies ProjectAnalytics);
  })
  // Every report the list's filters match, in its order, as a CSV file.
  .get("/:id/issues/export.csv", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    const query = exportQuerySchema.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "Invalid query", issues: query.error.issues }, 400);
    const { unattached, ...rest } = query.data;
    const filter = { ...rest, ...(unattached ? { featureId: null } : {}), since: access.benefits.since };
    const rows = exportMatching(c.get("deps").store, access.project.id, filter);
    return csvResponse(c, access.project, rows);
  })
  // The reports picked, in the order given: in a body, as a URL holds only a
  // few hundred ids.
  .post("/:id/issues/export.csv", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    const body = exportByIdSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: "Invalid body", issues: body.error.issues }, 400);
    const rows = exportById(c.get("deps").store, access.project.id, body.data.ids, access.benefits.since);
    return csvResponse(c, access.project, rows);
  })
  .get("/:id/issues", async (c) => {
    const access = await projectAccess(c, c.req.param("id"), "member");
    if (access instanceof Response) return access;
    const query = issueQuerySchema.safeParse(c.req.query());
    if (!query.success) return c.json({ error: "Invalid query", issues: query.error.issues }, 400);
    const { limit, cursor, view, sort, unattached, ...criteria } = query.data;
    const filter = { ...criteria, ...(unattached ? { featureId: null } : {}), since: access.benefits.since };
    const { store } = c.get("deps");
    // The store filters and stops at the limit, so a page of a long history
    // never reads the rest of it; counting is a second, narrower read. One
    // more than the page says whether another follows. Start independent reads
    // (the page, total count on the first page, and bounded open similarity
    // candidates when the filter can include open statuses) concurrently.
    const projectId = access.project.id;
    const pageOpts = {
      ...filter,
      ...(sort && { sort }),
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
    if (more && last) {
      c.header(
        "X-Next-Cursor",
        writeCursor(
          sort === "priority"
            ? { createdAt: last.createdAt, id: last.id, priorityRank: priorityRank(last.priority) }
            : last,
        ),
      );
    }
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

async function csvResponse(c: Context<AppEnv>, project: ProjectRecord, rows: ReturnType<typeof exportMatching>) {
  const stream = await streamExport(c, project, rows);
  if (!stream) {
    return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  }
  const headers = {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": csvDisposition(project.name),
    "Cache-Control": "no-store",
  };
  return untilBodyEnds(c, new Response(stream, { headers }));
}
