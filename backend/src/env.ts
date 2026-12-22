import { isReviewerCode, isReviewerEmail } from "./auth/reviewer.ts";
import type { ProxyTrust } from "./lib/rate-limit.ts";
import { isEncryptionKey } from "./store/credentials.ts";
import { parseAutoPauseAfter } from "./store/webhook-health.ts";

// A loop rather than /\/+$/, which backtracks quadratically on a long run of
// slashes.
function trimTrailingSlashes(s: string): string {
  let end = s.length;
  while (end > 0 && s.charCodeAt(end - 1) === 47) end--;
  return s.slice(0, end);
}

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

function optional(name: string, fallback: string): string {
  const value = process.env[name];
  if (!value) console.warn(`[env] ${name} not set - using fallback`);
  return value ?? fallback;
}

/** An env var that must be one of `allowed`; unset means `fallback`. */
function oneOf<const T extends string>(name: string, allowed: readonly T[], fallback: T): T {
  const value = process.env[name];
  if (!value) return fallback;
  const match = allowed.find((option) => option === value);
  if (!match) throw new Error(`${name} must be one of ${allowed.join(", ")}; got "${value}"`);
  return match;
}

/** An env var that must be a whole number, `min` or more; unset means `fallback`. */
function wholeNumber(name: string, fallback: number, min = 0): number {
  const value = (process.env[name] ?? "").trim();
  if (!value) return fallback;
  const n = Number(value);
  if (!/^\d+$/.test(value) || n < min)
    throw new Error(`${name} must be a whole number, ${min} or more; got "${value}"`);
  return n;
}

/** An env var that must be a whole number of days, 0 or more; unset means 0. */
function wholeDays(name: string, unset = 0): number {
  const value = (process.env[name] ?? "").trim();
  if (!value) return unset;
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be a whole number of days (0 keeps forever); got "${value}"`);
  return Number(value);
}

/** How client IPs are extracted from proxy headers: "none" / "0" (default,
 *  ignore headers and use the socket peer), "cloudflare" (trust
 *  CF-Connecting-IP), or a positive whole number of trusted reverse proxies
 *  appending to X-Forwarded-For (e.g. "1" behind Caddy). */
function parseTrustedProxy(name: string): ProxyTrust {
  const value = (process.env[name] ?? "").trim().toLowerCase();
  // Azure Functions has no socket to read, but always runs behind Azure's
  // front end, which adds the caller to X-Forwarded-For: trust that one hop.
  if (!value && process.env.FUNCTIONS_WORKER_RUNTIME) return { mode: "forwarded", hops: 1 };
  if (!value || value === "none" || value === "0") return { mode: "none" };
  if (value === "cloudflare") return { mode: "cloudflare" };
  if (/^\d+$/.test(value)) {
    const hops = Number(value);
    if (hops >= 1) return { mode: "forwarded", hops };
  }
  throw new Error(`${name} must be "none", "cloudflare", or a whole number of trusted proxy hops; got "${value}"`);
}

// Where data and uploaded files live. Each driver needs only its own settings,
// checked at boot so a misconfigured deployment fails loudly.
// "custom" means the entry passes its own store or storage to createApp().
const DATABASE_DRIVER = oneOf("DATABASE_DRIVER", ["postgres", "convex", "custom"], "postgres");
const STORAGE_DRIVER = oneOf("STORAGE_DRIVER", ["local", "s3", "r2", "convex", "custom"], "local");
const USES_CONVEX = DATABASE_DRIVER === "convex" || STORAGE_DRIVER === "convex";

// Both S3 keys, or neither (the SDK's own credential chain). One alone would
// boot fine and then fail, or quietly sign as someone else, on the first upload.
const S3_ACCESS_KEY_ID = process.env.S3_ACCESS_KEY_ID ?? "";
const S3_SECRET_ACCESS_KEY = process.env.S3_SECRET_ACCESS_KEY ?? "";
if (STORAGE_DRIVER === "s3" && !S3_ACCESS_KEY_ID !== !S3_SECRET_ACCESS_KEY) {
  throw new Error("Set both S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY, or neither to use an IAM role");
}

// A key that is set but unusable would only fail at the first connect, so it
// fails the boot instead.
const INTEGRATIONS_ENCRYPTION_KEY = process.env.INTEGRATIONS_ENCRYPTION_KEY ?? "";
if (INTEGRATIONS_ENCRYPTION_KEY && !isEncryptionKey(INTEGRATIONS_ENCRYPTION_KEY)) {
  throw new Error("INTEGRATIONS_ENCRYPTION_KEY must be 32 bytes, base64 (openssl rand -base64 32)");
}

// Email sign-in off leaves Google as the only way in, so it needs a client:
// without one the server would boot to a login page no one can get past.
const AUTH_EMAIL_MODE = oneOf("AUTH_EMAIL_MODE", ["link", "code", "both", "off"], "link");
if (AUTH_EMAIL_MODE === "off" && !(process.env.GOOGLE_ID && process.env.GOOGLE_SECRET)) {
  throw new Error("AUTH_EMAIL_MODE=off turns email sign-in off: set GOOGLE_ID and GOOGLE_SECRET for Google sign-in");
}

// The one account app directories' reviewers sign in to (auth/reviewer.ts):
// its address, the fixed code that signs it in, and when the code stops
// working. All three or none.
const AUTH_REVIEWER_EMAIL = (process.env.AUTH_REVIEWER_EMAIL ?? "").trim().toLowerCase();
const AUTH_REVIEWER_CODE = (process.env.AUTH_REVIEWER_CODE ?? "").trim();
const AUTH_REVIEWER_UNTIL = (process.env.AUTH_REVIEWER_UNTIL ?? "").trim();
const REVIEWER_SET = [AUTH_REVIEWER_EMAIL, AUTH_REVIEWER_CODE, AUTH_REVIEWER_UNTIL].filter(Boolean).length;
if (REVIEWER_SET !== 0 && REVIEWER_SET !== 3) {
  throw new Error("Set AUTH_REVIEWER_EMAIL, AUTH_REVIEWER_CODE and AUTH_REVIEWER_UNTIL together, or none of them");
}
if (AUTH_REVIEWER_EMAIL && !isReviewerEmail(AUTH_REVIEWER_EMAIL)) {
  throw new Error(
    `AUTH_REVIEWER_EMAIL must be a plain address like reviewer@example.com; got "${AUTH_REVIEWER_EMAIL}"`,
  );
}
if (AUTH_REVIEWER_CODE && !isReviewerCode(AUTH_REVIEWER_CODE)) {
  throw new Error("AUTH_REVIEWER_CODE must be 6 digits, the length the login page takes");
}
if (AUTH_REVIEWER_UNTIL && Number.isNaN(Date.parse(AUTH_REVIEWER_UNTIL))) {
  throw new Error(`AUTH_REVIEWER_UNTIL must be a date, such as 2027-01-31; got "${AUTH_REVIEWER_UNTIL}"`);
}

// AUTH_SECRET and the chosen store's settings are infra and must be present to
// boot. GOOGLE_* are optional so the server can boot for inspection before the
// OAuth client exists; Google sign-in obviously won't work until they're set.
export const env = {
  AUTH_SECRET: required("AUTH_SECRET"),

  // "postgres" needs DATABASE_URL. "convex" needs CONVEX_URL and the
  // TELLFIX_SERVER_SECRET also set on the Convex deployment (convex/lib/server.ts).
  DATABASE_DRIVER,
  DATABASE_URL: DATABASE_DRIVER === "postgres" ? required("DATABASE_URL") : (process.env.DATABASE_URL ?? ""),
  CONVEX_URL: USES_CONVEX ? required("CONVEX_URL") : "",
  TELLFIX_SERVER_SECRET: USES_CONVEX ? required("TELLFIX_SERVER_SECRET") : "",
  GOOGLE_ID: optional("GOOGLE_ID", ""),
  GOOGLE_SECRET: optional("GOOGLE_SECRET", ""),
  AUTH_URL: process.env.AUTH_URL ?? "http://localhost:8787/api/auth",
  DASHBOARD_ORIGIN: process.env.DASHBOARD_ORIGIN ?? "http://localhost:5173",
  PORT: Number(process.env.PORT ?? 8787),

  // Public base URL of this API - used to build local file URLs (STORAGE_DRIVER=local).
  PUBLIC_API_URL: process.env.PUBLIC_API_URL ?? "http://localhost:8787",

  // A built dashboard for this API to serve itself (e.g. "dashboard", relative
  // to the backend package folder). Unset: the dashboard is hosted elsewhere.
  DASHBOARD_DIR: process.env.DASHBOARD_DIR ?? "",

  // Object storage. "local" writes to backend/.storage/ (dev only); "s3" is
  // any S3-compatible store (S3_* below); "r2" is Cloudflare R2 (R2_* below);
  // "convex" uses Convex file storage (CONVEX_URL).
  STORAGE_DRIVER,
  // S3_ENDPOINT unset means AWS itself. Keys unset means the SDK's own
  // credential chain (an IAM role). S3_FORCE_PATH_STYLE=true for MinIO and
  // Supabase Storage.
  S3_BUCKET: STORAGE_DRIVER === "s3" ? required("S3_BUCKET") : "",
  S3_REGION: STORAGE_DRIVER === "s3" ? required("S3_REGION") : "",
  S3_ENDPOINT: process.env.S3_ENDPOINT ?? "",
  S3_ACCESS_KEY_ID,
  S3_SECRET_ACCESS_KEY,
  S3_FORCE_PATH_STYLE: process.env.S3_FORCE_PATH_STYLE === "true",
  R2_ENDPOINT: STORAGE_DRIVER === "r2" ? required("R2_ENDPOINT") : "",
  R2_ACCESS_KEY_ID: STORAGE_DRIVER === "r2" ? required("R2_ACCESS_KEY_ID") : "",
  R2_SECRET_ACCESS_KEY: STORAGE_DRIVER === "r2" ? required("R2_SECRET_ACCESS_KEY") : "",
  R2_BUCKET: STORAGE_DRIVER === "r2" ? required("R2_BUCKET") : "",

  // How email sign-in works: "link" emails a one-time sign-in link, "code"
  // emails a 6-digit code typed into the dashboard (link scanners in mail
  // filters cannot use it up), "both" sends both in one email. "off" offers no
  // email sign-in at all, only Google (which then needs GOOGLE_ID/SECRET).
  AUTH_EMAIL_MODE,

  // An account for app directories' reviewers, who can't receive our sign-in
  // emails: AUTH_REVIEWER_EMAIL signs in with the fixed 6-digit
  // AUTH_REVIEWER_CODE, and is sent no email, until AUTH_REVIEWER_UNTIL (a
  // date, UTC), and gets past the paywall. Needs AUTH_EMAIL_MODE "code" or
  // "both". Give the account demo data only, and a new code and date for each
  // review.
  AUTH_REVIEWER_EMAIL,
  AUTH_REVIEWER_CODE,
  AUTH_REVIEWER_UNTIL,

  // Who may sign in, for a deployment that is one company's own. Unset:
  // anyone. Set (comma-separated, e.g. "acme.com,acme.io"): addresses on these
  // domains, plus anyone a Team invites from elsewhere (auth/allowed.ts).
  AUTH_ALLOWED_EMAIL_DOMAINS: (process.env.AUTH_ALLOWED_EMAIL_DOMAINS ?? "")
    .split(",")
    .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
    .filter(Boolean),

  // Transactional email. "console" logs the message (dev/test, no network);
  // "resend" sends via the Resend API (needs RESEND_API_KEY); "cloudflare"
  // sends through Cloudflare Email Sending, on the Workers deployment only
  // (src/worker.ts, the EMAIL binding). EMAIL_FROM must be an address on a
  // domain verified with that provider.
  EMAIL_DRIVER: process.env.EMAIL_DRIVER ?? "console",
  RESEND_API_KEY: process.env.RESEND_API_KEY ?? "",
  EMAIL_FROM: process.env.EMAIL_FROM ?? "Tellfix <hello@tellfix.app>",
  EMAIL_REPLY_TO: process.env.EMAIL_REPLY_TO ?? "",

  // Origins allowed to POST the public /waitlist endpoint (the marketing site,
  // cross-origin from this API). Comma-separated; parsed into an allowlist.
  MARKETING_ORIGINS: (
    process.env.MARKETING_ORIGIN ??
    "https://tellfix.app,https://www.tellfix.app,http://localhost:5173,http://localhost:4173"
  )
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),

  // Voice-note transcription (Vercel AI SDK). Unset provider = transcription
  // off. TRANSCRIPTION_MODEL overrides the provider's default model; only the
  // selected provider's API key is needed.
  TRANSCRIPTION_PROVIDER: process.env.TRANSCRIPTION_PROVIDER ?? "",
  TRANSCRIPTION_MODEL: process.env.TRANSCRIPTION_MODEL ?? "",
  GROQ_API_KEY: process.env.GROQ_API_KEY ?? "",
  OPENAI_API_KEY: process.env.OPENAI_API_KEY ?? "",

  // Upload caps (bytes): screenshot 5MB, audio 10MB, screen recording 50MB.
  MAX_SCREENSHOT_BYTES: Number(process.env.MAX_SCREENSHOT_BYTES ?? 5 * 1024 * 1024),
  MAX_AUDIO_BYTES: Number(process.env.MAX_AUDIO_BYTES ?? 10 * 1024 * 1024),
  MAX_VIDEO_BYTES: Number(process.env.MAX_VIDEO_BYTES ?? 50 * 1024 * 1024),
  // Session replay (gzipped rrweb events) - 15MB.
  MAX_SESSION_BYTES: Number(process.env.MAX_SESSION_BYTES ?? 15 * 1024 * 1024),

  // How client IPs are extracted for rate limits and CLI approval screens.
  // "none" (default) ignores proxy headers and uses the socket peer address;
  // "cloudflare" trusts CF-Connecting-IP; a positive whole number (e.g. "1"
  // behind Caddy) reads that many hops from the right of X-Forwarded-For.
  // Unset on Azure Functions means 1; Workers always use "cloudflare".
  TRUSTED_PROXY: parseTrustedProxy("TRUSTED_PROXY"),

  // Reports POST /ingest takes per window before it answers 429: from one
  // client IP, and into one project. 0 turns that limit off. Counted in
  // Postgres when DATABASE_DRIVER=postgres, so it holds across replicas.
  INGEST_RATE_LIMIT_PER_IP: wholeNumber("INGEST_RATE_LIMIT_PER_IP", 60),
  INGEST_RATE_LIMIT_PER_PROJECT: wholeNumber("INGEST_RATE_LIMIT_PER_PROJECT", 1000),
  // A window of 0 would count nothing; turn a limit off with its max instead.
  INGEST_RATE_LIMIT_WINDOW_SECONDS: wholeNumber("INGEST_RATE_LIMIT_WINDOW_SECONDS", 600, 1),

  // Dodo Payments. One key + one environment flag rather than separate
  // test/live key vars: the flag picks the API host, and a key only works
  // against its own host (a test key 401s on live and vice versa), so a
  // mismatch fails loudly on the first call instead of silently charging real
  // cards from a dev box.
  DODO_API_KEY: process.env.DODO_API_KEY ?? "",
  DODO_ENVIRONMENT: process.env.DODO_ENVIRONMENT === "live_mode" ? "live_mode" : "test_mode",
  // Signing secret for the webhook endpoint, from Dashboard > Developer >
  // Webhooks. Without it the webhook route rejects everything - refusing
  // unverifiable payment events is the only safe default.
  DODO_WEBHOOK_SECRET: process.env.DODO_WEBHOOK_SECRET ?? "",

  // Product ids are per-environment (the live catalogue has different ids from
  // test), so they are configuration, not constants.
  DODO_PRODUCT_STARTER_MONTHLY: process.env.DODO_PRODUCT_STARTER_MONTHLY ?? "",
  DODO_PRODUCT_STARTER_ANNUAL: process.env.DODO_PRODUCT_STARTER_ANNUAL ?? "",
  DODO_PRODUCT_TEAM_MONTHLY: process.env.DODO_PRODUCT_TEAM_MONTHLY ?? "",
  DODO_PRODUCT_TEAM_ANNUAL: process.env.DODO_PRODUCT_TEAM_ANNUAL ?? "",
  DODO_PRODUCT_AGENCY_MONTHLY: process.env.DODO_PRODUCT_AGENCY_MONTHLY ?? "",
  DODO_PRODUCT_AGENCY_ANNUAL: process.env.DODO_PRODUCT_AGENCY_ANNUAL ?? "",
  // The Founding (pro) and legacy business products are only read back from
  // webhooks of subscriptions bought before the tiers.
  DODO_PRODUCT_PRO_MONTHLY: process.env.DODO_PRODUCT_PRO_MONTHLY ?? "",
  DODO_PRODUCT_PRO_ANNUAL: process.env.DODO_PRODUCT_PRO_ANNUAL ?? "",
  DODO_PRODUCT_BUSINESS_MONTHLY: process.env.DODO_PRODUCT_BUSINESS_MONTHLY ?? "",
  DODO_PRODUCT_BUSINESS_ANNUAL: process.env.DODO_PRODUCT_BUSINESS_ANNUAL ?? "",

  // GitHub App. All optional: unset = the GitHub section answers 503. The key
  // is PKCS#8 PEM, raw or base64 (`openssl pkcs8 -topk8 -nocrypt -in app.pem | base64`).
  GITHUB_APP_ID: process.env.GITHUB_APP_ID ?? "",
  GITHUB_APP_SLUG: process.env.GITHUB_APP_SLUG ?? "",
  GITHUB_APP_PRIVATE_KEY: process.env.GITHUB_APP_PRIVATE_KEY ?? "",
  // OAuth client of the same app: proves the installing user owns the install.
  GITHUB_APP_CLIENT_ID: process.env.GITHUB_APP_CLIENT_ID ?? "",
  GITHUB_APP_CLIENT_SECRET: process.env.GITHUB_APP_CLIENT_SECRET ?? "",
  GITHUB_WEBHOOK_SECRET: process.env.GITHUB_WEBHOOK_SECRET ?? "",

  // Seals stored integration credentials (Azure DevOps tokens). Optional:
  // unset = Azure DevOps answers 503. 32 bytes, base64 (`openssl rand -base64 32`).
  // Changing it makes every stored token unreadable: those connections need
  // connecting again.
  INTEGRATIONS_ENCRYPTION_KEY,
  // Azure DevOps Services unless set, e.g. to the local fake
  // (`pnpm fake:ado`, http://localhost:8790).
  AZURE_DEVOPS_URL: trimTrailingSlashes(process.env.AZURE_DEVOPS_URL ?? "https://dev.azure.com"),

  // Slack app. Optional: without the client id and secret (and
  // INTEGRATIONS_ENCRYPTION_KEY, which seals each workspace's bot token) the
  // Slack section answers 503.
  SLACK_CLIENT_ID: process.env.SLACK_CLIENT_ID ?? "",
  SLACK_CLIENT_SECRET: process.env.SLACK_CLIENT_SECRET ?? "",
  // Verifies /webhooks/slack (the app's Signing Secret). Without it every
  // event is refused.
  SLACK_SIGNING_SECRET: process.env.SLACK_SIGNING_SECRET ?? "",
  // Slack itself unless set, e.g. to the local fake
  // (`pnpm fake:slack`, http://localhost:8791).
  SLACK_URL: trimTrailingSlashes(process.env.SLACK_URL ?? "https://slack.com"),

  // Jira Cloud, through an Atlassian OAuth 2.0 (3LO) app. Optional: without
  // the client id and secret (and INTEGRATIONS_ENCRYPTION_KEY, which seals
  // each site's tokens) the Jira section answers 503. The secret also checks
  // /webhooks/jira deliveries.
  JIRA_CLIENT_ID: process.env.JIRA_CLIENT_ID ?? "",
  JIRA_CLIENT_SECRET: process.env.JIRA_CLIENT_SECRET ?? "",
  // Atlassian's sign-in and API hosts unless set, e.g. both to the local fake
  // (`pnpm fake:jira`, http://localhost:8792).
  JIRA_AUTH_URL: trimTrailingSlashes(process.env.JIRA_AUTH_URL ?? "https://auth.atlassian.com"),
  JIRA_API_URL: trimTrailingSlashes(process.env.JIRA_API_URL ?? "https://api.atlassian.com"),
  // The Shopify app (integrations/shopify): its client id and secret from the
  // Partner Dashboard. Optional: unset, /shopify is not served. Each shop's
  // Admin API access is sealed with INTEGRATIONS_ENCRYPTION_KEY, so the app
  // needs that too.
  SHOPIFY_API_KEY: process.env.SHOPIFY_API_KEY ?? "",
  SHOPIFY_API_SECRET: process.env.SHOPIFY_API_SECRET ?? "",
  // Linear OAuth app. Optional: without the client id and secret (and
  // INTEGRATIONS_ENCRYPTION_KEY, which seals each workspace's tokens) the
  // Linear section answers 503.
  LINEAR_CLIENT_ID: process.env.LINEAR_CLIENT_ID ?? "",
  LINEAR_CLIENT_SECRET: process.env.LINEAR_CLIENT_SECRET ?? "",
  // Verifies /webhooks/linear (the app's webhook signing secret). Without it
  // every event is refused, and status changes made in Linear stay there.
  LINEAR_WEBHOOK_SECRET: process.env.LINEAR_WEBHOOK_SECRET ?? "",
  // Linear's API unless set, e.g. to the local fake
  // (`pnpm fake:linear`, http://localhost:8792).
  LINEAR_API_URL: trimTrailingSlashes(process.env.LINEAR_API_URL ?? "https://api.linear.app"),

  // GitLab. On whenever INTEGRATIONS_ENCRYPTION_KEY is set: a Team's own
  // GitLab server connects with an access token pasted in Settings. Signing
  // in to gitlab.com with OAuth needs our OAuth application there too; its
  // redirect URI is <PUBLIC_API_URL>/api/integrations/gitlab/callback.
  GITLAB_CLIENT_ID: process.env.GITLAB_CLIENT_ID ?? "",
  GITLAB_CLIENT_SECRET: process.env.GITLAB_CLIENT_SECRET ?? "",
  // Where that app lives: gitlab.com unless set, e.g. to the local fake
  // (`pnpm fake:gitlab`, http://localhost:8793).
  GITLAB_URL: trimTrailingSlashes(process.env.GITLAB_URL ?? "https://gitlab.com"),

  // Webhooks (Settings -> Destinations -> Webhook) are on whenever
  // INTEGRATIONS_ENCRYPTION_KEY is set: it seals each endpoint's URL and
  // signing secret. They only go to public https addresses unless this is
  // "true", for a self-hosted Tellfix sending to n8n or the like on its own
  // network (http://n8n:5678/...). Leave it off on a shared deployment.
  WEBHOOKS_ALLOW_PRIVATE_URLS: process.env.WEBHOOKS_ALLOW_PRIVATE_URLS === "true",
  // A webhook whose reports failed for good this many times in a row is
  // paused until someone presses Resume (its Team's admins are emailed). 0
  // turns it off; unset or not a whole number, 20.
  WEBHOOK_AUTO_PAUSE_AFTER: parseAutoPauseAfter(process.env.WEBHOOK_AUTO_PAUSE_AFTER),

  // Shortcut is on whenever INTEGRATIONS_ENCRYPTION_KEY is set: a Team admin
  // pastes an API token, which it seals. Shortcut itself unless set, e.g. to
  // the local fake (`pnpm fake:shortcut`, http://localhost:8792), which
  // serves the API and the story pages from one address.
  SHORTCUT_URL: process.env.SHORTCUT_URL ? trimTrailingSlashes(process.env.SHORTCUT_URL) : "",

  // ClickUp OAuth app. Optional: without the client id and secret (and
  // INTEGRATIONS_ENCRYPTION_KEY, which seals each connection's token) the
  // ClickUp section answers 503 and the dashboard hides its Connect button.
  // The app's redirect URL is <PUBLIC_API_URL>/api/integrations/clickup/callback.
  CLICKUP_CLIENT_ID: process.env.CLICKUP_CLIENT_ID ?? "",
  CLICKUP_CLIENT_SECRET: process.env.CLICKUP_CLIENT_SECRET ?? "",
  // ClickUp itself unless set, e.g. to the local fake (`pnpm fake:clickup`,
  // http://localhost:8793), which serves the sign-in page, the API and the
  // task pages from one address.
  CLICKUP_URL: process.env.CLICKUP_URL ? trimTrailingSlashes(process.env.CLICKUP_URL) : "",

  // Trello OAuth 2.0 client, made on a Power-Up at https://trello.com/apps/admin.
  // Optional: without the client id and secret (and INTEGRATIONS_ENCRYPTION_KEY,
  // which seals each connection's tokens) the Trello section answers 503 and
  // the dashboard hides its Connect button. The client's callback URL is
  // <PUBLIC_API_URL>/api/integrations/trello/callback. The secret also checks
  // Trello's webhook signatures.
  TRELLO_CLIENT_ID: process.env.TRELLO_CLIENT_ID ?? "",
  TRELLO_CLIENT_SECRET: process.env.TRELLO_CLIENT_SECRET ?? "",
  TRELLO_PLUGIN_ID: process.env.TRELLO_PLUGIN_ID ?? "",
  TRELLO_PRIVACY_SECRET: process.env.TRELLO_PRIVACY_SECRET ?? "",
  // Atlassian's sign-in and Trello itself unless set, e.g. to the local fake
  // (`pnpm fake:trello`, http://localhost:8786), which serves the sign-in
  // page, the token endpoint, the API and the card pages from one address.
  TRELLO_URL: process.env.TRELLO_URL ? trimTrailingSlashes(process.env.TRELLO_URL) : "",

  // Asana OAuth app, made at https://app.asana.com/0/my-apps with granular
  // scopes (see ASANA_SCOPES in @tellfix/integrations). Optional: without the
  // client id and secret (and INTEGRATIONS_ENCRYPTION_KEY, which seals each
  // connection's tokens and each webhook's secret) the Asana section answers
  // 503 and the dashboard hides its Connect button. The app's redirect URL is
  // <PUBLIC_API_URL>/api/integrations/asana/callback. Status sync needs
  // Asana to reach <PUBLIC_API_URL>/webhooks/asana/... over HTTPS.
  ASANA_CLIENT_ID: process.env.ASANA_CLIENT_ID ?? "",
  ASANA_CLIENT_SECRET: process.env.ASANA_CLIENT_SECRET ?? "",
  // Asana itself unless set, e.g. to the local fake (`pnpm fake:asana`,
  // http://localhost:8802), which serves the sign-in page, the token
  // endpoint, the API and the task pages from one address.
  ASANA_URL: process.env.ASANA_URL ? trimTrailingSlashes(process.env.ASANA_URL) : "",

  // Zendesk global OAuth client (identifier `zdg-...`), made in a Zendesk
  // developer account and made global through the Marketplace portal.
  // Optional: without the client id and secret (and
  // INTEGRATIONS_ENCRYPTION_KEY, which seals each connection's token and each
  // webhook's signing secret) the Zendesk section answers 503 and the
  // dashboard hides its Connect button. The client's redirect URL is
  // <PUBLIC_API_URL>/api/integrations/zendesk/callback.
  ZENDESK_CLIENT_ID: process.env.ZENDESK_CLIENT_ID ?? "",
  ZENDESK_CLIENT_SECRET: process.env.ZENDESK_CLIENT_SECRET ?? "",
  // Every account's own https://<subdomain>.zendesk.com unless set, e.g. to
  // the local fake (`pnpm fake:zendesk`, http://localhost:8784), which serves
  // the sign-in page, the token endpoint, the API and the ticket pages of
  // every subdomain from one address.
  ZENDESK_URL: process.env.ZENDESK_URL ? trimTrailingSlashes(process.env.ZENDESK_URL) : "",

  // Intercom public app, made in the Intercom Developer Hub. Optional:
  // without the client id and secret (and INTEGRATIONS_ENCRYPTION_KEY, which
  // seals each connection's token) the Intercom section answers 503 and the
  // dashboard hides its Connect button. The app's redirect URL is
  // <PUBLIC_API_URL>/api/integrations/intercom/callback, and its webhooks go
  // to <PUBLIC_API_URL>/webhooks/intercom. The secret also checks Intercom's
  // webhook signatures. Workspaces in Intercom's US region only.
  INTERCOM_CLIENT_ID: process.env.INTERCOM_CLIENT_ID ?? "",
  INTERCOM_CLIENT_SECRET: process.env.INTERCOM_CLIENT_SECRET ?? "",
  INTERCOM_REVIEW_TEAM_ID: (process.env.INTERCOM_REVIEW_TEAM_ID ?? "").trim(),
  // app.intercom.com and api.intercom.io unless set, e.g. to the local fake
  // (`pnpm fake:intercom`, http://localhost:8785), which serves the sign-in
  // page, the token endpoint, the API and the conversation pages from one
  // address.
  INTERCOM_URL: process.env.INTERCOM_URL ? trimTrailingSlashes(process.env.INTERCOM_URL) : "",

  // Notion public integration ("Any workspace"), made in Notion's developer
  // portal. Optional: without the client id and secret (and
  // INTEGRATIONS_ENCRYPTION_KEY, which seals each connection's tokens) the
  // Notion section answers 503 and the dashboard hides its Connect button.
  // The integration's redirect URI is
  // <PUBLIC_API_URL>/api/integrations/notion/callback.
  NOTION_CLIENT_ID: process.env.NOTION_CLIENT_ID ?? "",
  NOTION_CLIENT_SECRET: process.env.NOTION_CLIENT_SECRET ?? "",
  // The verification token of the integration's one webhook subscription, to
  // <PUBLIC_API_URL>/webhooks/notion: it signs every event (X-Notion-Signature).
  // Notion sends it to that address when the subscription is made, and the
  // backend logs it. Without it status doesn't sync back from Notion.
  NOTION_WEBHOOK_TOKEN: process.env.NOTION_WEBHOOK_TOKEN ?? "",
  // Notion itself unless set, e.g. to the local fake (`pnpm fake:notion`,
  // http://localhost:8803), which serves the sign-in page, the token
  // endpoint, the API (under /v1) and the pages from one address.
  NOTION_URL: process.env.NOTION_URL ? trimTrailingSlashes(process.env.NOTION_URL) : "",

  // monday.com app, made in the monday Developer Center (OAuth 2.1 with PKCE;
  // scopes in MONDAY_SCOPES in @tellfix/integrations). Optional: without the
  // client id, client secret and signing secret (and
  // INTEGRATIONS_ENCRYPTION_KEY, which seals each connection's tokens) the
  // monday section answers 503 and the dashboard hides its Connect button. The
  // app's redirect URL is <PUBLIC_API_URL>/api/integrations/monday/callback.
  // The signing secret checks the JWT monday signs every webhook event with;
  // status sync needs monday to reach <PUBLIC_API_URL>/webhooks/monday/...
  MONDAY_CLIENT_ID: process.env.MONDAY_CLIENT_ID ?? "",
  MONDAY_CLIENT_SECRET: process.env.MONDAY_CLIENT_SECRET ?? "",
  MONDAY_SIGNING_SECRET: process.env.MONDAY_SIGNING_SECRET ?? "",
  // monday.com itself unless set, e.g. to the local fake (`pnpm fake:monday`,
  // http://localhost:8804), which serves the sign-in page, the token endpoint,
  // the API (under /v2) and the item pages from one address.
  MONDAY_URL: process.env.MONDAY_URL ? trimTrailingSlashes(process.env.MONDAY_URL) : "",

  // Basecamp (Basecamp 4) app, registered on 37signals Launchpad
  // (https://launchpad.37signals.com/integrations). Optional: without the
  // client id and client secret (and INTEGRATIONS_ENCRYPTION_KEY, which
  // seals each connection's tokens) the Basecamp section answers 503 and the
  // dashboard hides its Connect button. The app's redirect URL is
  // <PUBLIC_API_URL>/api/integrations/basecamp/callback; status sync needs
  // Basecamp to reach <PUBLIC_API_URL>/webhooks/basecamp/... over HTTPS.
  BASECAMP_CLIENT_ID: process.env.BASECAMP_CLIENT_ID ?? "",
  BASECAMP_CLIENT_SECRET: process.env.BASECAMP_CLIENT_SECRET ?? "",
  // Basecamp itself unless set, e.g. to the local fake (`pnpm fake:basecamp`,
  // http://localhost:8805), which serves Launchpad (the sign-in page, the
  // token endpoint and /authorization.json), the API (under /api) and the
  // to-do pages from one address.
  BASECAMP_URL: process.env.BASECAMP_URL ? trimTrailingSlashes(process.env.BASECAMP_URL) : "",

  // Wrike app, made in the Wrike App Console
  // (https://developers.wrike.com/oauth-20-authorization/).
  // Optional: without the client id and client secret (and
  // INTEGRATIONS_ENCRYPTION_KEY, which seals each connection's tokens and
  // makes its webhooks' secrets) the Wrike section answers 503 and the
  // dashboard hides its Connect button. The app's redirect URL is
  // <PUBLIC_API_URL>/api/integrations/wrike/callback; status sync needs Wrike
  // to reach <PUBLIC_API_URL>/webhooks/wrike/... on port 443.
  WRIKE_CLIENT_ID: process.env.WRIKE_CLIENT_ID ?? "",
  WRIKE_CLIENT_SECRET: process.env.WRIKE_CLIENT_SECRET ?? "",
  // Wrike itself unless set, e.g. to the local fake (`pnpm fake:wrike`,
  // http://localhost:8808), which serves the sign-in page, the token
  // endpoint, the API (under /api/v4, as the token's host) and task pages
  // from one address.
  WRIKE_URL: process.env.WRIKE_URL ? trimTrailingSlashes(process.env.WRIKE_URL) : "",

  // Teamwork (Teamwork.com Projects) app, made in the Teamwork Developer
  // Portal (https://apidocs.teamwork.com/guides/teamwork/app-login-flow).
  // Optional: without the client id and client secret (and
  // INTEGRATIONS_ENCRYPTION_KEY, which seals each connection's token and
  // makes its webhooks' signing tokens) the Teamwork section answers 503 and the
  // dashboard hides its Connect button. The app's redirect URL is
  // <PUBLIC_API_URL>/api/integrations/teamwork/callback; status sync needs a
  // paid Teamwork plan and Teamwork to reach <PUBLIC_API_URL>/webhooks/teamwork/...
  TEAMWORK_CLIENT_ID: process.env.TEAMWORK_CLIENT_ID ?? "",
  TEAMWORK_CLIENT_SECRET: process.env.TEAMWORK_CLIENT_SECRET ?? "",
  TEAMWORK_REVIEW_TEAM_ID: (process.env.TEAMWORK_REVIEW_TEAM_ID ?? "").trim(),
  // Teamwork itself unless set, e.g. to the local fake (`pnpm fake:teamwork`,
  // http://localhost:8809), which serves the sign-in page, the token endpoint,
  // the API (as the installation's site) and task pages from one address.
  TEAMWORK_URL: process.env.TEAMWORK_URL ? trimTrailingSlashes(process.env.TEAMWORK_URL) : "",

  // Accounts allowed past the paywall without a subscription (ours). Kept in
  // env rather than the codebase so access can be granted or revoked without a
  // deploy, and so no personal address is committed.
  BILLING_EXEMPT_EMAILS: (process.env.BILLING_EXEMPT_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean),
  // Kill switch for the paywall: "true" treats every Account as exempt, so
  // nobody is asked to pay. For running before payments are live; checkout
  // and webhooks still work, they are just never required. Without
  // DODO_API_KEY and every DODO_PRODUCT_* the paywall is off anyway (deps.ts).
  BILLING_DISABLED: process.env.BILLING_DISABLED === "true",

  // How long reports are kept: once a day, reports created more than this
  // many days ago are deleted, with their files, activity and deliveries
  // (lib/retention.ts). 0, the default, keeps every report forever. With
  // RETENTION_DRY_RUN=true the daily run only logs how many it would delete:
  // turn that on first, read the log, then turn it off.
  RETENTION_DAYS: wholeDays("RETENTION_DAYS"),
  RETENTION_DRY_RUN: process.env.RETENTION_DRY_RUN === "true",
  // Webhook event ids (the de-duplication ids billing and integrations keep
  // so a resent webhook is skipped) received more than this many days ago
  // are deleted by the same daily run, whatever RETENTION_DAYS says: senders
  // stop resending within days, and these are not customer data. Default 30;
  // 0 keeps them forever. RETENTION_DRY_RUN applies here too.
  WEBHOOK_EVENTS_RETENTION_DAYS: wholeDays("WEBHOOK_EVENTS_RETENTION_DAYS", 30),
} as const;
