import { DEFAULT_INGEST_LIMITS, type IngestLimits } from "@tellfix/server";
import type { EmailSignInMode } from "@tellfix/shared";

import { isReviewerCode, isReviewerEmail, type ReviewerSignIn } from "./auth/reviewer.ts";
import { ConsoleEmailer } from "./email/console.ts";
import type { Emailer } from "./email/types.ts";
import { createIntegrations, type Integrations, type IntegrationsOptions } from "./integrations/registry.ts";
import { DEFAULT_TRIAL_TRANSCRIPTION_CAP } from "./lib/billing.ts";
import { billingConfigured, ingestUsageEvent, missingProducts, type DodoSettings } from "./lib/dodo.ts";
import { openAiEmbedder, type Embedder } from "./lib/embeddings.ts";
import { memoryHitCounter, type HitCounter, type ProxyTrust, type RateRule } from "./lib/rate-limit.ts";
import type { ShopifyOptions } from "./lib/shopify.ts";
import type { Storage } from "./storage/types.ts";
import type { AuthStore, BillingStore, Store } from "./store/types.ts";
import type { Transcriber } from "./transcription/index.ts";

export type { ProxyTrust };

/** Settings every deployment has. */
export interface AppOptions {
  /** Signs sessions and the public file links in tickets (`openssl rand -base64 32`). */
  secret: string;
  /** Where this API is reachable, e.g. `https://api.feedback.example.com`. */
  publicUrl: string;
  /** Where the dashboard is: CORS for /api, and the links in emails and tickets. */
  dashboardOrigin: string;
  /** A built dashboard for this API to serve itself, as an absolute path. */
  dashboardDir?: string;
  /** Origins allowed to POST /waitlist (the marketing site). Default none. */
  marketingOrigins?: readonly string[];
  /** Upload caps in bytes; `DEFAULT_INGEST_LIMITS` for any left out. */
  limits?: Partial<IngestLimits>;
  /** Reply-To on every email sent. */
  replyTo?: string;
  /** How long to wait for one transcription before marking it failed and
   *  delivering the ticket without it. Default `DEFAULT_TRANSCRIPTION_TIMEOUT_MS`. */
  transcriptionTimeoutMs?: number;
  /** Caps on `POST /ingest`, counted in the store's `rateLimits` module
   *  (in memory, per instance, without one); `null` turns one off.
   *  Default `DEFAULT_INGEST_RATE_LIMIT`. */
  ingestRateLimit?: Partial<IngestRateLimit>;
  /** How `clientIp()` finds who is asking. Default `{ mode: "none" }`
   *  (ignores proxy headers and uses the socket peer address). */
  proxyTrust?: ProxyTrust;
}

/** How many reports `/ingest` takes before it answers 429. */
export interface IngestRateLimit {
  /** From one client IP, whatever the project. Checked before the upload is
   *  read, so a flood costs little. Requests with no known IP skip it. */
  perIp: RateRule | null;
  /** Into one project, from everywhere: caps what a leaked key can store. */
  perProject: RateRule | null;
}

/** Far above what people send by hand (a tester sends a few a minute), far
 *  below what a script does. */
export const DEFAULT_INGEST_RATE_LIMIT: IngestRateLimit = {
  perIp: { max: 60, windowMs: 10 * 60_000 },
  perProject: { max: 1000, windowMs: 10 * 60_000 },
};

/** Three minutes: far longer than a hosted Whisper takes for the longest
 *  recording the widget sends, short enough that a hung call doesn't keep a
 *  ticket from its tracker (or, on Azure, the `/ingest` response) for long. */
const DEFAULT_TRANSCRIPTION_TIMEOUT_MS = 3 * 60_000;

/** Signing in to the dashboard (Auth.js). Needs a store with `auth`. */
export interface AuthOptions {
  /** Google sign-in; left out, it isn't offered. */
  google?: { clientId: string; clientSecret: string };
  /** What a sign-in email carries: a link, a 6-digit code, or both. Default
   *  "link". "off" offers no email sign-in, so it needs `google`. */
  emailMode?: EmailSignInMode;
  /** Only addresses on these domains, plus anyone a Team invites, may sign
   *  in. Empty lets anyone in, which a store without `teams` refuses. */
  allowedEmailDomains?: readonly string[];
  /** The account app directories' reviewers sign in to, with a fixed code and
   *  no email until `until` (auth/reviewer.ts). Needs emailMode "code" or
   *  "both". */
  reviewer?: ReviewerSignIn;
}

/** The paywall, over Dodo Payments. Needs a store with `billing`. */
export interface BillingOptions {
  dodo: DodoSettings;
  /** Verifies /webhooks/dodo. Without it every event is refused. */
  webhookSecret?: string;
  /** Accounts let past the paywall without paying, lower-cased. */
  exemptEmails?: readonly string[];
  /** Nobody is asked to pay; checkout and webhooks still work. Also the case,
   *  whatever this says, while `dodo` has no API key or lacks a product id:
   *  nobody could pay, so nobody is asked to. */
  disabled?: boolean;
  /** Per-trial transcription soft cap (default 100 recordings). */
  trialTranscriptionCap?: number;
  /** Sends one billable report to Dodo's meter. Default: Dodo's events API
   *  (ingestUsageEvent); tests pass a recorder. */
  reportUsage?: ReportUsage;
}

/** Sends one billable report to the payment provider's usage meter. */
export type ReportUsage = (
  dodo: DodoSettings,
  event: { eventId: string; customerId: string; timestamp: Date; projectId: string },
) => Promise<void>;

/** Duplicate detection by what reports mean, each project with its own
 *  OpenAI key (bring your own: nothing is billed to the deployment). Needs a
 *  store with `triage`, which keeps the vectors. */
export interface AiOptions {
  /** Seals the keys projects save (`openssl rand -base64 32`); the same one
   *  INTEGRATIONS_ENCRYPTION_KEY gives integrations. */
  encryptionKey: string;
  /** Default: OpenAI's text-embedding-3-small. */
  embedder?: Embedder;
}

/** What a backend is built from: `createApp(deps)`. Only `store`, `storage`
 *  and `options` are required; each part left out turns its feature off. */
export interface AppDeps {
  /** The core, plus whichever modules it has. Routes for a module mount only
   *  when the store has it. */
  store: Store;
  storage: Storage;
  /** Default: logs each email instead of sending it. */
  emailer?: Emailer;
  /** Default: none, and reports arrive without a transcript. */
  transcriber?: Transcriber;
  /** Default: no tracker is configured. */
  integrations?: IntegrationsOptions;
  /** Default: no sign-in, so no dashboard API: only ingest, files and webhooks. */
  auth?: AuthOptions;
  /** Default: no paywall. */
  billing?: BillingOptions;
  /** The Shopify app (routes/shopify.ts). Default: none, and /shopify is not
   *  served. Needs `auth` and a store with the tokens, shopify and retention
   *  modules. */
  shopify?: ShopifyOptions;
  /** Default: projects can't save an AI key, and duplicates are found by
   *  heuristics alone. */
  ai?: AiOptions;
  options: AppOptions;
}

/** The deps as routes see them (`c.get("deps")`): defaults filled in, and
 *  sign-in and billing present only when both the setting and the store
 *  module are. */
export interface Deps {
  store: Store;
  storage: Storage;
  emailer: Emailer;
  transcriber: Transcriber | null;
  integrations: Integrations;
  auth: ResolvedAuth | null;
  billing: ResolvedBilling | null;
  shopify: ShopifyOptions | null;
  ai: { encryptionKey: string; embedder: Embedder } | null;
  /** Where rate limits count: the store's `rateLimits`, shared by every
   *  instance; without it, this instance's memory. */
  hitCounter: HitCounter;
  options: ResolvedOptions;
}

export interface ResolvedAuth {
  store: AuthStore;
  google: { clientId: string; clientSecret: string } | null;
  emailMode: EmailSignInMode;
  allowedEmailDomains: readonly string[];
  reviewer: ReviewerSignIn | null;
}

export interface ResolvedBilling {
  store: BillingStore;
  dodo: DodoSettings;
  webhookSecret: string;
  exemptEmails: readonly string[];
  /** The reviewers' account (auth/reviewer.ts), also let past the paywall: a
   *  reviewer can't pay, and it holds demo data only. After its code stops
   *  working, sign-in codes for it go to our inbox, so no one else gets in. */
  reviewerEmail: string | null;
  /** Nobody is asked to pay: switched off, or Dodo isn't configured. */
  disabled: boolean;
  /** Maximum Whisper transcriptions allowed per cardless free trial. */
  trialTranscriptionCap: number;
  reportUsage: ReportUsage;
}

export interface ResolvedOptions extends AppOptions {
  marketingOrigins: readonly string[];
  limits: IngestLimits;
  transcriptionTimeoutMs: number;
  ingestRateLimit: IngestRateLimit;
  proxyTrust: ProxyTrust;
}

/** Fills in defaults and refuses combinations that cannot work. */
export function resolveDeps(deps: AppDeps): Deps {
  const { store, options } = deps;
  if (!options.secret) throw new Error("createApp needs options.secret");

  let auth: ResolvedAuth | null = null;
  if (deps.auth) {
    if (!store.auth) throw new Error("Sign-in (deps.auth) needs a store with the auth module");
    const allowedEmailDomains = deps.auth.allowedEmailDomains ?? [];
    // Without Teams there is no one to keep apart: every signed-in Account
    // sees every project. That is only safe for a known set of people.
    if (!store.teams && allowedEmailDomains.length === 0) {
      throw new Error(
        "A store without the teams module shows every project to everyone who signs in: set auth.allowedEmailDomains",
      );
    }
    const emailMode = deps.auth.emailMode ?? "link";
    if (emailMode === "off" && !deps.auth.google) {
      throw new Error('Sign-in with email off (emailMode "off") needs Google: set auth.google');
    }
    const { reviewer } = deps.auth;
    if (reviewer && emailMode !== "code" && emailMode !== "both") {
      throw new Error('A reviewer account signs in with a code: set emailMode "code" or "both"');
    }
    if (reviewer && !isReviewerCode(reviewer.code)) {
      throw new Error("The reviewer's code must be 6 digits, the length the login page takes");
    }
    const reviewerEmail = reviewer?.email.trim().toLowerCase() ?? "";
    if (reviewer && !isReviewerEmail(reviewerEmail)) {
      throw new Error(
        `The reviewer's address must be a plain address like reviewer@example.com; got "${reviewer.email}"`,
      );
    }
    if (reviewer && Number.isNaN(reviewer.until.getTime())) {
      throw new Error("The reviewer's code needs a date to stop working (until)");
    }
    auth = {
      store: store.auth,
      google: deps.auth.google ?? null,
      emailMode,
      allowedEmailDomains,
      reviewer: reviewer ? { ...reviewer, email: reviewerEmail } : null,
    };
  }

  let billing: ResolvedBilling | null = null;
  if (deps.billing) {
    if (!store.billing) throw new Error("Billing (deps.billing) needs a store with the billing module");
    const disabled = deps.billing.disabled ?? false;
    // A paywall whose checkout can't take a payment would lock everyone out.
    const sellable = billingConfigured(deps.billing.dodo);
    if (!disabled && !sellable) {
      const missing = deps.billing.dodo.apiKey === "" ? ["DODO_API_KEY"] : missingProducts(deps.billing.dodo);
      console.warn(`[billing] Dodo Payments is not configured (missing ${missing.join(", ")}): the paywall is off`);
    }
    billing = {
      store: store.billing,
      dodo: deps.billing.dodo,
      webhookSecret: deps.billing.webhookSecret ?? "",
      exemptEmails: deps.billing.exemptEmails ?? [],
      reviewerEmail: auth?.reviewer?.email ?? null,
      disabled: disabled || !sellable,
      trialTranscriptionCap: deps.billing.trialTranscriptionCap ?? DEFAULT_TRIAL_TRANSCRIPTION_CAP,
      reportUsage: deps.billing.reportUsage ?? ingestUsageEvent,
    };
  }

  let shopify: ShopifyOptions | null = null;
  if (deps.shopify) {
    if (!auth || !store.tokens || !store.shopify || !store.retention) {
      throw new Error(
        "The Shopify app (deps.shopify) needs sign-in (deps.auth) and a store with the tokens, shopify and retention modules",
      );
    }
    if (!deps.shopify.apiKey || !deps.shopify.apiSecret || !deps.shopify.encryptionKey) {
      throw new Error("The Shopify app needs its apiKey, apiSecret and an encryptionKey to seal each shop's access");
    }
    shopify = deps.shopify;
  }

  const proxyTrust = options.proxyTrust ?? { mode: "none" };
  if (proxyTrust.mode === "forwarded" && (!Number.isInteger(proxyTrust.hops) || proxyTrust.hops < 1)) {
    throw new Error(`options.proxyTrust.hops must be a positive whole number; got ${String(proxyTrust.hops)}`);
  }

  return {
    store,
    storage: deps.storage,
    emailer: deps.emailer ?? new ConsoleEmailer(),
    transcriber: deps.transcriber ?? null,
    integrations: createIntegrations(deps.integrations, { publicUrl: options.publicUrl }),
    auth,
    billing,
    shopify,
    ai:
      deps.ai && store.triage
        ? { encryptionKey: deps.ai.encryptionKey, embedder: deps.ai.embedder ?? openAiEmbedder }
        : null,
    hitCounter: store.rateLimits ?? memoryHitCounter(),
    options: {
      ...options,
      marketingOrigins: options.marketingOrigins ?? [],
      limits: { ...DEFAULT_INGEST_LIMITS, ...options.limits },
      transcriptionTimeoutMs: options.transcriptionTimeoutMs ?? DEFAULT_TRANSCRIPTION_TIMEOUT_MS,
      ingestRateLimit: { ...DEFAULT_INGEST_RATE_LIMIT, ...options.ingestRateLimit },
      proxyTrust,
    },
  };
}
