import { afterEach, describe, expect, it, vi } from "vitest";

// env.ts reads process.env once, on import, so each case imports it afresh.
async function loadEnv(vars: Record<string, string>) {
  for (const [name, value] of Object.entries(vars)) vi.stubEnv(name, value);
  vi.resetModules();
  return (await import("./env.ts")).env;
}

const S3 = { STORAGE_DRIVER: "s3", S3_BUCKET: "feedback", S3_REGION: "eu-west-1" };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("INTEGRATIONS_ENCRYPTION_KEY", () => {
  it("refuses to boot with a key that can't seal anything", async () => {
    await expect(loadEnv({ INTEGRATIONS_ENCRYPTION_KEY: "too-short" })).rejects.toThrow(/32 bytes/);
  });
});

describe("AUTH_EMAIL_MODE=off", () => {
  it("boots with Google, the one way left to sign in", async () => {
    const env = await loadEnv({ AUTH_EMAIL_MODE: "off", GOOGLE_ID: "id", GOOGLE_SECRET: "secret" });
    expect(env.AUTH_EMAIL_MODE).toBe("off");
  });

  it("refuses to boot without Google, which would let no one in", async () => {
    await expect(loadEnv({ AUTH_EMAIL_MODE: "off", GOOGLE_ID: "id", GOOGLE_SECRET: "" })).rejects.toThrow(
      /GOOGLE_ID and GOOGLE_SECRET/,
    );
  });
});

describe("AUTH_REVIEWER_*", () => {
  const REVIEWER = {
    AUTH_REVIEWER_EMAIL: "reviewer@tellfix.app",
    AUTH_REVIEWER_CODE: "314159",
    AUTH_REVIEWER_UNTIL: "2027-01-31",
  };

  it("takes the address lower-cased and the code trimmed, as a secret set from a shell often ends in a newline", async () => {
    const env = await loadEnv({
      ...REVIEWER,
      AUTH_REVIEWER_EMAIL: " Reviewer@Tellfix.app ",
      AUTH_REVIEWER_CODE: "314159\n",
    });
    expect(env.AUTH_REVIEWER_EMAIL).toBe("reviewer@tellfix.app");
    expect(env.AUTH_REVIEWER_CODE).toBe("314159");
  });

  it("refuses an address without a code or a date, which could never sign in or never stop", async () => {
    await expect(loadEnv({ ...REVIEWER, AUTH_REVIEWER_CODE: "" })).rejects.toThrow(/together, or none/);
    await expect(loadEnv({ ...REVIEWER, AUTH_REVIEWER_UNTIL: "" })).rejects.toThrow(/together, or none/);
  });

  it("names the setting that is wrong, rather than failing later in every request", async () => {
    await expect(loadEnv({ ...REVIEWER, AUTH_REVIEWER_CODE: "31415" })).rejects.toThrow(
      /AUTH_REVIEWER_CODE must be 6 digits/,
    );
    await expect(loadEnv({ ...REVIEWER, AUTH_REVIEWER_UNTIL: "next month" })).rejects.toThrow(
      /AUTH_REVIEWER_UNTIL must be a date/,
    );
    await expect(loadEnv({ ...REVIEWER, AUTH_REVIEWER_EMAIL: "Reviewer <r@x.test>" })).rejects.toThrow(
      /AUTH_REVIEWER_EMAIL must be a plain address/,
    );
  });
});

describe("STORAGE_DRIVER=s3", () => {
  it("boots with both keys", async () => {
    const env = await loadEnv({ ...S3, S3_ACCESS_KEY_ID: "id", S3_SECRET_ACCESS_KEY: "secret" });
    expect(env.S3_ACCESS_KEY_ID).toBe("id");
  });

  it("boots with neither key, for an IAM role", async () => {
    const env = await loadEnv({ ...S3, S3_ACCESS_KEY_ID: "", S3_SECRET_ACCESS_KEY: "" });
    expect(env.S3_ACCESS_KEY_ID).toBe("");
  });

  it("refuses to boot with only one of the keys", async () => {
    await expect(loadEnv({ ...S3, S3_ACCESS_KEY_ID: "id", S3_SECRET_ACCESS_KEY: "" })).rejects.toThrow(
      /S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY/,
    );
    await expect(loadEnv({ ...S3, S3_ACCESS_KEY_ID: "", S3_SECRET_ACCESS_KEY: "secret" })).rejects.toThrow(
      /S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY/,
    );
  });

  it("refuses to boot without a bucket or region", async () => {
    await expect(loadEnv({ ...S3, S3_BUCKET: "" })).rejects.toThrow(/S3_BUCKET/);
    await expect(loadEnv({ ...S3, S3_REGION: "" })).rejects.toThrow(/S3_REGION/);
  });
});

describe("RETENTION_DAYS", () => {
  it("keeps every report unless set", async () => {
    const env = await loadEnv({});
    expect(env.RETENTION_DAYS).toBe(0);
    expect(env.RETENTION_DRY_RUN).toBe(false);
  });

  it("takes a whole number of days, and a dry run", async () => {
    const env = await loadEnv({ RETENTION_DAYS: "365", RETENTION_DRY_RUN: "true" });
    expect(env.RETENTION_DAYS).toBe(365);
    expect(env.RETENTION_DRY_RUN).toBe(true);
  });

  it("refuses to boot with anything else, rather than guess how long to keep reports", async () => {
    await expect(loadEnv({ RETENTION_DAYS: "12 months" })).rejects.toThrow(/whole number of days/);
    await expect(loadEnv({ RETENTION_DAYS: "-1" })).rejects.toThrow(/whole number of days/);
  });
});

describe("WEBHOOK_EVENTS_RETENTION_DAYS", () => {
  it("keeps webhook event ids 30 days unless set", async () => {
    expect((await loadEnv({})).WEBHOOK_EVENTS_RETENTION_DAYS).toBe(30);
    expect((await loadEnv({ WEBHOOK_EVENTS_RETENTION_DAYS: " " })).WEBHOOK_EVENTS_RETENTION_DAYS).toBe(30);
  });

  it("takes a whole number of days, 0 keeping them forever", async () => {
    expect((await loadEnv({ WEBHOOK_EVENTS_RETENTION_DAYS: "7" })).WEBHOOK_EVENTS_RETENTION_DAYS).toBe(7);
    expect((await loadEnv({ WEBHOOK_EVENTS_RETENTION_DAYS: "0" })).WEBHOOK_EVENTS_RETENTION_DAYS).toBe(0);
  });

  it("refuses to boot with anything else", async () => {
    await expect(loadEnv({ WEBHOOK_EVENTS_RETENTION_DAYS: "a month" })).rejects.toThrow(
      /WEBHOOK_EVENTS_RETENTION_DAYS must be a whole number of days/,
    );
    await expect(loadEnv({ WEBHOOK_EVENTS_RETENTION_DAYS: "-1" })).rejects.toThrow(/whole number of days/);
  });
});

describe("INGEST_RATE_LIMIT_*", () => {
  it("takes whole numbers, 0 included for a limit", async () => {
    const env = await loadEnv({ INGEST_RATE_LIMIT_PER_IP: "0", INGEST_RATE_LIMIT_WINDOW_SECONDS: "30" });
    expect(env.INGEST_RATE_LIMIT_PER_IP).toBe(0);
    expect(env.INGEST_RATE_LIMIT_WINDOW_SECONDS).toBe(30);
  });

  it("refuses a window of 0, which would count nothing, and anything not a whole number", async () => {
    await expect(loadEnv({ INGEST_RATE_LIMIT_WINDOW_SECONDS: "0" })).rejects.toThrow(
      /INGEST_RATE_LIMIT_WINDOW_SECONDS must be a whole number, 1 or more/,
    );
    vi.unstubAllEnvs();
    await expect(loadEnv({ INGEST_RATE_LIMIT_PER_IP: "-1" })).rejects.toThrow(/INGEST_RATE_LIMIT_PER_IP must be/);
    vi.unstubAllEnvs();
    await expect(loadEnv({ INGEST_RATE_LIMIT_PER_PROJECT: "1.5" })).rejects.toThrow(
      /INGEST_RATE_LIMIT_PER_PROJECT must be/,
    );
  });
});

describe("TRUSTED_PROXY", () => {
  it("defaults to none when unset, none, or 0", async () => {
    expect((await loadEnv({ TRUSTED_PROXY: "" })).TRUSTED_PROXY).toEqual({ mode: "none" });
    expect((await loadEnv({ TRUSTED_PROXY: "none" })).TRUSTED_PROXY).toEqual({ mode: "none" });
    expect((await loadEnv({ TRUSTED_PROXY: "0" })).TRUSTED_PROXY).toEqual({ mode: "none" });
  });

  it("defaults to one forwarded hop on Azure Functions, unless set", async () => {
    expect((await loadEnv({ TRUSTED_PROXY: "", FUNCTIONS_WORKER_RUNTIME: "node" })).TRUSTED_PROXY).toEqual({
      mode: "forwarded",
      hops: 1,
    });
    vi.unstubAllEnvs();
    expect((await loadEnv({ TRUSTED_PROXY: "none", FUNCTIONS_WORKER_RUNTIME: "node" })).TRUSTED_PROXY).toEqual({
      mode: "none",
    });
  });

  it("accepts cloudflare and positive hop counts", async () => {
    expect((await loadEnv({ TRUSTED_PROXY: "cloudflare" })).TRUSTED_PROXY).toEqual({ mode: "cloudflare" });
    expect((await loadEnv({ TRUSTED_PROXY: "1" })).TRUSTED_PROXY).toEqual({ mode: "forwarded", hops: 1 });
    expect((await loadEnv({ TRUSTED_PROXY: "2" })).TRUSTED_PROXY).toEqual({ mode: "forwarded", hops: 2 });
  });

  it("refuses invalid values", async () => {
    await expect(loadEnv({ TRUSTED_PROXY: "all" })).rejects.toThrow(/TRUSTED_PROXY must be/);
    vi.unstubAllEnvs();
    await expect(loadEnv({ TRUSTED_PROXY: "-1" })).rejects.toThrow(/TRUSTED_PROXY must be/);
  });
});
