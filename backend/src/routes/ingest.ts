import { Hono, type Context, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { cors } from "hono/cors";
import { HTTPException } from "hono/http-exception";
import {
  crashSummary,
  detectRasterImageMime,
  maxIngestBodyBytes,
  parseIngest,
  type IngestResult,
  type RasterImageMime,
} from "@tellfix/server";
import type {
  CapturedMetadata,
  FixedReportsAnswer,
  ProjectKey,
  Region,
  StoredAttachment,
  WidgetAccess,
} from "@tellfix/shared";
import { z } from "zod";

import { deliverIssue } from "../integrations/dispatch.ts";
import {
  claimTranscriptionSlot,
  recordBillableReport,
  releaseTranscriptionSlot,
  type TranscriptionSlot,
} from "../lib/billing.ts";
import { teamBenefits, widgetBrand, inHistory } from "../lib/access.ts";
import { cropRegion } from "../lib/crop.ts";
import { embedIssue } from "../lib/embeddings.ts";
import { recordProjectInstallSignal } from "../lib/install-status.ts";
import { sendIngestEmails } from "../lib/lifecycle-emails.ts";
import { isOriginAllowed } from "../lib/origins.ts";
import { publicFileUrl } from "../lib/public-files.ts";
import { checkRateLimit, clientIp, createRateLimit, type RateCheck } from "../lib/rate-limit.ts";
import { checkReview, reportReviewLink, stripReviewToken, touchLink, widgetAccess } from "../lib/review-links.ts";
import { evaluateTriageRules, type TriageEvaluationResult } from "../lib/triage-rules.ts";
import { runInBackground } from "../runtime/background.ts";
import type { Storage } from "../storage/types.ts";
import {
  IDEMPOTENCY_WINDOW_MS,
  type IdempotencyKey,
  type NewIssue,
  type ProjectRecord,
  type Store,
} from "../store/types.ts";
import type { Transcriber } from "../transcription/index.ts";
import type { AppEnv } from "../types.ts";

async function resolveIngestTriage(
  store: Store,
  project: ProjectRecord,
  kind: "bug" | "feature",
  metadata: CapturedMetadata,
  issueId: string,
): Promise<{ result: TriageEvaluationResult | null; assigneeId: string | undefined; tagIds: string[] }> {
  if (!store.triage) return { result: null, assigneeId: undefined, tagIds: [] };
  try {
    const rules = await store.triage.listRules(project.id);
    if (!rules.some((r) => r.enabled)) return { result: null, assigneeId: undefined, tagIds: [] };
    const evaluated = evaluateTriageRules(rules, { kind, metadata });
    if (evaluated.matchedRuleIds.length === 0) return { result: null, assigneeId: undefined, tagIds: [] };

    let assigneeId: string | undefined;
    if (evaluated.assigneeId) {
      let valid = true;
      if (store.teams) valid = (await store.teams.membership(project.teamId, evaluated.assigneeId)) !== null;
      else if (store.auth) valid = (await store.auth.adapter().getUser?.(evaluated.assigneeId)) != null;
      if (valid) assigneeId = evaluated.assigneeId;
    }

    let tagIds: string[] = [];
    if (evaluated.tagIds.length > 0 && store.collaboration) {
      const existingTags = await store.collaboration.listTags(project.id);
      const validIds = new Set(existingTags.map((t) => t.id));
      tagIds = evaluated.tagIds.filter((id) => validIds.has(id));
    }

    return { result: evaluated, assigneeId, tagIds };
  } catch (err) {
    console.error(`[ingest] triage rule evaluation failed for ${issueId}:`, err);
    return { result: null, assigneeId: undefined, tagIds: [] };
  }
}

const SCREENSHOT_EXT: Record<RasterImageMime, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
};

const AUDIO_EXT: Record<string, string> = {
  "audio/webm": "webm",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/wave": "wav",
  "audio/x-wav": "wav",
};

function normalizeMime(mime: string): string {
  return mime.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

/** Detect common audio container formats from their leading magic bytes so
 *  mislabeled uploads (e.g. Safari MP4 bytes sent as audio/webm) still store
 *  with the right extension and Content-Type. */
function sniffAudioMime(bytes: Uint8Array): string | null {
  // ISO BMFF (MP4 / M4A): "ftyp" at bytes 4..7
  if (bytes.length >= 8 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    return "audio/mp4";
  }
  // EBML (WebM / Matroska): 1A 45 DF A3
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return "audio/webm";
  }
  // Ogg: "OggS"
  if (bytes.length >= 4 && bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
    return "audio/ogg";
  }
  // WAV: "RIFF" at 0..3 and "WAVE" at 8..11
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    return "audio/wav";
  }
  return null;
}

const VIDEO_EXT: Record<string, string> = {
  "video/webm": "webm",
  "video/mp4": "mp4",
};

/** The longest Idempotency-Key taken: a UUID is 36. */
const IDEMPOTENCY_KEY_MAX = 255;

/** The header's key, null without one, or the 400 for one that isn't
 *  printable ASCII of a sane length. */
function idempotencyKey(header: string | undefined): string | null | Response {
  if (header === undefined) return null;
  const key = header.trim();
  if (key.length === 0 || key.length > IDEMPOTENCY_KEY_MAX || !/^[!-~]+$/.test(key)) {
    return Response.json(
      { error: `Idempotency-Key must be 1-${IDEMPOTENCY_KEY_MAX} printable ASCII characters` },
      { status: 400 },
    );
  }
  return key;
}

export const ingest = new Hono<AppEnv>();

// Public: called cross-origin from arbitrary customer sites, no cookies. The
// per-project origin allowlist is enforced in the handler (not via CORS).
// Retry-After is exposed so the widget can say when to try again after a 429.
ingest.use("*", cors({ origin: (origin) => origin ?? "*", credentials: false, exposeHeaders: ["Retry-After"] }));

const accessSchema = z.object({
  projectKey: z.string().max(200),
  reviewToken: z.string().max(200).optional(),
});

/** Whether `origin` may send to the project: any, when the project lists none;
 *  a request with no Origin (curl) too. */
function originAllowed(project: ProjectRecord, origin: string | undefined): boolean {
  return !origin || project.allowedOrigins.length === 0 || isOriginAllowed(origin, project.allowedOrigins);
}

/** Who a report through a review link is from. A reporter the host app
 *  identified (by id or name) stays as it said, with the link's email only
 *  filling a gap. Otherwise the link names them, and its email (the one the
 *  team made the link for) wins over one typed into the widget. Every other
 *  field the host sent, such as a phone, is kept. */
function reviewIdentity(
  identity: CapturedMetadata["identity"],
  link: { name: string; email: string | null },
): NonNullable<CapturedMetadata["identity"]> {
  const own = identity ?? {};
  const ownEmail = own.email?.trim();
  if (hasHostIdentity(own)) {
    return { ...own, ...(!ownEmail && link.email && { email: link.email }) };
  }
  const email = link.email ?? ownEmail;
  return { ...own, name: link.name, ...(email && { email }) };
}

/** Whether the host app identified the reporter (id or name, not just a
 *  widget-captured email). */
function hasHostIdentity(identity: CapturedMetadata["identity"]): boolean {
  if (!identity) return false;
  return (
    (typeof identity.id === "string" && identity.id.trim() !== "") ||
    (typeof identity.name === "string" && identity.name.trim() !== "")
  );
}

/** Access checks one address may make a minute, per instance: a speed bump
 *  in memory, since every page view asks once and counting each in the
 *  database would cost a write per page view. Well above what one office
 *  behind one address loads; a widget that is turned away shows anyway. */
export const ACCESS_PER_IP_PER_MINUTE = 300;
const accessLimit = createRateLimit(ACCESS_PER_IP_PER_MINUTE, 60_000);

// Asked by the widget as it loads: should it show on this page view, and does
// the review link it came with still work. The body is JSON sent as
// text/plain, so the browser sends it without a preflight. Never cached: a
// revoked link, or a project turned link-only, shows on the next page load.
ingest.post(
  "/access",
  // The question is a project key and a token: a few hundred bytes.
  bodyLimit({ maxSize: 4096, onError: (c) => c.json({ error: "Body too large" }, 413) }),
  async (c) => {
    c.header("Cache-Control", "no-store");
    // No known IP (no proxy header) is everyone at once: it skips the limit.
    const ip = clientIp(c);
    if (ip !== "unknown" && accessLimit.limited(ip, Date.now())) {
      c.header("Retry-After", "60");
      return c.json({ error: "Too many requests" }, 429);
    }
    const raw: unknown = await c.req
      .text()
      .then(JSON.parse)
      .catch(() => null);
    const parsed = accessSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: "Invalid body" }, 400);
    const { store } = c.get("deps");
    const project = parsed.data.projectKey.startsWith("pk_")
      ? await store.projects.getByKey(parsed.data.projectKey as ProjectKey)
      : null;
    if (!project) return c.json({ error: "Unknown project key" }, 401);
    const now = new Date();
    const originHeader = c.req.header("origin");
    // Kept for the dashboard's "Verify install" panel, at most once a minute
    // per project and outcome, and after the response: never on the page's
    // load path.
    const allowed = originAllowed(project, originHeader);
    runInBackground(
      c,
      recordProjectInstallSignal(store, project, originHeader, allowed ? "ok" : "origin_blocked", now),
    );
    if (!allowed) return c.json({ error: "Origin not allowed" }, 403);

    const review = await checkReview(store, project, parsed.data.reviewToken, now);
    if (review.link) await touchLink(store, review.link, now);
    // Default attribution needs no additional reads on the page-load path.
    const brand =
      project.widgetBrand == null
        ? null
        : widgetBrand(project, (await teamBenefits(c, project.teamId))?.branding ?? "powered-by");
    const locale = project.widgetLocale && project.widgetLocale !== "en" ? project.widgetLocale : undefined;
    const copy = project.widgetCopy && Object.keys(project.widgetCopy).length > 0 ? project.widgetCopy : undefined;
    const widgetLogoUrl = project.widgetLogoKey
      ? publicFileUrl(c.get("deps").options, project.widgetLogoKey)
      : undefined;
    return c.json<WidgetAccess>({
      ...widgetAccess(review, project.emailCapture, project.nameCapture, project.widgetFormFields),
      ...(brand !== null && { widgetBrand: brand }),
      ...(locale && { widgetLocale: locale }),
      ...(copy && { widgetCopy: copy }),
      ...(project.widgetTargeting && { targeting: project.widgetTargeting }),
      ...(project.widgetColor && { widgetColor: project.widgetColor }),
      ...(project.widgetLauncherStyle &&
        project.widgetLauncherStyle !== "circle" && { widgetLauncherStyle: project.widgetLauncherStyle }),
      ...(project.widgetLauncherLabel && { widgetLauncherLabel: project.widgetLauncherLabel }),
      ...(widgetLogoUrl && { widgetLogoUrl }),
    });
  },
);

/** The most report ids one fixed check asks about; the widget keeps no more. */
const FIXED_QUERY_MAX = 20;

const fixedSchema = z.object({
  projectKey: z.string().max(200),
  ids: z.array(z.string().min(1).max(100)).max(FIXED_QUERY_MAX),
});

const fixedLimit = createRateLimit(ACCESS_PER_IP_PER_MINUTE, 60_000);

/**
 * The widget, on load, asking which of the bug reports its browser sent have
 * been fixed since, for its "Fixed since you reported it" notice. It asks by
 * the ids `/ingest` answered with, which only that browser has, and hears
 * nothing but which of them are resolved: never a report's contents, and
 * nothing at all unless the project shows the notice. JSON sent as
 * text/plain, as `/access` is, so there is no preflight.
 */
ingest.post(
  "/fixed",
  // The question is a project key and at most twenty ids.
  bodyLimit({ maxSize: 8192, onError: (c) => c.json({ error: "Body too large" }, 413) }),
  async (c) => {
    c.header("Cache-Control", "no-store");
    const ip = clientIp(c);
    if (ip !== "unknown" && fixedLimit.limited(ip, Date.now())) {
      c.header("Retry-After", "60");
      return c.json({ error: "Too many requests" }, 429);
    }
    const raw: unknown = await c.req
      .text()
      .then(JSON.parse)
      .catch(() => null);
    const parsed = fixedSchema.safeParse(raw);
    if (!parsed.success) return c.json({ error: "Invalid body" }, 400);
    const { store } = c.get("deps");
    const project = parsed.data.projectKey.startsWith("pk_")
      ? await store.projects.getByKey(parsed.data.projectKey as ProjectKey)
      : null;
    if (!project) return c.json({ error: "Unknown project key" }, 401);
    if (!originAllowed(project, c.req.header("origin"))) return c.json({ error: "Origin not allowed" }, 403);

    const ids = [...new Set(parsed.data.ids)];
    // Off: the browser can stop asking about these, rather than ask on
    // every page view for good. The notice follows reports sent while it is on.
    if (!project.showFixedNotice) return c.json<FixedReportsAnswer>({ fixed: [], forget: ids, message: null });
    const answer: FixedReportsAnswer = { fixed: [], forget: [], message: project.resolutionMessage };
    const benefits = await teamBenefits(c, project.teamId);
    const found = new Map((await store.issues.getMany(ids)).map((issue) => [issue.id, issue]));
    for (const id of ids) {
      const issue = found.get(id);
      // Feature requests are answered by their Feature, not one by one.
      if (!issue || issue.projectId !== project.id || issue.kind === "feature" || issue.status === "closed") {
        answer.forget.push(id);
      } else if (!benefits || !inHistory(issue, benefits.since)) {
        // Out of the plan's reach for now. Paying or upgrading brings it back,
        // so say nothing and let the browser keep asking.
        continue;
      } else if (issue.status === "resolved") {
        answer.fixed.push(id);
      }
    }
    return c.json(answer);
  },
);

/**
 * Caps the whole multipart upload to the deployment's configured limits
 * (`maxIngestBodyBytes`) with a 413. A declared Content-Length over the cap
 * is refused before anything is read or the store is asked. A body without
 * one (chunked) is counted as `request.formData()` reads it and cut off at
 * the cap: never copied into memory first, which on a Worker (128 MB) would
 * hold the body twice.
 */
export const ingestBodyLimit: MiddlewareHandler<AppEnv> = async (c, next) => {
  const max = maxIngestBodyBytes(c.get("deps").options.limits);
  const tooLarge = () => c.json({ error: "Body too large" }, 413);
  const body = c.req.raw.body;
  if (!body) return next();

  const declared = c.req.header("content-length");
  if (declared !== undefined && !c.req.raw.headers.has("transfer-encoding")) {
    return Number(declared) > max ? tooLarge() : next();
  }

  let seen = 0;
  let over = false;
  const counted = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        seen += chunk.byteLength;
        if (seen > max) {
          over = true;
          controller.error(new Error("Body too large"));
          return;
        }
        controller.enqueue(chunk);
      },
    }),
  );
  c.req.raw = new Request(c.req.raw, { body: counted, duplex: "half" } as RequestInit);
  await next();
  // The handler saw a body it couldn't read (parseIngest's 400): say why.
  if (over) c.res = tooLarge();
};

ingest.post("/", ingestBodyLimit, async (c) => {
  // The wire format itself (parts, schema, types, sizes) is @tellfix/server's
  // job; from here on it is ours: which project, where files go, what we store.
  const deps = c.get("deps");
  const { perIp, perProject } = deps.options.ingestRateLimit;

  // --- per-IP limit, before the upload is read, so a flood costs little ---
  // No known IP (no proxy header) is everyone at once: counting it would let
  // one sender lock out all the rest, so it skips this limit.
  const ip = clientIp(c);
  if (perIp && ip !== "unknown") {
    const check = await checkRateLimit(deps.hitCounter, `ingest:ip:${ip}`, perIp, new Date());
    if (check.limited) return tooMany(c, check);
  }

  const parsed = await parseIngest(c.req.raw, deps.options.limits);
  if (!parsed.ok) return c.json(parsed.body, parsed.status);

  // --- project key ---
  const { store } = deps;
  const feedback = parsed.payload;
  const project = await store.projects.getByKey(feedback.projectKey);
  if (!project) return c.json({ error: "Unknown project key" }, 401);

  if (!originAllowed(project, c.req.header("origin"))) return c.json({ error: "Origin not allowed" }, 403);

  // --- review link: looked up again for every report, so a revoked one ends
  // here at once ---
  const review = await checkReview(store, project, feedback.reviewToken, new Date());
  if (review.required && !review.link) {
    return c.json(
      { error: "This project takes reports only through a review link", code: "review_link_required" },
      403,
    );
  }
  // A reporter email that isn't an address (a host app's "N/A", say) is kept
  // as sent, never a reason to refuse the report: emails just skip it.
  // A review link's token left in the page address (a widget that didn't
  // take it off) would hand a working link to everyone who reads the report
  // or its tickets: it never gets stored.
  const page: CapturedMetadata = { ...feedback.metadata, url: stripReviewToken(feedback.metadata.url) };
  // The schema already drops a `reviewLink` the widget sent; only a link that
  // works here puts one on the report. A reviewer the host app hasn't
  // identified is named by their link, and a verified link's email is never
  // overwritten by an unverified widget-captured email.
  const metadata = review.link
    ? {
        ...page,
        reviewLink: reportReviewLink(review.link),
        identity: reviewIdentity(page.identity, review.link),
      }
    : page;

  // --- per-project limit: what a leaked or scraped key can store ---
  if (perProject) {
    const check = await checkRateLimit(deps.hitCounter, `ingest:project:${project.id}`, perProject, new Date());
    if (check.limited) return tooMany(c, check);
  }

  // --- app allowlist (empty = any app) ---
  // Not authentication: an app's ID is a string in the report, and anyone
  // with the key can send any value. It keeps a debug build, or an app the
  // key was copied into, out of the project.
  const { platform, app } = feedback.metadata;
  if (
    (platform === "ios" || platform === "android") &&
    project.allowedApps.length > 0 &&
    !(app && project.allowedApps.includes(app.id))
  ) {
    return c.json({ error: "App not allowed" }, 403);
  }

  // --- a retry of an upload already stored (Idempotency-Key) ---
  const idempotency = idempotencyKey(c.req.header("idempotency-key"));
  if (idempotency instanceof Response) return idempotency;
  // A mobile upload may have committed just before the connection dropped.
  // Remember it for the whole lifetime of the device's offline queue.
  const windowMs = platform === "ios" || platform === "android" ? 7 * 24 * 60 * 60 * 1000 : IDEMPOTENCY_WINDOW_MS;
  const once = idempotency === null ? undefined : { key: idempotency, since: new Date(Date.now() - windowMs) };
  if (once) {
    const earlier = await store.issues.findByIdempotencyKey(project.id, once);
    if (earlier) return c.json({ id: earlier }, 200);
  }

  const accepted = await acceptReport(c, project, parsed, { metadata, once });
  // Another upload with the same key got there first, between the check
  // above and the write: answer with its report.
  return c.json({ id: accepted.id }, accepted.created ? 201 : 200);
});

/** An upload that has been read and checked. */
type Accepted = Extract<IngestResult, { ok: true }>;

/**
 * Keep a report: its files in storage, the issue in the store, then its
 * transcripts, embedding and delivery in the background. Every way a report
 * arrives ends here (the widget's /ingest, the browser extension's
 * routes/extension.ts), so they are stored, counted and delivered alike.
 * `metadata` is what to store (default: the report's own); with `once`, an
 * upload with the same Idempotency-Key that got there first wins, and this
 * one's files are removed. Returns the issue's id, and whether this call
 * stored it.
 */
export async function acceptReport(
  c: Context<AppEnv>,
  project: ProjectRecord,
  parsed: Accepted,
  opts: { metadata?: CapturedMetadata; once?: IdempotencyKey } = {},
): Promise<{ id: string; created: boolean }> {
  const deps = c.get("deps");
  const { store, storage, transcriber } = deps;
  const feedback = parsed.payload;
  const { screenshot, video, session, audio } = parsed.files;
  const { crash } = parsed;
  const { metadata = feedback.metadata, once } = opts;

  // --- store + persist ---
  const issueId = crypto.randomUUID();

  // Each file goes to storage as soon as it is read, side by side with the
  // rest. A report that isn't kept (a put failed, or an upload with the same
  // Idempotency-Key got there first) takes its files back out.
  const files = uploadSet(storage);
  const base = `${project.id}/${issueId}`;

  let screenshotKey: string | null = null;
  let cropSource: Uint8Array | null = null;
  let videoKey: string | null = null;
  let videoMime: string | null = null;
  let videoBytes: Uint8Array | null = null;
  let sessionKey: string | null = null;
  let eventsKey: string | null = null;
  let crashKey: string | null = null;
  let audioKey: string | null = null;
  let audioMime: string | null = null;
  let audioBytes: Uint8Array | null = null;
  const attachments: StoredAttachment[] = [];
  try {
    if (screenshot) {
      const screenshotBytes = new Uint8Array(await screenshot.arrayBuffer());
      // parseIngest has read the format from the bytes; a caller that built
      // `parsed` itself is held to the same rule, as a 400. The screenshot is
      // read first, so nothing has been uploaded yet.
      const screenshotMime = parsed.screenshotMime ?? detectRasterImageMime(screenshotBytes);
      if (!screenshotMime) {
        throw new HTTPException(400, { message: "screenshot must be a PNG, JPEG, or WebP image" });
      }
      screenshotKey = `${base}/screenshot.${SCREENSHOT_EXT[screenshotMime]}`;
      files.put(screenshotKey, screenshotBytes, screenshotMime);

      // Auto-crop the highlighted region in the background after the issue is
      // created (best-effort, PNG only). Azure awaits all background tasks.
      if (feedback.region && screenshotMime === "image/png") {
        cropSource = screenshotBytes;
      }
    }

    if (video) {
      const ext = VIDEO_EXT[normalizeMime(video.type)] ?? "webm";
      videoKey = `${base}/recording.${ext}`;
      videoMime = video.type;
      videoBytes = new Uint8Array(await video.arrayBuffer());
      files.put(videoKey, videoBytes, video.type);
    }

    if (session) {
      const gz = session.type.includes("gzip");
      sessionKey = `${base}/session.json${gz ? ".gz" : ""}`;
      files.put(sessionKey, new Uint8Array(await session.arrayBuffer()), session.type);
    }

    // A native app's steps, as sent; and its crash, whole, with a short copy
    // on the issue for the readers that show it without the file.
    if (parsed.events) {
      // The checked log, not the raw part: an input event's typed text, if an
      // SDK sent one, is gone from it.
      eventsKey = `${base}/events.json`;
      files.put(eventsKey, new TextEncoder().encode(JSON.stringify(parsed.events)), "application/json");
    }

    if (crash) {
      crashKey = `${base}/crash.json`;
      files.put(crashKey, new TextEncoder().encode(JSON.stringify(crash)), "application/json");
    }

    if (audio) {
      audioBytes = new Uint8Array(await audio.arrayBuffer());
      const resolvedMime = sniffAudioMime(audioBytes) ?? normalizeMime(audio.type);
      const ext = AUDIO_EXT[resolvedMime] ?? "bin";
      audioKey = `${base}/audio.${ext}`;
      audioMime = resolvedMime;
      files.put(audioKey, audioBytes, resolvedMime);
    }

    if (parsed.attachments) {
      // One at a time, unlike the rest: up to 25 MB of them, and a Worker has
      // 128 MB for the upload and every copy of it.
      for (const att of parsed.attachments) {
        const attachmentId = crypto.randomUUID();
        const key = `${base}/attachments/${attachmentId}.${att.ext}`;
        const bytes = new Uint8Array(await att.file.arrayBuffer());
        await files.put(key, bytes, att.mime);
        attachments.push({
          id: attachmentId,
          key,
          filename: att.filename,
          mime: att.mime,
          sizeBytes: bytes.byteLength,
        });
      }
    }

    await files.settled();
  } catch (err) {
    await files.discard();
    throw err;
  }

  // One slot per report, however many recordings it has. A billing read that
  // fails must not fail the submission: the recording is then transcribed,
  // as it was before trials had a cap.
  const slot: TranscriptionSlot | null =
    transcriber !== null && (audioBytes !== null || videoBytes !== null)
      ? await claimTranscriptionSlot(deps, project.teamId).catch((err: unknown) => {
          console.error(`[ingest] transcription slot check failed for ${issueId}:`, err);
          return { allowed: true, trialEmail: null };
        })
      : null;
  const willTranscribeAudio = audioBytes !== null && slot?.allowed === true;
  // The video's mic audio track; whisper takes the webm/mp4 container as-is.
  const willTranscribeVideo = videoBytes !== null && slot?.allowed === true;

  // Evaluate enabled project triage rules synchronously in memory before
  // inserting the issue and before scheduling delivery. Invalid or deleted
  // assignees/tags/destinations are safely skipped without failing ingest.
  const reportKind = feedback.kind ?? "bug";
  const {
    result: triageResult,
    assigneeId: resolvedAssigneeId,
    tagIds: resolvedTagIds,
  } = await resolveIngestTriage(store, project, reportKind, metadata, issueId);

  const record: NewIssue = {
    id: issueId,
    projectId: project.id,
    kind: reportKind,
    ...(triageResult?.priority !== undefined && { priority: triageResult.priority }),
    ...(resolvedAssigneeId !== undefined && { assigneeId: resolvedAssigneeId }),
    importance: feedback.kind === "feature" ? (feedback.importance ?? null) : null,
    text: feedback.text ?? null,
    screenshotKey,
    cropKey: null,
    videoKey,
    videoMime,
    sessionKey,
    eventsKey,
    crashKey,
    crash: crash ? crashSummary(crash) : null,
    audioKey,
    audioMime,
    audioTranscriptStatus: willTranscribeAudio ? "pending" : null,
    videoTranscriptStatus: willTranscribeVideo ? "pending" : null,
    attachments: attachments.length > 0 ? attachments : null,
    region: feedback.region ?? null,
    metadata,
  };
  // A write that fails here may still have landed, so its files stay.
  const storedId = await store.issues.create(record, once);
  // Another upload with the same key got there first, between the check
  // in /ingest and now: its report stands, and this one's files go.
  if (storedId !== issueId) {
    await files.discard();
    // Its recording won't be transcribed, so the trial gets the slot back.
    if (slot) {
      await releaseTranscriptionSlot(deps, slot).catch((err: unknown) =>
        console.error(`[ingest] releasing the transcription slot of ${issueId} failed:`, err),
      );
    }
    return { id: storedId, created: false };
  }

  // Record automated triage audit events (actorId: null) and attach governed
  // tags for newly created reports without failing ingest on secondary errors.
  if (triageResult && store.triage) {
    const automatedEvents: Array<{
      kind: "priority" | "assignee";
      from: string | null;
      to: string | null;
      ruleName?: string | null;
    }> = [];
    if (triageResult.priority !== undefined) {
      automatedEvents.push({
        kind: "priority",
        from: "none",
        to: triageResult.priority,
        ruleName: triageResult.priorityRuleName ?? null,
      });
    }
    if (resolvedAssigneeId !== undefined) {
      automatedEvents.push({
        kind: "assignee",
        from: null,
        to: resolvedAssigneeId,
        ruleName: triageResult.assigneeRuleName ?? null,
      });
    }
    if (automatedEvents.length > 0) {
      await store.triage.recordEvents(issueId, automatedEvents, null).catch((err: unknown) => {
        console.error(`[ingest] recording automated triage events for ${issueId} failed:`, err);
      });
    }
    if (resolvedTagIds.length > 0 && store.collaboration) {
      await store.collaboration
        .setIssueTags(issueId, resolvedTagIds, null, { ruleName: triageResult.tagsRuleName ?? null })
        .catch((err: unknown) => {
          console.error(`[ingest] attaching automated tags for ${issueId} failed:`, err);
        });
    }
  }

  // Counts toward the paying Owner's allowance: usage emails, and Dodo's
  // meter for overage. Never delays or fails the submission.
  runInBackground(
    c,
    recordBillableReport(deps, project.teamId, { id: issueId, projectId: project.id, createdAt: new Date() }).catch(
      (err: unknown) => console.error(`[ingest] usage for ${issueId} failed:`, err),
    ),
  );

  // Transcription and region cropping run in the background and must never
  // fail the submission. Delivery waits for both so the ticket carries the
  // transcript and cropped region image.
  const preDelivery: Promise<void>[] = [];
  const timeoutMs = deps.options.transcriptionTimeoutMs;
  if (transcriber && audioBytes && willTranscribeAudio) {
    preDelivery.push(transcribeAndStore(store, transcriber, issueId, audioBytes, "audio", timeoutMs));
  }
  if (transcriber && videoBytes && willTranscribeVideo) {
    preDelivery.push(transcribeAndStore(store, transcriber, issueId, videoBytes, "video", timeoutMs));
  }
  if (cropSource && feedback.region) {
    preDelivery.push(
      cropAndStore(
        store,
        storage,
        issueId,
        `${base}/crop.png`,
        cropSource,
        feedback.region,
        feedback.metadata.viewport.width,
      ),
    );
  }
  // With the project's own AI key, what the report says (transcripts
  // included) is embedded for duplicate detection, beside its delivery.
  const { ai } = deps;
  const embedding = ai && project.aiKey ? () => embedIssue(ai, store, project, issueId) : null;
  // Without the integrations module there is nowhere to deliver to, but
  // background transcription or cropping still runs.
  const deliveryOverride = triageResult?.delivery ?? { mode: "default" as const };
  const deliverOpts =
    deliveryOverride.mode === "only" ? { allowedDestinationIds: deliveryOverride.destinationIds } : undefined;
  const suppressed = deliveryOverride.mode === "suppress";
  if (preDelivery.length > 0 || (store.integrations && !suppressed) || embedding) {
    runInBackground(
      c,
      Promise.allSettled(preDelivery).then(() =>
        Promise.all([
          embedding?.(),
          suppressed
            ? undefined
            : deliverIssue(deps, issueId, deliverOpts).catch((err: unknown) =>
                console.error(`[ingest] delivery failed for ${issueId}:`, err),
              ),
        ]),
      ),
    );
  }

  if (project.sendReceiptEmail || project.teamAlertEmails.length > 0) {
    runInBackground(c, sendIngestEmails(deps, project, record));
  }

  return { id: issueId, created: true };
}

/**
 * One report's files on their way to storage, all at once. `settled` waits
 * for every put and throws the first required one's error; `discard` waits
 * for them too, then removes every key this set wrote, so a report that isn't
 * kept leaves no files that the retention purge, which goes by the issue's
 * keys, could never find. An optional put's failure is its caller's to handle.
 */
function uploadSet(storage: Storage) {
  const keys: string[] = [];
  const all: Promise<void>[] = [];
  const required: Promise<void>[] = [];
  return {
    put(key: string, body: Uint8Array, contentType: string, opts: { optional?: boolean } = {}): Promise<void> {
      keys.push(key);
      const put = storage.put(key, body, contentType);
      all.push(put);
      if (!opts.optional) required.push(put);
      // Handled in settled/discard; never an unhandled rejection meanwhile.
      put.catch(() => {});
      return put;
    },
    async settled(): Promise<void> {
      await Promise.allSettled(all);
      for (const result of await Promise.allSettled(required)) {
        if (result.status === "rejected") throw result.reason;
      }
    },
    async discard(): Promise<void> {
      await Promise.allSettled(all);
      if (keys.length === 0 || !storage.delete) return;
      await storage.delete(keys).catch((err: unknown) => console.error("[ingest] removing unkept files failed:", err));
    },
  };
}

/** 429, with when to try again in `Retry-After` and in the body. */
function tooMany(c: Context<AppEnv>, check: RateCheck & { limited: true }): Response {
  c.header("Retry-After", String(check.retryAfterSeconds));
  return c.json({ error: "Too many reports. Try again later.", retryAfter: check.retryAfterSeconds }, 429);
}

/** Transcribes one recording and records the outcome. Never throws, and gives
 *  up after `timeoutMs` (the transcript is then marked failed), so a provider
 *  that hangs can't hold the ticket's delivery back for good. */
async function transcribeAndStore(
  store: Store,
  transcriber: Transcriber,
  issueId: string,
  media: Uint8Array,
  kind: "audio" | "video",
  timeoutMs: number,
): Promise<void> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    // Raced as well as passed on: a transcriber may not listen to the signal.
    const text = await Promise.race([transcriber.transcribe(media, { signal }), aborted(signal)]);
    await store.issues.setTranscript(issueId, kind, { status: "done", text });
  } catch (err) {
    console.error(`[ingest] ${kind} transcription failed for issue ${issueId}:`, err);
    await store.issues.setTranscript(issueId, kind, { status: "failed" }).catch((dbErr: unknown) => {
      console.error(`[ingest] failed to mark transcription failed for ${issueId}:`, dbErr);
    });
  }
}

/** Crops the highlighted region out of a PNG screenshot, uploads `crop.png`,
 *  and records `cropKey` on the issue. Never throws so crop failures never fail
 *  ingest or ticket delivery. */
async function cropAndStore(
  store: Store,
  storage: Storage,
  issueId: string,
  cropKey: string,
  screenshot: Uint8Array,
  region: Region,
  viewportWidth: number,
): Promise<void> {
  try {
    const cropBytes = await cropRegion(screenshot, region, viewportWidth);
    if (!cropBytes) return;
    await storage.put(cropKey, cropBytes, "image/png");
    try {
      if (await store.issues.setCropKey(issueId, cropKey)) return;
    } catch (err) {
      // A failed acknowledgement can follow a committed write. Check before
      // removing the object, so delivery never receives a broken image link.
      console.error("[ingest] recording region crop failed:", err);
      if ((await store.issues.get(issueId))?.cropKey === cropKey) return;
    }
    // Deletion or a failed write left no row pointing to this upload. A
    // retention sweep only sees attached files, so clean it up here.
    if (storage.delete) await storage.delete([cropKey]);
    else console.error("[ingest] storage cannot remove unattached crop:", cropKey);
  } catch (err) {
    console.error("[ingest] region crop failed:", err);
  }
}

/** Rejects once `signal` aborts, with its reason. */
function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    const fail = () => reject(signal.reason instanceof Error ? signal.reason : new Error("aborted"));
    if (signal.aborted) fail();
    else signal.addEventListener("abort", fail, { once: true });
  });
}
