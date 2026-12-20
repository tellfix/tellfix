import { describe, expect, it } from "vitest";
import { createApp } from "../create-app.ts";
import { resolveDeps } from "../deps.ts";
import type { Emailer, EmailMessage } from "../email/types.ts";
import { hashToken } from "../auth/tokens.ts";
import { createMemoryStore } from "../store/memory.ts";
import type { ReviewLinkRecord, ReviewLinkStore, Store } from "../store/types.ts";
import type { Storage } from "../storage/types.ts";
import { isValidEmail, MAX_TEAM_ALERT_EMAILS, normalizeEmail } from "./email-validation.ts";
import {
  RECEIPT_EMAIL_LIMITS,
  sendFeatureShippedEmails,
  sendIngestEmails,
  sendResolutionEmail,
  sendResolutionEmailsForMoves,
  unsubscribeUrl,
  verifyUnsubscribeToken,
} from "./lifecycle-emails.ts";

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
  opts: { text?: string; email?: string; name?: string; id?: string; phone?: string; reviewToken?: string } = {},
) {
  const form = new FormData();
  const identity =
    opts.email || opts.name || opts.id || opts.phone
      ? {
          ...(opts.id && { id: opts.id }),
          ...(opts.name && { name: opts.name }),
          ...(opts.email && { email: opts.email }),
          ...(opts.phone && { phone: opts.phone }),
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
  it("returns emailCapture and nameCapture in POST /ingest/access", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme Web",
      key: "pk_access_test",
      allowedOrigins: [],
      emailCapture: "required",
      nameCapture: true,
    });
    const app = createApp({ store, storage, options: baseOptions });
    const res = await app.request("/ingest/access", {
      method: "POST",
      body: JSON.stringify({ projectKey: project.key }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ show: true, review: "none", emailCapture: "required", nameCapture: true });
  });

  it("takes a report whose identity email isn't an address, and emails nobody", async () => {
    // A host app's identify() may pass "N/A" or "dev@localhost": the report
    // must not be lost for it.
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme Web",
      key: "pk_bad_email",
      allowedOrigins: [],
      sendReceiptEmail: true,
    });
    const { emailer, sent } = fakeEmailer();
    const app = createApp({ store, storage, emailer, options: baseOptions });
    for (const email of ["not-valid", "admin@localhost"]) {
      const res = await app.request("/ingest", {
        method: "POST",
        body: ingestForm(project.key, { email, id: "u1" }),
      });
      expect(res.status).toBe(201);
      const { id } = (await res.json()) as { id: string };
      expect((await store.issues.get(id))?.metadata.identity?.email).toBe(email);
    }
    await new Promise((r) => setTimeout(r, 20));
    expect(sent).toHaveLength(0);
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
    // what the sender of the report wrote stays out of the reporter's inbox
    expect(receipt?.html).not.toContain("Checkout button does nothing");
    expect(receipt?.html).not.toContain("shop.example.com");
    expect(receipt?.text).not.toContain("Checkout button does nothing");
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

    // GET only asks: a mail scanner opening the link unsubscribes nobody
    const getRes = await app.request(path);
    expect(getRes.status).toBe(200);
    const confirm = await getRes.text();
    expect(confirm).toContain('<form method="post"');
    expect(await store.projects.isEmailUnsubscribed(project.id, "visitor@example.com")).toBe(false);

    // the page's button, or an RFC 8058 one-click POST, does
    const postRes = await app.request(path, { method: "POST", body: "List-Unsubscribe=One-Click" });
    expect(postRes.status).toBe(200);
    expect(await postRes.text()).toContain("Unsubscribed");
    expect(await store.projects.isEmailUnsubscribed(project.id, "visitor@example.com")).toBe(true);

    // Invalid token returns 400
    expect((await app.request("/unsubscribe/bad-token")).status).toBe(400);
    expect((await app.request("/unsubscribe/bad-token", { method: "POST" })).status).toBe(400);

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
  it("caps receipts per recipient, so a public key can't flood one inbox", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme Web",
      key: "pk_receipt_cap",
      allowedOrigins: [],
      sendReceiptEmail: true,
    });
    const { emailer, sent } = fakeEmailer();
    const app = createApp({ store, storage, emailer, options: baseOptions });
    const max = RECEIPT_EMAIL_LIMITS.perRecipient.max;
    for (let i = 0; i < max + 2; i++) {
      const res = await app.request("/ingest", {
        method: "POST",
        body: ingestForm(project.key, { email: i % 2 ? "Victim@Example.com" : "victim@example.com" }),
      });
      expect(res.status).toBe(201);
    }
    await new Promise((r) => setTimeout(r, 30));
    expect(sent.filter((e) => e.to === "victim@example.com")).toHaveLength(max);
    // someone else on the project still gets theirs
    await app.request("/ingest", { method: "POST", body: ingestForm(project.key, { email: "other@example.com" }) });
    await new Promise((r) => setTimeout(r, 20));
    expect(sent.filter((e) => e.to === "other@example.com")).toHaveLength(1);
  });

  it("keeps the host's phone on a review-link report and names the reporter by the link", async () => {
    const base = createMemoryStore();
    const project = await base.projects.create({
      teamId: "t1",
      name: "Acme Web",
      key: "pk_review_identity",
      allowedOrigins: [],
    });
    const token = "tfr_review_identity";
    const tokenHash = await hashToken(token);
    const link: ReviewLinkRecord = {
      id: "rl1",
      projectId: project.id,
      name: "Agency QA",
      email: "qa@agency.test",
      tokenHash,
      createdBy: null,
      createdAt: new Date(),
      expiresAt: null,
      revokedAt: null,
      lastUsedAt: new Date(),
    };
    const reviewLinks = {
      required: async () => false,
      find: async (hash: string) => (hash === tokenHash ? link : null),
      touch: async () => {},
    } as unknown as ReviewLinkStore;
    const store = { ...base, reviewLinks } as Store;
    const app = createApp({ store, storage, options: baseOptions });
    const res = await app.request("/ingest", {
      method: "POST",
      body: ingestForm(project.key, { email: "typed@example.com", phone: "+15550100", reviewToken: token }),
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect((await store.issues.get(id))?.metadata.identity).toEqual({
      name: "Agency QA",
      email: "qa@agency.test",
      phone: "+15550100",
    });
  });

  it("sends the resolution email once, however often the report is resolved again", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme Web",
      key: "pk_res_once",
      allowedOrigins: [],
      sendResolutionEmail: true,
    });
    const id = await store.issues.create(issueInput("iss_once", project.id, "customer@example.com"));
    const { emailer, sent } = fakeEmailer();
    const deps = resolveDeps({ store, storage, emailer, options: baseOptions });
    await sendResolutionEmail(deps, project, (await store.issues.get(id))!);
    await sendResolutionEmail(deps, project, (await store.issues.get(id))!);
    expect(sent).toHaveLength(1);
  });

  it("emails the reporter when a linked tracker resolves the report", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme Web",
      key: "pk_res_sync",
      allowedOrigins: [],
      sendResolutionEmail: true,
    });
    const id = await store.issues.create(issueInput("iss_sync", project.id, "customer@example.com"));
    const row = (await store.issues.get(id))!;
    const { emailer, sent } = fakeEmailer();
    const deps = resolveDeps({ store, storage, emailer, options: baseOptions });
    // moves that don't land on resolved, or were already there, send nothing
    await sendResolutionEmailsForMoves(deps, [
      { from: "open", issue: { ...row, status: "in_progress" } },
      { from: "resolved", issue: { ...row, status: "resolved" } },
    ]);
    expect(sent).toHaveLength(0);
    await sendResolutionEmailsForMoves(deps, [{ from: "open", issue: { ...row, status: "resolved" } }]);
    expect(sent.map((e) => e.to)).toEqual(["customer@example.com"]);
  });

  it("uses project replyToEmail on receipt and resolution emails", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme Web",
      key: "pk_reply_to",
      allowedOrigins: [],
      sendReceiptEmail: true,
      sendResolutionEmail: true,
      replyToEmail: "support@acme.test",
    });
    const id = await store.issues.create(issueInput("iss_reply", project.id, "customer@example.com"));
    const row = (await store.issues.get(id))!;
    const { emailer, sent } = fakeEmailer();
    const deps = resolveDeps({
      store,
      storage,
      emailer,
      options: { ...baseOptions, replyTo: "default@tellfix.test" },
    });

    await sendIngestEmails(deps, project, row);
    await sendResolutionEmail(deps, project, (await store.issues.get(id))!);
    expect(sent).toHaveLength(2);
    expect(sent.every((m) => m.replyTo === "support@acme.test")).toBe(true);
  });

  it("sends shipped emails to attached feature reporters once, honors unsubscribes, and escapes HTML", async () => {
    const base = createMemoryStore();
    const project = await base.projects.create({
      teamId: "t1",
      name: "Acme <Web>",
      key: "pk_shipped",
      allowedOrigins: [],
      sendResolutionEmail: true,
      replyToEmail: "product@acme.test",
      resolutionMessage: "Enjoy <the update>!",
    });
    const feature = {
      id: "feat_dark_mode",
      title: "Dark <script>mode</script>",
      description: "Switch themes in <b>settings</b>",
    };

    const id1 = await base.issues.create({ ...issueInput("iss_f1", project.id, "alice@example.com"), kind: "feature" });
    const id2 = await base.issues.create({ ...issueInput("iss_f2", project.id, "ALICE@example.com"), kind: "feature" });
    const id3 = await base.issues.create({ ...issueInput("iss_f3", project.id, "bob@example.com"), kind: "feature" });
    const other = await base.issues.create({
      ...issueInput("iss_other", project.id, "eve@example.com"),
      kind: "feature",
    });
    const attached = new Set<string>([id1, id2, id3, other]);
    const store: Store = {
      ...base,
      issues: {
        ...base.issues,
        async listForProject(projectId, filter) {
          if (filter?.featureId === feature.id) {
            const all = await base.issues.listForProject(projectId);
            return all.filter((i) => attached.has(i.id));
          }
          return base.issues.listForProject(projectId, filter);
        },
      },
    };

    // Bob unsubscribed from this project
    await store.projects.unsubscribeEmail(project.id, "bob@example.com");

    const { emailer, sent } = fakeEmailer();
    const deps = resolveDeps({ store, storage, emailer, options: baseOptions });
    await sendFeatureShippedEmails(deps, project, feature);

    expect(sent.map((message) => message.to).sort()).toEqual(["alice@example.com", "eve@example.com"]);
    for (const message of sent) {
      expect(message.replyTo).toBe("product@acme.test");
      expect(message.html).toContain("/unsubscribe/");
      expect(message.html).toContain("Enjoy &lt;the update&gt;!");
      expect(message.html).toContain("Acme &lt;Web&gt;");
      const content = [message.subject, message.text, message.html].join("\n");
      expect(content).not.toMatch(/Dark|Switch themes|Broken modal|\/projects\//);
      expect(content).not.toContain(message.to === "eve@example.com" ? "alice@example.com" : "eve@example.com");
    }

    // Both of Alice's issues are marked so toggling status again does not resend
    expect((await store.issues.get(id1))?.resolutionEmailSentAt).toBeInstanceOf(Date);
    expect((await store.issues.get(id2))?.resolutionEmailSentAt).toBeInstanceOf(Date);

    await sendFeatureShippedEmails(deps, project, feature);
    expect(sent).toHaveLength(2);

    // Disabled sendResolutionEmail sends nothing
    const disabledProject = { ...project, sendResolutionEmail: false };
    const id4 = await store.issues.create({
      ...issueInput("iss_f4", project.id, "carol@example.com"),
      kind: "feature",
    });
    attached.add(id4);
    await sendFeatureShippedEmails(deps, disabledProject, feature);
    expect(sent).toHaveLength(2);
  });

  it("prevents overlapping shipped sends and permits a retry after a mailer failure", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme",
      key: "pk_ship_race",
      allowedOrigins: [],
      sendResolutionEmail: true,
    });
    const id = await store.issues.create({
      ...issueInput("iss_race", project.id, "alice@example.com"),
      kind: "feature",
    });
    const list = store.issues.listForProject.bind(store.issues);
    store.issues.listForProject = (projectId) => list(projectId);
    const feature = { id: "feat_race" };
    const { emailer, sent } = fakeEmailer();
    const deps = resolveDeps({ store, storage, emailer, options: baseOptions });
    const failed = fakeEmailer({ fail: true });
    await sendFeatureShippedEmails({ ...deps, emailer: failed.emailer }, project, feature);
    expect((await store.issues.get(id))?.resolutionEmailSentAt).toBeNull();

    let signalStarted!: () => void;
    let finish!: () => void;
    const started = new Promise<void>((resolve) => {
      signalStarted = resolve;
    });
    const sentGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const slow = {
      async send(message: EmailMessage) {
        signalStarted();
        await sentGate;
        return emailer.send(message);
      },
    };
    const first = sendFeatureShippedEmails({ ...deps, emailer: slow }, project, feature);
    await started;
    await sendFeatureShippedEmails(deps, project, feature);
    expect(sent).toHaveLength(0);
    finish();
    await first;
    expect(sent).toHaveLength(1);
    await store.issues.create({ ...issueInput("iss_late", project.id, "ALICE@example.com"), kind: "feature" });
    await sendFeatureShippedEmails(deps, project, feature);
    expect(sent).toHaveLength(1);
  });

  it("notifies opted-in portal voters once, deduplicates against widget reporters, respects unsubscribes, and retries after failure", async () => {
    const store = createMemoryStore();
    if (!store.features) throw new Error("Expected memory store to include features");
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme Web",
      key: "pk_portal_ship",
      allowedOrigins: [],
      sendResolutionEmail: true,
      portalEnabled: true,
      portalSlug: "acme-ship",
    });
    const feature = await store.features.create({
      projectId: project.id,
      title: "Dark mode",
      description: "Night theme",
      isPublic: true,
    });
    const reqId = await store.issues.create({
      ...issueInput("iss_both", project.id, "Alice@Example.com"),
      kind: "feature",
    });
    await store.features.attach(reqId, feature.id);

    // Same person also upvoted on the portal -> must only get 1 email total
    await store.features.toggleVote({
      projectId: project.id,
      featureId: feature.id,
      voterHash: "voter-alice",
      voterEmail: "alice@example.com",
      action: "vote",
    });
    // Portal-only voter who opted in with email
    await store.features.toggleVote({
      projectId: project.id,
      featureId: feature.id,
      voterHash: "voter-bob",
      voterEmail: "bob@example.com",
      action: "vote",
    });
    // Portal-only voter who unsubscribed
    await store.features.toggleVote({
      projectId: project.id,
      featureId: feature.id,
      voterHash: "voter-unsub",
      voterEmail: "unsub@example.com",
      action: "vote",
    });
    await store.projects.unsubscribeEmail(project.id, "unsub@example.com");
    // Anonymous voter with no email
    await store.features.toggleVote({
      projectId: project.id,
      featureId: feature.id,
      voterHash: "voter-anon",
      voterEmail: null,
      action: "vote",
    });

    // First attempt fails -> claims are released so retry sends
    const failed = fakeEmailer({ fail: true });
    const failDeps = resolveDeps({ store, storage, emailer: failed.emailer, options: baseOptions });
    await sendFeatureShippedEmails(failDeps, project, { id: feature.id });

    // Second attempt succeeds -> sends exactly 2 emails (alice once, bob once; unsub skipped)
    const { emailer, sent } = fakeEmailer();
    const deps = resolveDeps({ store, storage, emailer, options: baseOptions });
    await sendFeatureShippedEmails(deps, project, { id: feature.id });
    expect(sent.map((m) => m.to).sort()).toEqual(["alice@example.com", "bob@example.com"]);
    expect(sent.every((m) => m.html.includes("/unsubscribe/"))).toBe(true);

    // Third attempt is a no-op (idempotent)
    await sendFeatureShippedEmails(deps, project, { id: feature.id });
    expect(sent).toHaveLength(2);
  });
});

function issueInput(id: string, projectId: string, email: string) {
  return {
    id,
    projectId,
    kind: "bug" as const,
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
      identity: { email },
    },
  };
}
