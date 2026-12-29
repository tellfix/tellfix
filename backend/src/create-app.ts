import { authHandler, initAuthConfig } from "@hono/auth-js";
import { Hono } from "hono";
import { cors } from "hono/cors";

import { createAuthConfig, pinAuthOrigin } from "./auth/config.ts";
import { resolveDeps, type AppDeps } from "./deps.ts";
import { retryDueDeliveries } from "./integrations/retry.ts";
import { runDailyJobs } from "./jobs.ts";
import { apiAuth } from "./middleware/apiAuth.ts";
import { requireSubscription } from "./middleware/requireSubscription.ts";
import { authError, AUTH_ERROR_PATH } from "./routes/auth-error.ts";
import { billing } from "./routes/billing.ts";
import { issueCommentsRoute, projectTagsRoute } from "./routes/collaboration.ts";
import { dashboardRoute } from "./routes/dashboard.ts";
import { destinationsRoute } from "./routes/destinations.ts";
import { createExtensionRoute } from "./routes/extension.ts";
import { featuresRoute } from "./routes/features.ts";
import { filesRoute } from "./routes/files.ts";
import { health } from "./routes/health.ts";
import { importRoute } from "./routes/import.ts";
import { ingest } from "./routes/ingest.ts";
import { integrationsRoute } from "./routes/integrations.ts";
import { invitesRoute } from "./routes/invites.ts";
import { issueDeliveriesRoute, issueFeatureRoute, issuesRoute, triageRoute } from "./routes/issues.ts";
import { me } from "./routes/me.ts";
import { createMcpRoute, wellKnownRoute } from "./routes/mcp.ts";
import { connectRoute } from "./routes/mcp-oauth.ts";
import { createOauthRoute } from "./routes/oauth.ts";
import { portalRoute } from "./routes/portal.ts";
import { projectsRoute } from "./routes/projects.ts";
import { publicFiles } from "./routes/public-files.ts";
import { createShopifyRoute, SHOPIFY_PATH } from "./routes/shopify.ts";
import { reviewLinksRoute } from "./routes/review-links.ts";
import { savedViewsRoute } from "./routes/saved-views.ts";
import { issueShareRoute, sharedRoute } from "./routes/shares.ts";
import { signInOptions } from "./routes/sign-in-options.ts";
import { teamsRoute } from "./routes/teams.ts";
import { cliRoute, tokensRoute } from "./routes/tokens.ts";
import { triageRulesRoute } from "./routes/triage-rules.ts";
import { unsubscribeRoute } from "./routes/unsubscribe.ts";
import { createWaitlistRoute } from "./routes/waitlist.ts";
import {
  asanaWebhook,
  intercomWebhook,
  zendeskWebhook,
  azureDevopsWebhook,
  basecampWebhook,
  clickupWebhook,
  dodoWebhook,
  githubWebhook,
  gitlabWebhook,
  jiraWebhook,
  linearWebhook,
  mondayWebhook,
  notionWebhook,
  shortcutWebhook,
  slackWebhook,
  teamworkWebhook,
  trelloWebhook,
  wrikeWebhook,
} from "./routes/webhooks.ts";
import type { AppEnv } from "./types.ts";

export type { AppDeps, AppOptions, AuthOptions, BillingOptions, ProxyTrust } from "./deps.ts";

/** API paths any origin may call: OAuth's, which take no cookie. */
const OPEN_CORS_PATHS = new Set(["/api/oauth/register", "/api/oauth/token", "/api/oauth/revoke"]);

/**
 * A Tellfix backend from parts: a web-standard Hono app over the given
 * store, file storage and settings. Everything it uses comes from `deps`, so
 * two apps in one process share nothing.
 *
 * What is served follows from what is given. Ingest, file links and health
 * always; the dashboard API with `auth` (and a store with the auth module);
 * then each optional store module's routes when the store has it: teams and
 * invites, triage, features, integrations, waitlist, API tokens with the
 * CLI's login, the MCP server and the browser extension's reports, and
 * review links. Billing needs both `billing` and the store's billing module,
 * and adds the paywall. The Shopify app needs `shopify`, sign-in and the
 * store's tokens, shopify and retention modules.
 */
export function createApp(input: AppDeps): Hono<AppEnv> {
  const deps = resolveDeps(input);
  const { store, options } = deps;
  const app = new Hono<AppEnv>();

  app.use("*", async (c, next) => {
    c.set("deps", deps);
    c.set("store", store);
    await next();
  });

  // Public routes (before the auth gate).
  app.route("/health", health);
  // Public widget ingest - auth is project key + origin allowlist, not a session.
  // The browser extension's reports come in with a token (/api/extension).
  app.route("/ingest", ingest);
  // Public signed file links, embedded in external tickets (GitHub issue bodies).
  app.route("/f", publicFiles);
  // Public signed one-click unsubscribe links for automated reporter emails.
  app.route("/unsubscribe", unsubscribeRoute);
  // Public marketing waitlist capture - CORS-scoped to the marketing origins.
  if (store.waitlist) app.route("/waitlist", createWaitlistRoute(options.marketingOrigins));
  // Public webhooks - authenticated by signature, not by a session, so they
  // must sit before the auth gate.
  if (deps.billing) app.route("/webhooks", dodoWebhook);
  if (store.integrations) {
    app.route("/webhooks", githubWebhook);
    app.route("/webhooks", azureDevopsWebhook);
    app.route("/webhooks", slackWebhook);
    app.route("/webhooks", jiraWebhook);
    app.route("/webhooks", linearWebhook);
    app.route("/webhooks", shortcutWebhook);
    app.route("/webhooks", gitlabWebhook);
    app.route("/webhooks", clickupWebhook);
    app.route("/webhooks", trelloWebhook);
    app.route("/webhooks", asanaWebhook);
    app.route("/webhooks", zendeskWebhook);
    app.route("/webhooks", intercomWebhook);
    app.route("/webhooks", notionWebhook);
    app.route("/webhooks", mondayWebhook);
    app.route("/webhooks", basecampWebhook);
    app.route("/webhooks", wrikeWebhook);
    app.route("/webhooks", teamworkWebhook);
  }

  const { auth } = deps;
  if (auth) {
    // Dashboard SPA CORS scoped to /api/* only (credentials:true for the JWT
    // cookie). /ingest is cross-origin from arbitrary customer sites and sets
    // its own CORS.
    //
    // Except OAuth's cookieless endpoints, which a browser-based MCP client
    // (MCP Inspector, vscode.dev) calls from its own origin: any origin, no
    // credentials. /authorize is a page the browser navigates to, so needs none.
    const dashboardCors = cors({
      origin: options.dashboardOrigin,
      credentials: true,
      // how a page of a project's issues says how many matched and where the next
      // starts, and what an export's file is called
      exposeHeaders: ["X-Total-Count", "X-Next-Cursor", "Content-Disposition"],
    });
    const openCors = cors({ origin: "*" });
    app.use("/api/*", (c, next) => (OPEN_CORS_PATHS.has(c.req.path) ? openCors(c, next) : dashboardCors(c, next)));
    app.use("/api/auth/*", pinAuthOrigin(options.publicUrl));
    app.use("*", initAuthConfig(createAuthConfig(deps, auth)));
    // Auth.js endpoints: /api/auth/signin, /callback/google, /session, ...
    app.use("/api/auth/*", authHandler());
    // How email sign-in works here (link, code or both), for the login page.
    app.route("/api/sign-in-options", signInOptions);
    // Public guest report share links: token-gated, no session. Read-only,
    // except for guest comments on a link that allows them.
    if (store.shares) app.route("/api/shared", sharedRoute);
    // Public opt-in per-project voting portal and roadmap: slug-gated, no session.
    if (store.features) app.route("/api/portal", portalRoute);
    // Public: where a failed sign-in lands before it is sent on to the dashboard.
    app.route(AUTH_ERROR_PATH, authError);

    // `tellfix login`: the CLI's side of it, before anyone is signed in. And
    // the MCP server, which takes API tokens only, with the OAuth metadata
    // that lets an MCP client get one (routes/mcp.ts).
    if (store.tokens) {
      app.route("/api/oauth", createOauthRoute());
      app.route("/.well-known", wellKnownRoute);
      app.route("/mcp", createMcpRoute(app));
    }

    // The Shopify app: its install, its page in the Shopify admin and
    // Shopify's webhooks, each signed by Shopify rather than by a session.
    if (deps.shopify) app.route(SHOPIFY_PATH, createShopifyRoute(deps.shopify));

    // Everything else under /api requires a valid session, or an API token
    // where the store keeps them.
    app.use("/api/*", apiAuth());

    // Session-only, no subscription needed: the dashboard shell has to render
    // for an unpaid Account, and checkout is how it stops being unpaid. Gating
    // these would leave the paywall with no exit. Invites likewise: joining a
    // paying Team is the other way in.
    app.route("/api/me", me);
    if (deps.billing) app.route("/api/billing", billing);
    if (store.teams) app.route("/api/invites", invitesRoute);
    // Answering a CLI login and managing tokens, for the same reason: someone
    // joining a paying Team may log their CLI in before they have a plan.
    // Dashboard session only (sessionOnly).
    if (store.tokens) {
      app.route("/api/cli", cliRoute);
      app.route("/api/tokens", tokensRoute);
      app.route("/api/connect", connectRoute);
      // Reports from the browser extension, with its token. Before the
      // paywall like /ingest: a lapsed plan locks the dashboard, it does not
      // drop reports.
      app.route("/api/extension", createExtensionRoute());
    }

    // The paywall. Registered AFTER the open routes above, so their handlers
    // have already answered by the time this is reached - which is why this
    // can be a blanket /api/* rather than a list of prefixes. A prefix list is
    // easy to get wrong: "/api/projects/*" does not match "/api/projects"
    // itself, so the list endpoint would have slipped through ungated.
    if (deps.billing) app.use("/api/*", requireSubscription);
    app.route("/api/projects", projectsRoute);
    app.route("/api/projects", importRoute);
    app.route("/api/issues", issuesRoute);
    app.route("/api/files", filesRoute);
    if (store.triage) {
      app.route("/api/issues", triageRoute);
      app.route("/api/projects", triageRulesRoute);
    }
    if (store.collaboration) {
      app.route("/api/projects", projectTagsRoute);
      app.route("/api/projects", savedViewsRoute);
      app.route("/api/issues", issueCommentsRoute);
    }
    if (store.features) {
      // /api/projects/:projectId/features and /api/features/:id
      app.route("/api", featuresRoute);
      app.route("/api/issues", issueFeatureRoute);
    }
    if (store.integrations) {
      app.route("/api/projects", destinationsRoute);
      app.route("/api/issues", issueDeliveriesRoute);
      app.route("/api/integrations", integrationsRoute);
    }
    if (store.teams) app.route("/api/teams", teamsRoute);
    // /api/projects/:id/review-links. Not a plan of its own: any project on a
    // paying Team has them.
    if (store.reviewLinks) app.route("/api/projects", reviewLinksRoute);
    if (store.shares) app.route("/api/issues", issueShareRoute);
  }

  // The dashboard, on deployments that serve it from the API. Last, so every
  // API route above answers first.
  if (options.dashboardDir) app.route("/", dashboardRoute(options.dashboardDir));

  return app;
}

/**
 * The retry job over the same parts as `createApp`: one run tries the
 * deliveries that are due (integrations/retry.ts). A host runs it every
 * minute: the Worker's Cron Trigger, a timer in the Node server.
 */
export function createRetryJob(input: AppDeps): () => Promise<{ tried: number; sent: number }> {
  const deps = resolveDeps(input);
  return () => retryDueDeliveries(deps);
}

/**
 * The daily integration upkeep over the same parts as `createApp`
 * (src/jobs.ts). The Worker uses a Cron Trigger, Azure Functions uses a
 * timer, and the Node server uses runDaily. It never throws.
 */
export function createDailyJob(input: AppDeps): () => Promise<void> {
  const deps = resolveDeps(input);
  return () => runDailyJobs(deps);
}
