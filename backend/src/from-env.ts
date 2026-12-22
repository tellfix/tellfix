import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { AppDeps, IngestRateLimit } from "./deps.ts";
import { getEmailer } from "./email/index.ts";
import type { Emailer } from "./email/types.ts";
import { env } from "./env.ts";
import type { IntegrationsOptions } from "./integrations/registry.ts";
import type { RetentionRunOptions } from "./lib/retention.ts";
import { getStorage } from "./storage/index.ts";
import type { Storage } from "./storage/types.ts";
import { getStore } from "./store/index.ts";
import { STORE_MODULES } from "./store/modules.ts";
import type { FullStore } from "./store/types.ts";
import { TRANSCRIPTION_PROVIDERS, type Transcriber } from "./transcription/index.ts";

/**
 * Everything `createApp` takes, from the environment (`src/env.ts`): what the
 * Node server and Azure Functions entries run. The store, file storage and
 * emailer are resolved lazily on first use, so callers such as `src/worker.ts`
 * can spread `...fromEnv()` and override individual drivers before first use
 * (e.g. with `DATABASE_DRIVER=custom`, `STORAGE_DRIVER=custom`, or
 * `EMAIL_DRIVER=cloudflare`).
 */
export function fromEnv(): AppDeps {
  return {
    store: lazyStore(getStore),
    storage: lazy<Storage>(getStorage),
    emailer: lazy<Emailer>(getEmailer),
    ...(env.TRANSCRIPTION_PROVIDER && { transcriber: transcriberFromEnv() }),
    integrations: integrationsFromEnv(),
    // Projects bring their own AI key; it is sealed with the integrations key.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY && { ai: { encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY } }),
    auth: {
      // Both, or Google sign-in is left out (env.ts lets the server boot without).
      ...(env.GOOGLE_ID &&
        env.GOOGLE_SECRET && { google: { clientId: env.GOOGLE_ID, clientSecret: env.GOOGLE_SECRET } }),
      emailMode: env.AUTH_EMAIL_MODE,
      allowedEmailDomains: env.AUTH_ALLOWED_EMAIL_DOMAINS,
      ...(env.AUTH_REVIEWER_EMAIL && {
        reviewer: {
          email: env.AUTH_REVIEWER_EMAIL,
          code: env.AUTH_REVIEWER_CODE,
          until: new Date(env.AUTH_REVIEWER_UNTIL),
        },
      }),
    },
    billing: {
      dodo: {
        apiKey: env.DODO_API_KEY,
        environment: env.DODO_ENVIRONMENT,
        products: {
          "starter:monthly": env.DODO_PRODUCT_STARTER_MONTHLY,
          "starter:annual": env.DODO_PRODUCT_STARTER_ANNUAL,
          "team:monthly": env.DODO_PRODUCT_TEAM_MONTHLY,
          "team:annual": env.DODO_PRODUCT_TEAM_ANNUAL,
          "agency:monthly": env.DODO_PRODUCT_AGENCY_MONTHLY,
          "agency:annual": env.DODO_PRODUCT_AGENCY_ANNUAL,
          "pro:monthly": env.DODO_PRODUCT_PRO_MONTHLY,
          "pro:annual": env.DODO_PRODUCT_PRO_ANNUAL,
          "business:monthly": env.DODO_PRODUCT_BUSINESS_MONTHLY,
          "business:annual": env.DODO_PRODUCT_BUSINESS_ANNUAL,
        },
      },
      webhookSecret: env.DODO_WEBHOOK_SECRET,
      exemptEmails: env.BILLING_EXEMPT_EMAILS,
      disabled: env.BILLING_DISABLED,
    },
    ...(env.SHOPIFY_API_KEY &&
      env.SHOPIFY_API_SECRET &&
      env.INTEGRATIONS_ENCRYPTION_KEY && {
        shopify: {
          apiKey: env.SHOPIFY_API_KEY,
          apiSecret: env.SHOPIFY_API_SECRET,
          encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
        },
      }),
    options: {
      secret: env.AUTH_SECRET,
      publicUrl: env.PUBLIC_API_URL,
      dashboardOrigin: env.DASHBOARD_ORIGIN,
      // Relative to the backend package (one level above src/ or dist/), not
      // the working directory, which differs between hosts.
      ...(env.DASHBOARD_DIR && {
        dashboardDir: resolve(fileURLToPath(new URL("..", import.meta.url)), env.DASHBOARD_DIR),
      }),
      marketingOrigins: env.MARKETING_ORIGINS,
      limits: {
        screenshotBytes: env.MAX_SCREENSHOT_BYTES,
        videoBytes: env.MAX_VIDEO_BYTES,
        sessionBytes: env.MAX_SESSION_BYTES,
        audioBytes: env.MAX_AUDIO_BYTES,
      },
      ...(env.EMAIL_REPLY_TO && { replyTo: env.EMAIL_REPLY_TO }),
      ingestRateLimit: ingestRateLimitFromEnv(),
      proxyTrust: env.TRUSTED_PROXY,
    },
  };
}

/** INGEST_RATE_LIMIT_*, as `options.ingestRateLimit` takes them: a max of 0
 *  turns that limit off. */
function ingestRateLimitFromEnv(): IngestRateLimit {
  const windowMs = env.INGEST_RATE_LIMIT_WINDOW_SECONDS * 1000;
  const rule = (max: number) => (max > 0 ? { max, windowMs } : null);
  return {
    perIp: rule(env.INGEST_RATE_LIMIT_PER_IP),
    perProject: rule(env.INGEST_RATE_LIMIT_PER_PROJECT),
  };
}

/** RETENTION_DAYS, WEBHOOK_EVENTS_RETENTION_DAYS and RETENTION_DRY_RUN, as
 *  `runRetention` takes them. */
export function retentionFromEnv(): RetentionRunOptions {
  const dryRun = env.RETENTION_DRY_RUN;
  return {
    reports: { days: env.RETENTION_DAYS, dryRun },
    webhookEvents: { days: env.WEBHOOK_EVENTS_RETENTION_DAYS, dryRun },
  };
}

/** TRANSCRIPTION_PROVIDER with its key and TRANSCRIPTION_MODEL. A provider
 *  that is unknown or missing its key fails each transcription, which marks
 *  that transcript failed, rather than the boot. */
export function transcriberFromEnv(): Transcriber {
  const name = env.TRANSCRIPTION_PROVIDER;
  const provider = Object.entries(TRANSCRIPTION_PROVIDERS).find(([key]) => key === name)?.[1];
  const fail = (message: string): Transcriber => ({
    transcribe: () => Promise.reject(new Error(message)),
  });
  if (!provider) {
    return fail(
      `Unknown TRANSCRIPTION_PROVIDER "${name}" — expected one of: ${Object.keys(TRANSCRIPTION_PROVIDERS).join(", ")}`,
    );
  }
  const apiKey = env[provider.keyVar];
  if (!apiKey) return fail(`TRANSCRIPTION_PROVIDER=${name} requires ${provider.keyVar}`);
  return provider.create({ apiKey, model: env.TRANSCRIPTION_MODEL });
}

function integrationsFromEnv(): IntegrationsOptions {
  const github = [
    env.GITHUB_APP_ID,
    env.GITHUB_APP_SLUG,
    env.GITHUB_APP_PRIVATE_KEY,
    env.GITHUB_APP_CLIENT_ID,
    env.GITHUB_APP_CLIENT_SECRET,
  ].every((v) => v !== "");
  return {
    ...(github && {
      github: {
        appId: env.GITHUB_APP_ID,
        slug: env.GITHUB_APP_SLUG,
        privateKey: env.GITHUB_APP_PRIVATE_KEY,
        clientId: env.GITHUB_APP_CLIENT_ID,
        clientSecret: env.GITHUB_APP_CLIENT_SECRET,
        webhookSecret: env.GITHUB_WEBHOOK_SECRET,
      },
    }),
    ...(env.INTEGRATIONS_ENCRYPTION_KEY && {
      azureDevops: { encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY, url: env.AZURE_DEVOPS_URL },
    }),
    // A bot token is stored, so Slack needs the key as well as its app.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY &&
      env.SLACK_CLIENT_ID &&
      env.SLACK_CLIENT_SECRET && {
        slack: {
          clientId: env.SLACK_CLIENT_ID,
          clientSecret: env.SLACK_CLIENT_SECRET,
          signingSecret: env.SLACK_SIGNING_SECRET,
          encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
          url: env.SLACK_URL,
        },
      }),
    // Tokens are stored, so Linear needs the key as well as its app.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY &&
      env.LINEAR_CLIENT_ID &&
      env.LINEAR_CLIENT_SECRET && {
        linear: {
          clientId: env.LINEAR_CLIENT_ID,
          clientSecret: env.LINEAR_CLIENT_SECRET,
          webhookSecret: env.LINEAR_WEBHOOK_SECRET,
          encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
          apiUrl: env.LINEAR_API_URL,
        },
      }),
    // A Team's own GitLab server needs only the key; gitlab.com's OAuth app
    // is used when its client id and secret are set.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY && {
      gitlab: {
        encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
        ...(env.GITLAB_CLIENT_ID &&
          env.GITLAB_CLIENT_SECRET && {
            clientId: env.GITLAB_CLIENT_ID,
            clientSecret: env.GITLAB_CLIENT_SECRET,
          }),
        url: env.GITLAB_URL,
        allowPrivateUrls: env.WEBHOOKS_ALLOW_PRIVATE_URLS,
      },
    }),
    // A token is stored, so ClickUp needs the key as well as its app.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY &&
      env.CLICKUP_CLIENT_ID &&
      env.CLICKUP_CLIENT_SECRET && {
        clickup: {
          clientId: env.CLICKUP_CLIENT_ID,
          clientSecret: env.CLICKUP_CLIENT_SECRET,
          encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
          ...(env.CLICKUP_URL && { url: env.CLICKUP_URL }),
        },
      }),
    // Tokens are stored (and refreshed), so Trello needs the key as well as its client.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY &&
      env.TRELLO_CLIENT_ID &&
      env.TRELLO_CLIENT_SECRET && {
        trello: {
          clientId: env.TRELLO_CLIENT_ID,
          clientSecret: env.TRELLO_CLIENT_SECRET,
          ...(env.TRELLO_PLUGIN_ID &&
            env.TRELLO_PRIVACY_SECRET && {
              privacy: { pluginId: env.TRELLO_PLUGIN_ID, secret: env.TRELLO_PRIVACY_SECRET },
            }),
          encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
          ...(env.TRELLO_URL && { url: env.TRELLO_URL }),
        },
      }),
    // Tokens are stored (and refreshed), so Asana needs the key as well as its app.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY &&
      env.ASANA_CLIENT_ID &&
      env.ASANA_CLIENT_SECRET && {
        asana: {
          clientId: env.ASANA_CLIENT_ID,
          clientSecret: env.ASANA_CLIENT_SECRET,
          encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
          ...(env.ASANA_URL && { url: env.ASANA_URL }),
        },
      }),
    // A token and webhook secrets are stored, so Zendesk needs the key as well as its client.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY &&
      env.ZENDESK_CLIENT_ID &&
      env.ZENDESK_CLIENT_SECRET && {
        zendesk: {
          clientId: env.ZENDESK_CLIENT_ID,
          clientSecret: env.ZENDESK_CLIENT_SECRET,
          encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
          ...(env.ZENDESK_URL && { url: env.ZENDESK_URL }),
        },
      }),
    // A token is stored, so Intercom needs the key as well as its app.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY &&
      env.INTERCOM_CLIENT_ID &&
      env.INTERCOM_CLIENT_SECRET && {
        intercom: {
          clientId: env.INTERCOM_CLIENT_ID,
          clientSecret: env.INTERCOM_CLIENT_SECRET,
          ...(env.INTERCOM_REVIEW_TEAM_ID && { reviewTeamId: env.INTERCOM_REVIEW_TEAM_ID }),
          encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
          ...(env.INTERCOM_URL && { url: env.INTERCOM_URL }),
        },
      }),
    // Tokens are stored (and refreshed), so Notion needs the key as well as its integration.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY &&
      env.NOTION_CLIENT_ID &&
      env.NOTION_CLIENT_SECRET && {
        notion: {
          clientId: env.NOTION_CLIENT_ID,
          clientSecret: env.NOTION_CLIENT_SECRET,
          encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
          ...(env.NOTION_WEBHOOK_TOKEN && { webhookToken: env.NOTION_WEBHOOK_TOKEN }),
          ...(env.NOTION_URL && { url: env.NOTION_URL }),
        },
      }),
    // Tokens are stored (and refreshed), and webhook events are checked with
    // the signing secret, so monday needs all of them as well as the key.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY &&
      env.MONDAY_CLIENT_ID &&
      env.MONDAY_CLIENT_SECRET &&
      env.MONDAY_SIGNING_SECRET && {
        monday: {
          clientId: env.MONDAY_CLIENT_ID,
          clientSecret: env.MONDAY_CLIENT_SECRET,
          signingSecret: env.MONDAY_SIGNING_SECRET,
          encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
          ...(env.MONDAY_URL && { url: env.MONDAY_URL }),
        },
      }),
    // Tokens are stored (and refreshed), so Basecamp needs the key too.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY &&
      env.BASECAMP_CLIENT_ID &&
      env.BASECAMP_CLIENT_SECRET && {
        basecamp: {
          clientId: env.BASECAMP_CLIENT_ID,
          clientSecret: env.BASECAMP_CLIENT_SECRET,
          encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
          ...(env.BASECAMP_URL && { url: env.BASECAMP_URL }),
        },
      }),
    // Tokens are stored (and refreshed), so Wrike needs the key too.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY &&
      env.WRIKE_CLIENT_ID &&
      env.WRIKE_CLIENT_SECRET && {
        wrike: {
          clientId: env.WRIKE_CLIENT_ID,
          clientSecret: env.WRIKE_CLIENT_SECRET,
          encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
          ...(env.WRIKE_URL && { url: env.WRIKE_URL }),
        },
      }),
    // Tokens are sealed and webhook signing tokens made with the key, so Teamwork needs it too.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY &&
      env.TEAMWORK_CLIENT_ID &&
      env.TEAMWORK_CLIENT_SECRET && {
        teamwork: {
          clientId: env.TEAMWORK_CLIENT_ID,
          clientSecret: env.TEAMWORK_CLIENT_SECRET,
          ...(env.TEAMWORK_REVIEW_TEAM_ID && { reviewTeamId: env.TEAMWORK_REVIEW_TEAM_ID }),
          encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
          ...(env.TEAMWORK_URL && { url: env.TEAMWORK_URL }),
        },
      }),
    ...(env.INTEGRATIONS_ENCRYPTION_KEY && {
      shortcut: { encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY, ...(env.SHORTCUT_URL && { url: env.SHORTCUT_URL }) },
    }),
    // Jira's tokens are stored too.
    ...(env.INTEGRATIONS_ENCRYPTION_KEY &&
      env.JIRA_CLIENT_ID &&
      env.JIRA_CLIENT_SECRET && {
        jira: {
          clientId: env.JIRA_CLIENT_ID,
          clientSecret: env.JIRA_CLIENT_SECRET,
          encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
          authUrl: env.JIRA_AUTH_URL,
          apiUrl: env.JIRA_API_URL,
        },
      }),
    ...(env.INTEGRATIONS_ENCRYPTION_KEY && {
      webhook: {
        encryptionKey: env.INTEGRATIONS_ENCRYPTION_KEY,
        allowPrivateUrls: env.WEBHOOKS_ALLOW_PRIVATE_URLS,
        autoPauseAfter: env.WEBHOOK_AUTO_PAUSE_AFTER,
      },
    }),
  };
}

/** An object that forwards every property to `get()`'s result at the moment
 *  it is read, methods bound to it. */
function lazy<T extends object>(get: () => T): T {
  return new Proxy({} as T, {
    get(_target, key) {
      const real = get();
      const value: unknown = Reflect.get(real, key);
      return typeof value === "function" ? value.bind(real) : value;
    },
  });
}

/** A full store whose modules resolve through `get()` on each call: how an
 *  entry gives each request its own store (the Workers entry, `src/worker.ts`). */
export function lazyStore(get: () => FullStore): FullStore {
  const modules = Object.fromEntries(STORE_MODULES.map((name) => [name, lazy(() => get()[name])]));
  return {
    ...modules,
    projects: lazy(() => get().projects),
    issues: lazy(() => get().issues),
  } as FullStore;
}
