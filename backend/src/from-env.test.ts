import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_INGEST_RATE_LIMIT, resolveDeps } from "./deps.ts";

// env.ts reads process.env once, on import, so each load imports it afresh,
// with only the variables given.
async function loadFromEnv(vars: Record<string, string>) {
  vi.unstubAllEnvs();
  for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value);
  vi.resetModules();
  return (await import("./from-env.ts")).fromEnv;
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("retentionFromEnv", () => {
  async function retentionFromEnv(vars: Record<string, string>) {
    await loadFromEnv(vars);
    return (await import("./from-env.ts")).retentionFromEnv();
  }

  it("purges webhook event ids after 30 days even when reports are kept forever", async () => {
    expect(await retentionFromEnv({})).toEqual({
      reports: { days: 0, dryRun: false },
      webhookEvents: { days: 30, dryRun: false },
    });
  });

  it("takes both periods, and applies RETENTION_DRY_RUN to both", async () => {
    expect(
      await retentionFromEnv({ RETENTION_DAYS: "365", WEBHOOK_EVENTS_RETENTION_DAYS: "0", RETENTION_DRY_RUN: "true" }),
    ).toEqual({
      reports: { days: 365, dryRun: true },
      webhookEvents: { days: 0, dryRun: true },
    });
  });
});

describe("fromEnv: INGEST_RATE_LIMIT_*", () => {
  const ingestRateLimit = async (vars: Record<string, string>) =>
    resolveDeps((await loadFromEnv({ AUTH_SECRET: "test-secret", ...vars }))()).options.ingestRateLimit;

  it("applies the defaults when unset", async () => {
    expect(await ingestRateLimit({})).toEqual(DEFAULT_INGEST_RATE_LIMIT);
  });

  it("takes the limits and window that are set", async () => {
    expect(
      await ingestRateLimit({
        INGEST_RATE_LIMIT_PER_IP: "5",
        INGEST_RATE_LIMIT_PER_PROJECT: "50",
        INGEST_RATE_LIMIT_WINDOW_SECONDS: "60",
      }),
    ).toEqual({ perIp: { max: 5, windowMs: 60_000 }, perProject: { max: 50, windowMs: 60_000 } });
  });

  it("turns a limit set to 0 off, and leaves the other on", async () => {
    expect(await ingestRateLimit({ INGEST_RATE_LIMIT_PER_IP: "0" })).toEqual({
      perIp: null,
      perProject: DEFAULT_INGEST_RATE_LIMIT.perProject,
    });
    expect(await ingestRateLimit({ INGEST_RATE_LIMIT_PER_PROJECT: "0" })).toEqual({
      perIp: DEFAULT_INGEST_RATE_LIMIT.perIp,
      perProject: null,
    });
  });
});

describe("fromEnv: TRUSTED_PROXY", () => {
  const trustedProxy = async (vars: Record<string, string>) =>
    resolveDeps((await loadFromEnv({ AUTH_SECRET: "test-secret", ...vars }))()).options.trustedProxy;

  it("defaults to none when unset", async () => {
    expect(await trustedProxy({})).toBe("none");
  });

  it("wires cloudflare and positive hop counts", async () => {
    expect(await trustedProxy({ TRUSTED_PROXY: "cloudflare" })).toBe("cloudflare");
    expect(await trustedProxy({ TRUSTED_PROXY: "2" })).toBe(2);
  });

  it("rejects invalid numeric trustedProxy in resolveDeps", async () => {
    const deps = (await loadFromEnv({ AUTH_SECRET: "test-secret" }))();
    for (const bad of [0, -1, 1.5, Number.NaN]) {
      expect(() => resolveDeps({ ...deps, options: { ...deps.options, trustedProxy: bad } })).toThrow(
        /options\.trustedProxy/,
      );
    }
  });
});
