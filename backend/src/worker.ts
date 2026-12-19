import { AsyncLocalStorage } from "node:async_hooks";

import type { Hono } from "hono";

import { createApp, createDailyJob, createRetryJob } from "./create-app.ts";
import { connectPostgres } from "./db/connect.ts";
import { type SendEmailBinding, workersEmailer } from "./email/cloudflare.ts";
import type { Emailer } from "./email/types.ts";
import { env } from "./env.ts";
import { fromEnv, lazyStore, retentionFromEnv } from "./from-env.ts";
import { runRetention } from "./lib/retention.ts";
import { serveThenCleanUp, type WorkerContext } from "./runtime/workers.ts";
import { R2BucketStorage, type R2BucketLike } from "./storage/r2-bucket.ts";
import { createPostgresStore } from "./store/postgres.ts";
import type { FullStore } from "./store/types.ts";
import type { AppEnv } from "./types.ts";

// Cloudflare Workers entry (wrangler.jsonc). The same app the Node server and
// Azure Functions run, with Postgres reached through Hyperdrive and files in
// an R2 bucket. Vars and secrets arrive as process.env (nodejs_compat), so
// env.ts reads them as on any host; DATABASE_DRIVER and STORAGE_DRIVER are
// `custom` because this file builds the store and the storage itself.

interface Bindings {
  /** Hyperdrive in front of the Postgres database. */
  HYPERDRIVE: { connectionString: string };
  /** The bucket that holds screenshots, recordings, sessions and audio. */
  FILES: R2BucketLike;
  /** Cloudflare Email Sending, used when EMAIL_DRIVER=cloudflare. */
  EMAIL?: SendEmailBinding;
}

// A Worker may not reuse one request's socket in another, so each request gets
// its own connection (Hyperdrive pools the real ones) and its own store.
const requestStore = new AsyncLocalStorage<FullStore>();

function currentStore(): FullStore {
  const store = requestStore.getStore();
  if (!store) throw new Error("The store was used outside a request");
  return store;
}

/** The crons in wrangler.jsonc `triggers`; `scheduled` tells them apart. */
export const RETRY_CRON = "* * * * *";
export const RETENTION_CRON = "30 3 * * *";

let app: Hono<AppEnv> | null = null;
let retryJob: (() => Promise<{ tried: number; sent: number }>) | null = null;
let dailyJob: (() => Promise<void>) | null = null;

// EMAIL_DRIVER=cloudflare sends through the Worker's send_email binding; any
// other driver is the env-built one (console or Resend), as on other hosts.
function withEmailer(emailer: Emailer | undefined): { emailer?: Emailer } {
  return emailer ? { emailer } : {};
}

function depsFor(bindings: Bindings) {
  const base = fromEnv();
  return {
    ...base,
    ...withEmailer(workersEmailer(env.EMAIL_DRIVER, bindings.EMAIL, env.EMAIL_FROM)),
    store: lazyStore(currentStore),
    storage: new R2BucketStorage(bindings.FILES, { publicUrl: env.PUBLIC_API_URL }),
    // Cloudflare Workers always runs behind Cloudflare's edge, which sets CF-Connecting-IP.
    options: { ...base.options, trustedProxy: "cloudflare" as const },
  };
}

function appFor(bindings: Bindings): Hono<AppEnv> {
  app ??= createApp(depsFor(bindings));
  return app;
}

function retryJobFor(bindings: Bindings) {
  retryJob ??= createRetryJob(depsFor(bindings));
  return retryJob;
}

function dailyJobFor(bindings: Bindings) {
  dailyJob ??= createDailyJob(depsFor(bindings));
  return dailyJob;
}

export default {
  fetch(request: Request, bindings: Bindings, ctx: WorkerContext): Promise<Response> {
    const db = connectPostgres(bindings.HYPERDRIVE.connectionString, { max: 5, fetch_types: false });
    const served = appFor(bindings);
    return requestStore.run(createPostgresStore(db), () =>
      serveThenCleanUp(
        ctx,
        async (scoped) => served.fetch(request, bindings, { ...scoped, props: scoped.props }),
        () => db.$client.end(),
      ),
    );
  },

  /** The Cron Triggers in wrangler.jsonc, one event per cron (both fire at
   *  03:30). RETENTION_CRON, daily: integration upkeep (src/jobs.ts: refreshing
   *  Jira's webhooks, which never throws), then delete (or with
   *  RETENTION_DRY_RUN, count) the reports past RETENTION_DAYS and the webhook
   *  event ids past WEBHOOK_EVENTS_RETENTION_DAYS. Every other one, RETRY_CRON each minute:
   *  try the deliveries that are due again (integrations/retry.ts). A failure
   *  throws, so Cloudflare records the run as failed. */
  async scheduled(controller: { cron: string }, bindings: Bindings): Promise<void> {
    if (controller.cron === RETENTION_CRON) {
      const db = connectPostgres(bindings.HYPERDRIVE.connectionString, { max: 2, fetch_types: false });
      const store = createPostgresStore(db);
      try {
        await requestStore.run(store, dailyJobFor(bindings));
        await runRetention(
          store,
          new R2BucketStorage(bindings.FILES, { publicUrl: env.PUBLIC_API_URL }),
          retentionFromEnv(),
        );
      } finally {
        await db.$client.end();
      }
      return;
    }
    const db = connectPostgres(bindings.HYPERDRIVE.connectionString, { max: 5, fetch_types: false });
    try {
      const { tried, sent } = await requestStore.run(createPostgresStore(db), retryJobFor(bindings));
      if (tried > 0) console.log(`[integrations] retried ${tried} deliveries, ${sent} sent`);
    } finally {
      await db.$client.end().catch((err: unknown) => console.error("[worker] cleanup failed:", err));
    }
  },
};
