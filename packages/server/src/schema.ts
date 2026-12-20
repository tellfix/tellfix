import { z } from "zod";
import type { CapturedMetadata, FeedbackPayload, Region } from "@tellfix/shared";

/** Caps on the React component of the marked element. The widget keeps 6
 *  names of up to 100 characters and a file of up to 300. */
export const COMPONENT_LIMITS = { names: 20, name: 200, file: 500 } as const;

export const componentSchema = z.object({
  stack: z.array(z.string().max(COMPONENT_LIMITS.name)).max(COMPONENT_LIMITS.names),
  source: z
    .object({
      file: z.string().max(COMPONENT_LIMITS.file),
      line: z.number().int().nonnegative(),
      column: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

/** Caps on page metadata, selectors, reporter identity and project keys.
 *  Everything here but the project key comes from the page or the host app,
 *  which the widget sends as it finds it: a longer value is cut to fit
 *  (`clipped`), never a reason to refuse the user's report. */
export const METADATA_LIMITS = {
  url: 4_000,
  title: 1_000,
  userAgent: 1_000,
  language: 100,
  timezone: 100,
  selector: 2_000,
  identityId: 255,
  identityEmail: 320,
  projectKey: 200,
  identityName: 200,
  identityPhone: 50,
} as const;

/** `text` cut to `max` UTF-16 units, without splitting an emoji: half a pair
 *  is text a database's JSON rejects. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}

/** A string kept to `max` characters by cutting it, not by refusing it. */
const clipped = (max: number) => z.string().transform((text) => cutText(text, max));
/** The same, trimmed first. */
const clippedTrim = (max: number) =>
  z
    .string()
    .trim()
    .transform((text) => cutText(text, max));

export const regionSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  selector: clipped(METADATA_LIMITS.selector).optional(),
  component: componentSchema.optional(),
});

/** Caps on the host app's `fields`, so one report cannot carry an unbounded
 *  amount of host data. */
export const REPORT_FIELD_LIMITS = { count: 30, label: 60, value: 500 } as const;

// Host-supplied text is trimmed on the way in, so a value of only spaces is
// stored as empty and every display treats it as absent.
export const reportFieldSchema = z.object({
  label: z.string().trim().min(1).max(REPORT_FIELD_LIMITS.label),
  value: z.string().trim().max(REPORT_FIELD_LIMITS.value),
  type: z.enum(["text", "email", "phone", "url", "id"]).optional(),
  highlight: z.boolean().optional(),
});

/** Caps on the page's trail. The widget keeps 50 of each and cuts text at
 *  2,000 characters, addresses at 500, and opt-in bodies at 4,096; these leave
 *  room above that, and stop a report from carrying more. */
export const TRAIL_LIMITS = {
  entries: 100,
  text: 4_000,
  url: 2_000,
  method: 20,
  body: 8_192,
  headers: 50,
  headerName: 100,
  headerValue: 1_000,
} as const;

export const consoleEntrySchema = z.object({
  at: z.number(),
  level: z.enum(["error", "warn", "info", "log", "debug"]),
  text: z.string().max(TRAIL_LIMITS.text),
  repeats: z.number().int().positive().optional(),
});

/** An HTTP header name, and not one a document store reserves as a key
 *  (Convex refuses `$` or `_` first, or anything not ASCII). The widget
 *  drops any other name before sending. */
const HEADER_NAME = /^[A-Za-z0-9!#%&'*+.^`|~-][A-Za-z0-9!#$%&'*+.^_`|~-]*$/;

const headersSchema = z
  .record(z.string().max(TRAIL_LIMITS.headerName).regex(HEADER_NAME), z.string().max(TRAIL_LIMITS.headerValue))
  .refine((headers) => Object.keys(headers).length <= TRAIL_LIMITS.headers, {
    message: "Too many headers",
  });

export const requestEntrySchema = z.object({
  at: z.number(),
  method: z.string().max(TRAIL_LIMITS.method),
  url: z.string().max(TRAIL_LIMITS.url),
  status: z.number().int().min(0).max(999).optional(),
  ms: z.number().min(0).optional(),
  failed: z.enum(["network", "aborted", "timeout"]).optional(),
  requestHeaders: headersSchema.optional(),
  responseHeaders: headersSchema.optional(),
  requestBody: z.string().max(TRAIL_LIMITS.body).optional(),
  responseBody: z.string().max(TRAIL_LIMITS.body).optional(),
});

/** Caps on the slow interactions. The widget keeps 10 (a host can ask for up
 *  to 20) and cuts an element's path at 500 characters. Like the page's
 *  metadata, more is cut to fit, never a reason to refuse the report. */
export const SLOW_INTERACTION_LIMITS = { entries: 20, target: 1_000 } as const;

export const slowInteractionSchema = z.object({
  at: z.number(),
  type: z.enum(["click", "keypress"]),
  target: clipped(SLOW_INTERACTION_LIMITS.target).optional(),
  ms: z.number().min(0),
});

/** Caps on user action breadcrumbs. The widget keeps 50 and cuts targets at
 *  500 characters, labels at 80, and URLs at 500. Like `slowInteractions`,
 *  more is cut to fit, never a reason to refuse the report. */
export const ACTION_LIMITS = { entries: 100, target: 1_000, label: 200, url: 2_000 } as const;

export const actionEntrySchema = z.object({
  at: z.number(),
  type: z.enum(["click", "input", "navigate"]),
  target: clipped(ACTION_LIMITS.target).optional(),
  label: clipped(ACTION_LIMITS.label).optional(),
  url: clipped(ACTION_LIMITS.url).optional(),
  repeats: z.number().int().positive().optional(),
});

/** Caps on what a native SDK says about the app, device and SDK. */
export const APP_LIMITS = { id: 255, name: 100, version: 50, model: 100, osName: 30, sdkName: 50 } as const;

// Required text is non-blank once trimmed, so every display can show it.
const named = (max: number) => z.string().trim().min(1).max(max);

export const appInfoSchema = z.object({
  id: named(APP_LIMITS.id),
  name: named(APP_LIMITS.name).optional(),
  version: named(APP_LIMITS.version),
  build: named(APP_LIMITS.version),
});

export const deviceInfoSchema = z.object({
  model: named(APP_LIMITS.model),
  manufacturer: named(APP_LIMITS.model).optional(),
  osName: named(APP_LIMITS.osName),
  osVersion: named(APP_LIMITS.version),
  orientation: z.enum(["portrait", "landscape"]).optional(),
  network: z.enum(["wifi", "cellular", "ethernet", "offline", "unknown"]).optional(),
});

export const sdkInfoSchema = z.object({
  name: named(APP_LIMITS.sdkName),
  version: named(APP_LIMITS.version),
});

/** A comment on the live page. The widget cuts its quote at 500 characters. */
export const pageCommentSchema = z.object({
  quote: z.string().max(2_000).optional(),
  element: z.string().max(200).optional(),
});

/** A Sentry id: 32 lower-case hex characters, as the widget sends them. */
const sentryId = z.string().regex(/^[0-9a-f]{32}$/);
const numericId = z.string().regex(/^\d{1,20}$/);

export const sentryContextSchema = z.object({
  eventId: sentryId.optional(),
  replayId: sentryId.optional(),
  traceId: sentryId.optional(),
  orgId: numericId.optional(),
  projectId: numericId.optional(),
  host: z
    .string()
    .max(253)
    .regex(/^[a-z0-9.-]+$/)
    .optional(),
});

export const metadataSchema = z.object({
  url: clipped(METADATA_LIMITS.url),
  title: clipped(METADATA_LIMITS.title),
  viewport: z.object({ width: z.number(), height: z.number() }),
  devicePixelRatio: z.number(),
  userAgent: clipped(METADATA_LIMITS.userAgent),
  language: clipped(METADATA_LIMITS.language),
  timezone: clipped(METADATA_LIMITS.timezone),
  selector: clipped(METADATA_LIMITS.selector).optional(),
  component: componentSchema.optional(),
  // A host can keep more errors than this (`captureErrors({ max })`), and
  // widgets up to 0.5 send each one whole: the newest are kept, each cut.
  consoleErrors: z.array(clipped(TRAIL_LIMITS.text)).transform((errors) => errors.slice(-TRAIL_LIMITS.entries)),
  console: z.array(consoleEntrySchema).max(TRAIL_LIMITS.entries).optional(),
  requests: z.array(requestEntrySchema).max(TRAIL_LIMITS.entries).optional(),
  // The newest are kept, as with the console errors and slow interactions.
  actions: z
    .array(actionEntrySchema)
    .transform((actions) => actions.slice(-ACTION_LIMITS.entries))
    .optional(),
  // The newest are kept, as with the console errors.
  slowInteractions: z
    .array(slowInteractionSchema)
    .transform((slow) => slow.slice(-SLOW_INTERACTION_LIMITS.entries))
    .optional(),
  identity: z
    .object({
      id: clippedTrim(METADATA_LIMITS.identityId).optional(),
      email: clippedTrim(METADATA_LIMITS.identityEmail).optional(),
      name: clippedTrim(METADATA_LIMITS.identityName).optional(),
      phone: clippedTrim(METADATA_LIMITS.identityPhone).optional(),
    })
    .optional(),
  fields: z.array(reportFieldSchema).max(REPORT_FIELD_LIMITS.count).optional(),
  // From a native SDK. Absent means a web report.
  platform: z.enum(["web", "ios", "android"]).optional(),
  app: appInfoSchema.optional(),
  device: deviceInfoSchema.optional(),
  sdk: sdkInfoSchema.optional(),
  comment: pageCommentSchema.optional(),
  forAgent: z.boolean().optional(),
  sentry: sentryContextSchema.optional(),
});

export const feedbackSchema = z.object({
  projectKey: z.custom<`pk_${string}`>(
    (v) => typeof v === "string" && v.startsWith("pk_") && v.length <= METADATA_LIMITS.projectKey,
  ),
  // Absent from clients older than feature requests; absent means "bug".
  kind: z.enum(["bug", "feature"]).optional(),
  importance: z.enum(["nice", "important", "critical"]).optional(),
  // Only present when the end-user drew marks (on a screenshot, or still in
  // view when a recording stopped).
  region: regionSchema.optional(),
  text: z.string().max(10_000).optional(),
  metadata: metadataSchema,
  // A review link's secret, from a browser session that came through one.
  // Whether it still works is the backend's to decide, on every report.
  reviewToken: z.string().max(200).optional(),
});

// Compile-time drift guards (no runtime cost): if a shared type gains a field
// the zod schema doesn't cover, these assignments stop type-checking.
type _Region = (x: z.infer<typeof regionSchema>) => Region;
type _Metadata = (x: z.infer<typeof metadataSchema>) => CapturedMetadata;
// An optional field the schema leaves out passes the guard above, and zod
// would drop it from every report: so the keys are compared too. Except
// `reviewLink` and `source`, which only the backend sets: a client's are dropped.
type _MetadataKeys = Exclude<keyof CapturedMetadata, keyof z.infer<typeof metadataSchema> | "reviewLink" | "source">;
const _noMissingKeys: [_MetadataKeys] extends [never] ? true : _MetadataKeys = true;
void _noMissingKeys;
type _Feedback = (x: z.infer<typeof feedbackSchema>) => FeedbackPayload;
const _guards: [_Region, _Metadata, _Feedback] = [(x) => x, (x) => x, (x) => x];
void _guards;
