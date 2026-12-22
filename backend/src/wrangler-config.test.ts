import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

import worker, { RETENTION_CRON, RETRY_CRON } from "./worker.ts";

// The Worker's scheduled() with its database and every job stubbed, to see
// which job each of the config's crons runs.
const jobs = vi.hoisted(() => ({
  retention: vi.fn(async () => ({ deleted: 0 })),
  retry: vi.fn(async () => ({ tried: 0, sent: 0 })),
  daily: vi.fn(async () => {}),
  closed: vi.fn(async () => {}),
  createApp: vi.fn(() => ({ fetch: vi.fn(async () => new Response("ok")) })),
}));
vi.mock("./db/connect.ts", () => ({ connectPostgres: () => ({ $client: { end: jobs.closed } }) }));
vi.mock("./store/postgres.ts", () => ({ createPostgresStore: () => ({}) }));
vi.mock("./lib/retention.ts", () => ({ runRetention: jobs.retention }));
vi.mock("./create-app.ts", () => ({
  createApp: jobs.createApp,
  createRetryJob: () => jobs.retry,
  createDailyJob: () => jobs.daily,
}));

// wrangler.jsonc is JSON with comments and trailing commas.
function readJsonc(path: string): unknown {
  const text = readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
  const noComments = text.replace(
    /("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (_m, str: string | undefined) => str ?? "",
  );
  return JSON.parse(noComments.replace(/,(\s*[}\]])/g, "$1"));
}

/** Whether a `run_worker_first` (or Caddy `path`) pattern matches `path`:
 *  exact, or a trailing `*` for any rest. */
function matches(pattern: string, path: string): boolean {
  return pattern.endsWith("*") ? path.startsWith(pattern.slice(0, -1)) : pattern === path;
}

describe("the production Worker config", () => {
  const config = readJsonc("../wrangler.jsonc") as {
    placement?: { mode?: string; region?: string };
    assets?: { run_worker_first?: string[] };
    vars?: Record<string, string>;
    triggers?: { crons?: string[] };
  };

  it("runs the retry job every minute, the step the retry schedule is built on", () => {
    // Without it a failed delivery waits for someone to press Retry
    // (src/integrations/retry.ts, src/store/delivery-rules.ts).
    expect(config.triggers?.crons).toContain("* * * * *");
  });

  it("runs the Worker in the database's region, so a request's queries stay local", () => {
    // Each API request makes several sequential queries. At the visitor's edge
    // every one crossed to the database (Neon, us-east-2), and a dashboard page
    // spent seconds on its spinner.
    expect(config.placement).toEqual({ mode: "targeted", region: "aws:us-east-2" });
  });

  it("still serves the dashboard from every edge: only API paths run the Worker", () => {
    const first = config.assets?.run_worker_first ?? [];
    expect(first).toContain("/api/*");
    expect(first).not.toContain("/*");
  });

  it("runs the Worker for the MCP server and the OAuth metadata clients find it by", () => {
    // Left to the assets, these would answer with the dashboard's index.html,
    // and no MCP client could connect.
    const first = config.assets?.run_worker_first ?? [];
    for (const path of [
      "/mcp",
      "/.well-known/oauth-protected-resource",
      "/.well-known/oauth-protected-resource/*",
      "/.well-known/oauth-authorization-server",
    ]) {
      expect(first).toContain(path);
    }
  });

  it("runs the Worker for the Shopify app's pages, not the dashboard's index.html", () => {
    // Shopify opens /shopify/app in the admin and redirects through
    // /shopify/auth and /shopify/auth/callback: page loads, which the assets
    // would answer with the dashboard's index.html instead.
    const first = config.assets?.run_worker_first ?? [];
    expect(first).toContain("/shopify/*");
    for (const path of [
      "/shopify/app",
      "/shopify/auth",
      "/shopify/auth/callback",
      "/shopify/webhooks",
      "/shopify/api/status",
    ]) {
      expect(
        first.some((pattern) => matches(pattern, path)),
        path,
      ).toBe(true);
    }
  });

  it("runs the Worker for unsubscribe links in reporter emails, not the dashboard's index.html", () => {
    // Left to the assets, a click would open the dashboard and record nothing.
    const first = config.assets?.run_worker_first ?? [];
    expect(first.some((pattern) => matches(pattern, "/unsubscribe/abc.def"))).toBe(true);
  });

  it("routes the same paths to the API in the self-hosted Caddyfile and strips CF-Connecting-IP", () => {
    const caddy = readFileSync(fileURLToPath(new URL("../../deploy/Caddyfile", import.meta.url)), "utf8");
    const api = /@api path ([^\n]+)/.exec(caddy)?.[1]?.split(/\s+/) ?? [];
    for (const path of ["/shopify/app", "/shopify/auth/callback", "/mcp", "/api/projects", "/unsubscribe/abc.def"]) {
      expect(
        api.some((pattern) => matches(pattern, path)),
        path,
      ).toBe(true);
    }
    expect(caddy).toMatch(/header_up\s+-CF-Connecting-IP/);
  });

  it("configures Cloudflare proxy trust in src/worker.ts", async () => {
    const bindings = { HYPERDRIVE: { connectionString: "postgres://stub" }, FILES: {} } as Parameters<
      typeof worker.fetch
    >[1];
    const waitUntil = vi.fn();
    const res = await worker.fetch(new Request("https://app.tellfix.app/health"), bindings, {
      waitUntil,
      passThroughOnException: () => {},
      props: undefined,
    });
    expect(res.status).toBe(200);
    expect(jobs.createApp).toHaveBeenCalledWith(
      expect.objectContaining({
        options: expect.objectContaining({ proxyTrust: { mode: "cloudflare" } }),
      }),
    );
  });

  describe("each cron runs its own job in src/worker.ts `scheduled`", () => {
    const bindings = { HYPERDRIVE: { connectionString: "postgres://stub" }, FILES: {} } as Parameters<
      typeof worker.scheduled
    >[1];
    beforeEach(() => vi.clearAllMocks());

    it("knows every cron the config has", () => {
      expect(config.triggers?.crons?.toSorted()).toEqual([RETRY_CRON, RETENTION_CRON].toSorted());
    });

    it("runs the retry job, and only it, every minute", async () => {
      await worker.scheduled({ cron: RETRY_CRON }, bindings);
      expect(jobs.retry).toHaveBeenCalledTimes(1);
      expect(jobs.retention).not.toHaveBeenCalled();
      expect(jobs.daily).not.toHaveBeenCalled();
      expect(jobs.closed).toHaveBeenCalledTimes(1);
    });

    it("runs the daily upkeep and retention, not the retry job, at 03:30 (it has its own event then)", async () => {
      // The upkeep refreshes Jira's webhooks, which Jira drops after 30 days (src/jobs.ts).
      await worker.scheduled({ cron: RETENTION_CRON }, bindings);
      expect(jobs.daily).toHaveBeenCalledTimes(1);
      expect(jobs.retention).toHaveBeenCalledTimes(1);
      expect(jobs.retry).not.toHaveBeenCalled();
      expect(jobs.closed).toHaveBeenCalledTimes(1);
    });

    it("lets a failed retention run throw, so Cloudflare records it, and still closes the connection", async () => {
      jobs.retention.mockRejectedValueOnce(new Error("R2 is down"));
      await expect(worker.scheduled({ cron: RETENTION_CRON }, bindings)).rejects.toThrow("R2 is down");
      expect(jobs.closed).toHaveBeenCalledTimes(1);
    });
  });

  it("runs retention daily, keeping the 24 months of history Team and Agency promise", () => {
    // src/worker.ts `scheduled` runs on this cron.
    expect(config.triggers?.crons).toContain("30 3 * * *");
    expect(config.vars?.RETENTION_DAYS).toBe("731");
    expect(config.vars?.RETENTION_DRY_RUN).toBe("true");
  });
});
