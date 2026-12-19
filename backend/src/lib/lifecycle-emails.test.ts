import { describe, expect, it } from "vitest";
import { createApp } from "../create-app.ts";
import { resolveDeps } from "../deps.ts";
import type { Emailer, EmailMessage } from "../email/types.ts";
import { createMemoryStore } from "../store/memory.ts";
import type { Storage } from "../storage/types.ts";
import { isValidEmail, MAX_TEAM_ALERT_EMAILS, normalizeEmail } from "./email-validation.ts";
import { sendIngestEmails, sendResolutionEmail, unsubscribeUrl, verifyUnsubscribeToken } from "./lifecycle-emails.ts";

const storage: Storage = {
  put: async () => {},
  presignGet: async (key) => `https://files.tellfix.test/${key}`,
};

const baseOptions = {
  secret: "test-secret",
  publicUrl: "https://app.tellfix.test",
  dashboardOrigin: "https://app.tellfix.test",
};

function fakeEmailer(opts: { fail?: boolean } = {}) {
  const sent: EmailMessage[] = [];
  const emailer: Emailer = {
    async send(email) {
      if (opts.fail) throw new Error("SMTP down");
      sent.push(email);
      return { id: `msg_${sent.length}` };
    },
  };
  return { emailer, sent };
}

function ingestForm(
  projectKey: string,
  opts: { text?: string; email?: string; name?: string; id?: string; reviewToken?: string } = {},
) {
  const form = new FormData();
  const identity =
    opts.email || opts.name || opts.id
      ? {
          ...(opts.id && { id: opts.id }),
          ...(opts.name && { name: opts.name }),
          ...(opts.email && { email: opts.email }),
        }
      : undefined;
  form.set(
    "json",
    JSON.stringify({
      projectKey,
      ...(opts.reviewToken && { reviewToken: opts.reviewToken }),
      kind: "feature",
      text: opts.text ?? "Checkout button does nothing",
      metadata: {
        url: "https://shop.example.com/checkout",
        title: "Checkout",
        viewport: { width: 1280, height: 720 },
        devicePixelRatio: 2,
        userAgent: "TestAgent",
        language: "en",
        timezone: "UTC",
        consoleErrors: [],
        ...(identity && { identity }),
      },
    }),
  );
  return form;
}

describe("email validation and unsubscribe tokens", () => {
  it("validates and normalizes email addresses", () => {
    expect(isValidEmail("alex@tellfix.dev")).toBe(true);
    expect(isValidEmail("  Alex+tag@Sub.Example.COM ")).toBe(true);
    expect(isValidEmail("not-an-email")).toBe(false);
    expect(isValidEmail("a@b")).toBe(false);
    expect(isValidEmail("")).toBe(false);
    expect(normalizeEmail("  Alex@Tellfix.DEV ")).toBe("alex@tellfix.dev");
    expect(MAX_TEAM_ALERT_EMAILS).toBe(20);
  });

  it("signs and verifies unsubscribe tokens and rejects tampering", () => {
    const secret = "test-secret-for-unsubscribe";
    const url = unsubscribeUrl({ publicUrl: "https://app.tellfix.test", secret }, "proj_1", "User@Example.com");
    const token = url.split("/unsubscribe/")[1]!;
    expect(verifyUnsubscribeToken(token, secret)).toEqual({
      projectId: "proj_1",
      email: "user@example.com",
    });
    expect(verifyUnsubscribeToken(`${token}x`, secret)).toBeNull();
    expect(verifyUnsubscribeToken(token, "wrong-secret")).toBeNull();
  });
});

describe("email capture & lifecycle emails integration", () => {
  it("returns emailCapture in POST /ingest/access", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme Web",
      key: "pk_access_test",
      allowedOrigins: [],
      emailCapture: "required",
    });
    const app = createApp({ store, storage, options: baseOptions });
    const res = await app.request("/ingest/access", {
      method: "POST",
      body: JSON.stringify({ projectKey: project.key }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ show: true, review: "none", emailCapture: "required" });
  });

  it("rejects invalid reporter email syntax on POST /ingest with 400", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme Web",
      key: "pk_bad_email",
      allowedOrigins: [],
    });
    const app = createApp({ store, storage, options: baseOptions });
    const res = await app.request("/ingest", {
      method: "POST",
      body: ingestForm(project.key, { email: "not-valid" }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Invalid reporter email address" });
  });

  it("sends receipt and team alert emails on ingest and never fails ingest when emailer throws", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme Web",
      key: "pk_lifecycle",
      allowedOrigins: [],
      sendReceiptEmail: true,
      teamAlertEmails: ["ops@acme.test", "pm@acme.test"],
    });

    const { emailer, sent } = fakeEmailer();
    const app = createApp({ store, storage, emailer, options: baseOptions });

    const res = await app.request("/ingest", {
      method: "POST",
      body: ingestForm(project.key, { email: "reporter@example.com" }),
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    // Wait a tick for background delivery
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toHaveLength(3);
    const receipt = sent.find((e) => e.to === "reporter@example.com");
    expect(receipt).toBeDefined();
    expect(receipt?.html).toContain("/unsubscribe/");
    expect(sent.filter((e) => e.to === "ops@acme.test" || e.to === "pm@acme.test")).toHaveLength(2);

    const saved = await store.issues.get(id);
    expect(saved?.receiptEmailSentAt).toBeInstanceOf(Date);

    // Emailer failure must never fail ingest
    const failing = fakeEmailer({ fail: true });
    const app2 = createApp({ store, storage, emailer: failing.emailer, options: baseOptions });
    const res2 = await app2.request("/ingest", {
      method: "POST",
      body: ingestForm(project.key, { email: "reporter@example.com" }),
    });
    expect(res2.status).toBe(201);
  });

  it("honors one-click unsubscribe for both receipt and resolution emails", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme Web",
      key: "pk_unsub",
      allowedOrigins: [],
      sendReceiptEmail: true,
      sendResolutionEmail: true,
    });
    const { emailer, sent } = fakeEmailer();
    const app = createApp({ store, storage, emailer, options: baseOptions });

    const url = unsubscribeUrl(baseOptions, project.id, "visitor@example.com");
    const path = new URL(url).pathname;

    // GET confirmation page
    const getRes = await app.request(path);
    expect(getRes.status).toBe(200);
    expect(await getRes.text()).toContain("Unsubscribed");

    // POST RFC 8058 one-click
    const postRes = await app.request(path, { method: "POST" });
    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toEqual({ ok: true });

    // Invalid token returns 400
    expect((await app.request("/unsubscribe/bad-token")).status).toBe(400);

    // Subsequent ingest & resolution emails are suppressed
    const issue = await store.issues.create({
      id: "iss_unsub",
      projectId: project.id,
      kind: "bug",
      importance: null,
      text: "Bug",
      screenshotKey: null,
      cropKey: null,
      videoKey: null,
      videoMime: null,
      sessionKey: null,
      eventsKey: null,
      crashKey: null,
      crash: null,
      audioKey: null,
      audioMime: null,
      audioTranscriptStatus: null,
      videoTranscriptStatus: null,
      region: null,
      metadata: {
        url: "https://example.com",
        title: "Ex",
        viewport: { width: 100, height: 100 },
        devicePixelRatio: 1,
        userAgent: "x",
        language: "en",
        timezone: "UTC",
        consoleErrors: [],
        identity: { email: "visitor@example.com" },
      },
    });
    const row = (await store.issues.get(issue))!;
    const deps = resolveDeps({ store, storage, emailer, options: baseOptions });
    await sendIngestEmails(deps, project, row);
    await sendResolutionEmail(deps, project, row);
    expect(sent).toHaveLength(0);
  });

  it("sends resolution email when enabled and marks resolutionEmailSentAt", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme Web",
      key: "pk_res",
      allowedOrigins: [],
      sendResolutionEmail: true,
    });
    const id = await store.issues.create({
      id: "iss_res",
      projectId: project.id,
      kind: "bug",
      importance: null,
      text: "Broken modal",
      screenshotKey: null,
      cropKey: null,
      videoKey: null,
      videoMime: null,
      sessionKey: null,
      eventsKey: null,
      crashKey: null,
      crash: null,
      audioKey: null,
      audioMime: null,
      audioTranscriptStatus: null,
      videoTranscriptStatus: null,
      region: null,
      metadata: {
        url: "https://example.com",
        title: "Ex",
        viewport: { width: 100, height: 100 },
        devicePixelRatio: 1,
        userAgent: "x",
        language: "en",
        timezone: "UTC",
        consoleErrors: [],
        identity: { email: "customer@example.com" },
      },
    });
    const row = (await store.issues.get(id))!;
    const { emailer, sent } = fakeEmailer();
    const deps = resolveDeps({ store, storage, emailer, options: baseOptions });
    await sendResolutionEmail(deps, project, row);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe("customer@example.com");
    expect(sent[0]?.subject).toContain("resolved");
    expect(sent[0]?.html).toContain("/unsubscribe/");
    expect((await store.issues.get(id))?.resolutionEmailSentAt).toBeInstanceOf(Date);
  });
});
