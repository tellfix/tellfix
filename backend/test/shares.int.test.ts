import type { CreatedIssueShare, IssueShare, IssueShareState, SharedComment, SharedIssue } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { hashToken } from "../src/auth/tokens.ts";
import { createApp } from "../src/create-app.ts";
import { getEmailer } from "../src/email/index.ts";
import { fromEnv } from "../src/from-env.ts";
import { generateProjectKey } from "../src/lib/projectKey.ts";
import { newShareToken } from "../src/lib/shares.ts";
import { GUEST_COMMENT_EMAIL_LIMITS } from "../src/lib/collaboration.ts";
import { MAX_GUEST_COMMENTS, SHARED_RATE_LIMIT } from "../src/routes/shares.ts";
import { getStorage } from "../src/storage/index.ts";
import { getStore } from "../src/store/index.ts";
import { requireModule } from "../src/store/modules.ts";
import {
  addMember,
  authCookie,
  makeIssue,
  makeProject,
  makeUser,
  REPORT_METADATA,
  seedTrial,
  subscribeUser,
} from "./helpers.ts";

const DAY = 24 * 60 * 60_000;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const GZIP = new Uint8Array([0x1f, 0x8b, 8, 0, 0, 0, 0, 0]);

afterEach(() => vi.useRealTimers());

async function seedReport() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  const cookie = await authCookie(me.id);
  const issueId = crypto.randomUUID();

  const screenshotKey = `${project.id}/${issueId}/screenshot.png`;
  const cropKey = `${project.id}/${issueId}/crop.png`;
  const videoKey = `${project.id}/${issueId}/recording.webm`;
  const sessionKey = `${project.id}/${issueId}/session.json.gz`;
  const audioKey = `${project.id}/${issueId}/audio.webm`;

  const storage = getStorage();
  await Promise.all([
    storage.put(screenshotKey, PNG, "image/png"),
    storage.put(cropKey, PNG, "image/png"),
    storage.put(videoKey, new Uint8Array([1, 2, 3]), "video/webm"),
    storage.put(sessionKey, GZIP, "application/gzip"),
    storage.put(audioKey, new Uint8Array([4, 5, 6]), "audio/webm"),
  ]);

  await getStore().issues.create({
    id: issueId,
    projectId: project.id,
    kind: "bug",
    importance: null,
    text: "Checkout button freezes after applying promo code",
    screenshotKey,
    cropKey,
    videoKey,
    videoMime: "video/webm",
    videoTranscriptStatus: "done",
    sessionKey,
    audioKey,
    audioMime: "audio/webm",
    audioTranscriptStatus: "done",
    region: { x: 10, y: 20, width: 100, height: 50 },
    metadata: {
      ...REPORT_METADATA,
      url: "https://app.acme.com/checkout",
      identity: {
        id: "usr_42",
        name: "Maya Lin",
        email: "maya@acme.com",
        phone: "+1-555-0199",
      },
      fields: [
        { label: "Workspace", value: "Acme Prod", highlight: true },
        { label: "Plan", value: "Enterprise" },
      ],
      reviewLink: { id: "rl_1", name: "Dana Client" },
      consoleErrors: ["TypeError: Cannot read properties of undefined (reading 'applyDiscount')"],
      requests: [
        {
          at: 1,
          method: "POST",
          url: "https://app.acme.com/api/cart",
          status: 500,
          ms: 120,
          requestHeaders: { "x-user": "maya@acme.com" },
          responseHeaders: { "content-type": "application/json" },
          requestBody: '{"email":"maya@acme.com"}',
          responseBody: '{"error":"boom"}',
        },
      ],
    },
  });
  await requireModule(getStore(), "collaboration").createComment({
    issueId,
    authorId: me.id,
    parentCommentId: null,
    body: "Internal: this customer is on the churn list",
    mentionedUserIds: [],
  });
  await getStore().issues.setTranscript(issueId, "audio", { status: "done", text: "The checkout button froze." });
  // The reporter got a receipt at the address they gave (#69): the Team's business.
  await getStore().issues.markEmailSent(issueId, "receipt", new Date());

  return { me, project, cookie, issueId };
}

async function createShare(cookie: string, issueId: string, body: object = {}): Promise<CreatedIssueShare> {
  const res = await app.request(`/api/issues/${issueId}/share`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { share: CreatedIssueShare }).share;
}

describe("guest report share links", () => {
  it("gates /api/issues/:id/share by issueAccess (401 unauthenticated, 404 other team)", async () => {
    const { issueId } = await seedReport();
    const outsider = await makeUser();
    const outsiderCookie = await authCookie(outsider.id);

    expect((await app.request(`/api/issues/${issueId}/share`)).status).toBe(401);
    expect((await app.request(`/api/issues/${issueId}/share`, { method: "POST" })).status).toBe(401);

    expect((await app.request(`/api/issues/${issueId}/share`, { headers: { cookie: outsiderCookie } })).status).toBe(
      404,
    );
    expect(
      (
        await app.request(`/api/issues/${issueId}/share`, {
          method: "POST",
          headers: { cookie: outsiderCookie, "content-type": "application/json" },
          body: JSON.stringify({}),
        })
      ).status,
    ).toBe(404);
  });

  it("creates, reads, updates, and revokes a share link, storing only its SHA-256 hash", async () => {
    const { cookie, issueId } = await seedReport();

    const empty = await app.request(`/api/issues/${issueId}/share`, { headers: { cookie } });
    expect(empty.status).toBe(200);
    expect((await empty.json()) as IssueShareState).toEqual({ share: null });

    const createdRes = await app.request(`/api/issues/${issueId}/share`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ expiresInDays: 30 }),
    });
    expect(createdRes.status).toBe(201);
    expect(createdRes.headers.get("cache-control")).toBe("no-store");
    const { share: created } = (await createdRes.json()) as { share: CreatedIssueShare };
    expect(created.issueId).toBe(issueId);
    expect(created.includeReporter).toBe(false);
    expect(created.token.startsWith("tfs_")).toBe(true);
    expect(created.url).toContain(`/share/${created.token}`);
    expect(created.expiresAt).toBeDefined();

    // Only the SHA-256 hash is stored; raw token is never persisted.
    const storedRow = await requireModule(getStore(), "shares").getForIssue(issueId);
    expect(storedRow?.tokenHash).toBe(await hashToken(created.token));
    expect(storedRow?.tokenHash).not.toBe(created.token);

    // Reading returns metadata without token or tokenHash.
    const readRes = await app.request(`/api/issues/${issueId}/share`, { headers: { cookie } });
    expect(readRes.status).toBe(200);
    const readBody = (await readRes.json()) as { share: IssueShare & { token?: string; tokenHash?: string } };
    expect(readBody.share.id).toBe(created.id);
    expect(readBody.share.token).toBeUndefined();
    expect(readBody.share.tokenHash).toBeUndefined();

    // Updating includeReporter and removing expiry.
    const patchRes = await app.request(`/api/issues/${issueId}/share`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ includeReporter: true, expiresInDays: null }),
    });
    expect(patchRes.status).toBe(200);
    const { share: patched } = (await patchRes.json()) as { share: IssueShare };
    expect(patched.includeReporter).toBe(true);
    expect(patched.expiresAt).toBeUndefined();

    // Revoking disables the link immediately.
    const delRes = await app.request(`/api/issues/${issueId}/share`, { method: "DELETE", headers: { cookie } });
    expect(delRes.status).toBe(200);
    expect(await delRes.json()).toEqual({ revoked: true });

    const afterRevoke = await app.request(`/api/issues/${issueId}/share`, { headers: { cookie } });
    expect((await afterRevoke.json()) as IssueShareState).toEqual({ share: null });
    expect((await app.request(`/api/shared/${created.token}`)).status).toBe(404);
  });

  it("serves read-only guest report without auth, through share-scoped file URLs, redacting reporter details by default", async () => {
    const { cookie, issueId, project } = await seedReport();
    const share = await createShare(cookie, issueId);

    // Unauthenticated guest request: no cookies, no auth header.
    const guestRes = await app.request(`/api/shared/${share.token}`);
    expect(guestRes.status).toBe(200);
    expect(guestRes.headers.get("cache-control")).toBe("no-store");
    expect(guestRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(guestRes.headers.get("referrer-policy")).toBe("no-referrer");
    const raw = await guestRes.text();
    const guest = JSON.parse(raw) as SharedIssue & Record<string, unknown>;

    expect(guest.id).toBe(issueId);
    expect(guest.projectName).toBe(project.name);
    expect(guest.text).toBe("Checkout button freezes after applying promo code");
    expect(guest.audio?.transcript).toBe("The checkout button froze.");
    expect(guest.metadata.consoleErrors).toEqual([
      "TypeError: Cannot read properties of undefined (reading 'applyDiscount')",
    ]);

    // Internal fields omitted: no project id (not even inside a storage key),
    // no deliveries, assignee, tags or the Team's discussion.
    for (const field of [
      "projectId",
      "deliveries",
      "assigneeId",
      "assignee",
      "tags",
      "unresolvedThreadCount",
      "emails",
    ]) {
      expect(guest[field]).toBeUndefined();
    }
    expect(raw).not.toContain(project.id);
    expect(raw).not.toContain("churn list");

    // Reporter details redacted when includeReporter is false, request
    // payloads with them; the request itself stays.
    expect(raw).not.toContain("maya@acme.com");
    expect(guest.metadata.identity).toBeUndefined();
    expect(guest.metadata.fields).toBeUndefined();
    expect(guest.metadata.reviewLink).toBeUndefined();
    expect(guest.metadata.requests).toEqual([
      { at: 1, method: "POST", url: "https://app.acme.com/api/cart", status: 500, ms: 120 },
    ]);

    // Every file loads, without auth, from behind the share's own token.
    const files = {
      screenshot: guest.screenshot,
      crop: guest.crop,
      video: guest.video,
      session: guest.session,
      audio: guest.audio,
    };
    for (const [kind, file] of Object.entries(files)) {
      expect(file?.key).toBe(kind);
      const path = new URL(file?.url ?? "missing:").pathname;
      expect(path).toBe(`/api/shared/${share.token}/files/${kind}`);
      const fileRes = await app.request(path);
      expect(fileRes.status).toBe(200);
      expect(fileRes.headers.get("cache-control")).toBe("no-store");
      expect(fileRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
    const shot = await app.request(`/api/shared/${share.token}/files/screenshot`);
    expect(new Uint8Array(await shot.arrayBuffer())).toEqual(PNG);
    // A kind the report has no file for, or no such kind.
    expect((await app.request(`/api/shared/${share.token}/files/events`)).status).toBe(404);
    expect((await app.request(`/api/shared/${share.token}/files/..%2Fsecret`)).status).toBe(404);

    // Enabling includeReporter reveals identity, fields, reviewLink and payloads.
    await app.request(`/api/issues/${issueId}/share`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ includeReporter: true }),
    });
    const withReporter = (await (await app.request(`/api/shared/${share.token}`)).json()) as SharedIssue;
    expect(withReporter.metadata.identity).toEqual({
      id: "usr_42",
      name: "Maya Lin",
      email: "maya@acme.com",
      phone: "+1-555-0199",
    });
    expect(withReporter.metadata.fields).toEqual([
      { label: "Workspace", value: "Acme Prod", highlight: true },
      { label: "Plan", value: "Enterprise" },
    ]);
    expect(withReporter.metadata.reviewLink).toEqual({ id: "rl_1", name: "Dana Client" });
    expect(withReporter.metadata.requests?.[0]?.requestBody).toBe('{"email":"maya@acme.com"}');
  });

  it("stops the files the moment the link is revoked, replaced, or expires", async () => {
    const { cookie, issueId } = await seedReport();
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = new Date("2026-12-17T12:00:00Z");
    vi.setSystemTime(start);

    const first = await createShare(cookie, issueId, { expiresInDays: 7 });
    const fileUrl = (token: string) => `/api/shared/${token}/files/screenshot`;
    expect((await app.request(fileUrl(first.token))).status).toBe(200);

    // A new link replaces the old one: the old token's files stop.
    const second = await createShare(cookie, issueId, { expiresInDays: 7 });
    expect((await app.request(fileUrl(first.token))).status).toBe(404);
    expect((await app.request(fileUrl(second.token))).status).toBe(200);

    // Expired.
    vi.setSystemTime(new Date(start.getTime() + 7 * DAY + 1000));
    expect((await app.request(fileUrl(second.token))).status).toBe(404);
    vi.setSystemTime(start);
    expect((await app.request(fileUrl(second.token))).status).toBe(200);

    // Revoked.
    await app.request(`/api/issues/${issueId}/share`, { method: "DELETE", headers: { cookie } });
    expect((await app.request(fileUrl(second.token))).status).toBe(404);
    expect((await app.request(`/api/shared/${second.token}`)).status).toBe(404);
  });

  it("keeps at most one live link when two are made at once", async () => {
    const { cookie, issueId } = await seedReport();
    const [a, b] = await Promise.all([createShare(cookie, issueId), createShare(cookie, issueId)]);
    const shares = requireModule(getStore(), "shares");
    const rows = await Promise.all([a, b].map(async (s) => shares.findByTokenHash(await hashToken(s.token))));
    expect(rows.filter((row) => row?.revokedAt === null)).toHaveLength(1);
    const live = [a, b].find((_, i) => rows[i]?.revokedAt === null);
    expect((await app.request(`/api/shared/${live?.token}`)).status).toBe(200);
  });

  it("stops serving a report whose Team's plan has lapsed", async () => {
    const owner = await makeUser(undefined, { subscribed: false });
    const project = await makeProject(owner.id);
    const issue = await makeIssue(project.id);
    const token = newShareToken();
    await requireModule(getStore(), "shares").create(
      {
        issueId: issue.id,
        tokenHash: await hashToken(token),
        includeReporter: false,
        createdBy: owner.id,
        expiresAt: null,
      },
      new Date(),
    );

    expect((await app.request(`/api/shared/${token}`)).status).toBe(404);
    await subscribeUser(owner.id);
    expect((await app.request(`/api/shared/${token}`)).status).toBe(200);
  });

  it("is white-label on the plan that includes it, and Tellfix's on the others", async () => {
    for (const [plan, whiteLabel] of [
      ["starter", false],
      ["team", false],
      ["agency", true],
    ] as const) {
      const owner = await makeUser(undefined, { subscribed: false });
      await subscribeUser(owner.id, "active", { plan });
      const project = await makeProject(owner.id);
      const issue = await makeIssue(project.id);
      const cookie = await authCookie(owner.id);
      const share = await createShare(cookie, issue.id);
      const res = await app.request(`/api/shared/${share.token}`);
      expect(res.status, plan).toBe(200);
      expect(await res.json(), plan).toMatchObject({ whiteLabel });
    }
  });

  it("rate limits guests per IP", async () => {
    const { cookie, issueId } = await seedReport();
    const share = await createShare(cookie, issueId);
    const deps = fromEnv();
    const behindCloudflare = createApp({ ...deps, options: { ...deps.options, proxyTrust: { mode: "cloudflare" } } });
    const ip = `guest-${crypto.randomUUID()}`;
    const headers = { "cf-connecting-ip": ip };

    for (let i = 0; i < SHARED_RATE_LIMIT.report.max; i++) {
      expect((await behindCloudflare.request(`/api/shared/${share.token}`, { headers })).status).toBe(200);
    }
    const limited = await behindCloudflare.request(`/api/shared/${share.token}`, { headers });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    // Another client is not held up.
    expect(
      (await behindCloudflare.request(`/api/shared/${share.token}`, { headers: { "cf-connecting-ip": `${ip}-other` } }))
        .status,
    ).toBe(200);
  });

  it("returns 404 for invalid, expired, and revoked tokens without leaking existence", async () => {
    const { cookie, issueId } = await seedReport();

    // Unknown token -> 404
    expect((await app.request("/api/shared/tfs_does_not_exist")).status).toBe(404);

    // Expiring token -> works before expiry, 404 after expiry
    vi.useFakeTimers({ toFake: ["Date"] });
    const start = new Date("2026-12-17T12:00:00Z");
    vi.setSystemTime(start);

    const createdRes = await app.request(`/api/issues/${issueId}/share`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ expiresInDays: 7 }),
    });
    const { share } = (await createdRes.json()) as { share: CreatedIssueShare };

    expect((await app.request(`/api/shared/${share.token}`)).status).toBe(200);

    vi.setSystemTime(new Date(start.getTime() + 7 * DAY + 1000));
    expect((await app.request(`/api/shared/${share.token}`)).status).toBe(404);

    // GET /api/issues/:id/share also treats an expired share as inactive.
    const expiredState = (await (
      await app.request(`/api/issues/${issueId}/share`, { headers: { cookie } })
    ).json()) as IssueShareState;
    expect(expiredState).toEqual({ share: null });
  });

  it("serves plain-text Markdown via ?format=markdown, ?format=md, or Accept: text/markdown with redaction and guest headers", async () => {
    const { cookie, issueId, project } = await seedReport();
    const share = await createShare(cookie, issueId);

    for (const [path, headers] of [
      [`/api/shared/${share.token}?format=markdown`, undefined],
      [`/api/shared/${share.token}?format=md`, undefined],
      [`/api/shared/${share.token}`, { accept: "text/markdown" }],
      [`/api/shared/${share.token}`, { accept: "application/json;q=0.2, text/markdown;q=0.8" }],
    ] as const) {
      const res = await app.request(path, headers ? { headers } : undefined);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");

      const md = await res.text();
      expect(md).toContain("# Checkout button freezes after applying promo code");
      expect(md).toContain(`- **Project:** ${project.name}`);
      expect(md).toContain(`- **Report ID:** ${issueId}`);
      expect(md).toContain("The checkout button froze.");
      expect(md).toContain("Cannot read properties of undefined");
      expect(md).toContain(`/api/shared/${share.token}/files/screenshot`);
      expect(md).toContain(`/api/shared/${share.token}/files/session`);
      // Internal and redacted reporter details stay out.
      expect(md).not.toContain(project.id);
      expect(md).not.toContain("churn list");
      expect(md).not.toContain("maya@acme.com");
      expect(md).not.toContain("Maya Lin");
      expect(md).not.toContain("Dana Client");
    }

    for (const accept of [
      "text/markdown;q=0",
      "application/json, text/markdown;q=0",
      "text/markdown;q=0.5, application/json",
      "application/json, text/markdown",
    ]) {
      const res = await app.request(`/api/shared/${share.token}`, { headers: { accept } });
      expect(res.headers.get("content-type")).toContain("application/json");
    }

    // Explicit ?format=json overrides Accept: text/markdown.
    const jsonRes = await app.request(`/api/shared/${share.token}?format=json`, {
      headers: { accept: "text/markdown" },
    });
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get("content-type")).toContain("application/json");

    // Enabling includeReporter reveals reporter details in Markdown too.
    await app.request(`/api/issues/${issueId}/share`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ includeReporter: true }),
    });
    const withReporterRes = await app.request(`/api/shared/${share.token}?format=markdown`);
    expect(withReporterRes.status).toBe(200);
    const withReporterMd = await withReporterRes.text();
    expect(withReporterMd).toContain("Maya Lin <maya@acme.com>");
    expect(withReporterMd).toContain("Workspace");
    expect(withReporterMd).toContain("Dana Client");
    expect(withReporterMd).toContain('{"email":"maya@acme.com"}');

    // Revoking immediately blocks the Markdown endpoint as well.
    await app.request(`/api/issues/${issueId}/share`, { method: "DELETE", headers: { cookie } });
    expect((await app.request(`/api/shared/${share.token}?format=markdown`)).status).toBe(404);
  });

  it("isolates public comments, enforces opt-in guest commenting, notifies team, and blocks a revoked link", async () => {
    const { me, cookie, issueId, project } = await seedReport();
    // Seed a public team comment alongside the existing internal comment from seedReport().
    await requireModule(getStore(), "collaboration").createComment({
      issueId,
      authorId: me.id,
      parentCommentId: null,
      visibility: "public",
      body: "Public team reply: can you share your browser version?",
      mentionedUserIds: [],
    });
    // Set project teamAlertEmails fallback for guest comment notifications.
    await getStore().projects.update(project.id, { teamAlertEmails: ["alerts@acme.test"] });

    // Default share has allowGuestComments: false.
    const share = await createShare(cookie, issueId);
    expect(share.allowGuestComments).toBe(false);
    const sharedBefore = (await (await app.request(`/api/shared/${share.token}`)).json()) as SharedIssue;
    expect(sharedBefore.allowGuestComments).toBe(false);

    // Guest comment endpoints return 403 with guest headers when disabled.
    const disabledGet = await app.request(`/api/shared/${share.token}/comments`);
    expect(disabledGet.status).toBe(403);
    expect(disabledGet.headers.get("cache-control")).toBe("no-store");
    expect(disabledGet.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const disabledPost = await app.request(`/api/shared/${share.token}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ guestName: "Pat", body: "Hello" }),
    });
    expect(disabledPost.status).toBe(403);

    // Enable allowGuestComments via PATCH.
    const enableRes = await app.request(`/api/issues/${issueId}/share`, {
      method: "PATCH",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({ allowGuestComments: true }),
    });
    expect(enableRes.status).toBe(200);
    expect(((await enableRes.json()) as { share: IssueShare }).share.allowGuestComments).toBe(true);

    // GET /api/shared/:token/comments returns ONLY public comments and never leaks internal notes or team emails.
    const listRes = await app.request(`/api/shared/${share.token}/comments`);
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("cache-control")).toBe("no-store");
    expect(listRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(listRes.headers.get("referrer-policy")).toBe("no-referrer");
    const listRaw = await listRes.text();
    expect(listRaw).not.toContain("churn list");
    expect(listRaw).not.toContain(me.email);
    const comments = JSON.parse(listRaw) as SharedComment[];
    expect(comments).toHaveLength(1);
    expect(comments[0]!.authorKind).toBe("team");
    expect(comments[0]!.body).toBe("Public team reply: can you share your browser version?");

    // Reject oversized guest body (>4000 chars).
    const tooLong = await app.request(`/api/shared/${share.token}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ guestName: "Pat", body: "x".repeat(4001) }),
    });
    expect(tooLong.status).toBe(400);

    // POST /api/shared/:token/comments creates a public guest comment and notifies project.teamAlertEmails.
    const sendSpy = vi.spyOn(getEmailer(), "send").mockResolvedValue({ id: "msg_guest" });
    try {
      const postRes = await app.request(`/api/shared/${share.token}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          guestName: "Pat Guest",
          guestEmail: "pat.guest@external.test",
          body: "Safari 18 on macOS",
        }),
      });
      expect(postRes.status).toBe(201);
      expect(postRes.headers.get("cache-control")).toBe("no-store");
      expect(postRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      const postRaw = await postRes.text();
      expect(postRaw).not.toContain("pat.guest@external.test");
      const created = JSON.parse(postRaw) as SharedComment;
      expect(created.authorKind).toBe("guest");
      expect(created.authorName).toBe("Pat Guest");
      expect(created.body).toBe("Safari 18 on macOS");

      await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1), { timeout: 4000 });
      expect(sendSpy.mock.calls[0]![0].to).toBe("alerts@acme.test");
      expect(sendSpy.mock.calls[0]![0].text).toContain("Safari 18 on macOS");
    } finally {
      sendSpy.mockRestore();
    }

    // Revoking immediately returns 404 for both GET and POST comments.
    await app.request(`/api/issues/${issueId}/share`, { method: "DELETE", headers: { cookie } });
    expect((await app.request(`/api/shared/${share.token}/comments`)).status).toBe(404);
    expect(
      (
        await app.request(`/api/shared/${share.token}/comments`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ guestName: "Pat", body: "After revoke" }),
        })
      ).status,
    ).toBe(404);
  });

  it("takes a guest's reply to a public thread of its own report, one level deep", async () => {
    const { me, cookie, issueId } = await seedReport();
    const other = await seedReport();
    const collab = requireModule(getStore(), "collaboration");
    const comment = { authorId: me.id, parentCommentId: null, body: "Which browser?", mentionedUserIds: [] };
    const root = await collab.createComment({ ...comment, issueId, visibility: "public" });
    const internal = await collab.createComment({ ...comment, issueId, visibility: "internal" });
    const elsewhere = await collab.createComment({ ...comment, issueId: other.issueId, visibility: "public" });
    const share = await createShare(cookie, issueId, { allowGuestComments: true });
    const reply = (parentCommentId: string) =>
      app.request(`/api/shared/${share.token}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ guestName: "Pat", body: "Safari 18", parentCommentId }),
      });
    const sendSpy = vi.spyOn(getEmailer(), "send").mockResolvedValue({ id: "msg_reply" });
    try {
      const posted = await reply(root.id);
      expect(posted.status).toBe(201);
      const created = (await posted.json()) as SharedComment;
      expect(created.parentCommentId).toBe(root.id);

      // An internal note answers as if it weren't there, like another report's thread.
      expect((await reply(internal.id)).status).toBe(404);
      expect((await reply(elsewhere.id)).status).toBe(404);
      expect((await reply(crypto.randomUUID())).status).toBe(404);
      expect((await reply(created.id)).status).toBe(400);

      const listed = (await (await app.request(`/api/shared/${share.token}/comments`)).json()) as SharedComment[];
      expect(listed.map((c) => [c.id, c.parentCommentId])).toEqual([
        [root.id, undefined],
        [created.id, root.id],
      ]);
    } finally {
      sendSpy.mockRestore();
    }
  });

  it("rate-limits guest comment writes per IP", async () => {
    const { cookie, issueId } = await seedReport();
    const share = await createShare(cookie, issueId, { allowGuestComments: true });
    const deps = fromEnv();
    const behindCloudflare = createApp({ ...deps, options: { ...deps.options, proxyTrust: { mode: "cloudflare" } } });
    const sendSpy = vi.spyOn(getEmailer(), "send").mockResolvedValue({ id: "msg_rl" });
    try {
      const ip = `203.0.113.${Math.floor(Math.random() * 200) + 10}`;
      const headers = { "content-type": "application/json", "cf-connecting-ip": ip };
      for (let i = 0; i < SHARED_RATE_LIMIT.commentWrite.max; i++) {
        const res = await behindCloudflare.request(`/api/shared/${share.token}/comments`, {
          method: "POST",
          headers,
          body: JSON.stringify({ guestName: "Guest", body: `Comment ${i}` }),
        });
        expect(res.status).toBe(201);
      }
      const limited = await behindCloudflare.request(`/api/shared/${share.token}/comments`, {
        method: "POST",
        headers,
        body: JSON.stringify({ guestName: "Guest", body: "Too many" }),
      });
      expect(limited.status).toBe(429);
      expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    } finally {
      sendSpy.mockRestore();
    }
  });

  /** The app as Cloudflare fronts it, and a guest posting from any address. */
  function guestFrom(token: string) {
    const deps = fromEnv();
    const fronted = createApp({ ...deps, options: { ...deps.options, proxyTrust: { mode: "cloudflare" } } });
    return (ip: string, body: object = {}) =>
      fronted.request(`/api/shared/${token}/comments`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": ip },
        body: JSON.stringify({ guestName: "Guest", body: "Hello", ...body }),
      });
  }

  /** `count` posts, each from its own IPv4 address: how many got each status. */
  async function postFromMany(post: ReturnType<typeof guestFrom>, count: number, net: number) {
    const statuses: Record<number, number> = {};
    for (let i = 0; i < count; i++) {
      const { status } = await post(`198.18.${net}.${i + 1}`);
      statuses[status] = (statuses[status] ?? 0) + 1;
    }
    return statuses;
  }

  it("counts an IPv6 guest by /64, so changing address within it doesn't help", async () => {
    const { cookie, issueId } = await seedReport();
    const post = guestFrom((await createShare(cookie, issueId, { allowGuestComments: true })).token);
    const { max } = SHARED_RATE_LIMIT.commentWrite;
    for (let i = 0; i < max; i++) expect((await post(`2001:db8:7:7::${i + 1}`)).status).toBe(201);
    expect((await post("2001:db8:7:7:ffff::1")).status).toBe(429);
    expect((await post("2001:db8:7:8::1")).status).toBe(201);
  });

  it("caps guest comments per link by the minute and by the day, whatever address they come from", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-22T10:00:00Z") });
    const { cookie, issueId } = await seedReport();
    const post = guestFrom((await createShare(cookie, issueId, { allowGuestComments: true })).token);
    const minute = SHARED_RATE_LIMIT.commentWriteToken.max;
    const day = SHARED_RATE_LIMIT.commentWriteTokenDay.max;
    expect(await postFromMany(post, minute + 1, 0)).toEqual({ 201: minute, 429: 1 });
    let left = day - minute;
    for (let net = 1; left > 0; net++) {
      vi.setSystemTime(Date.now() + 61_000);
      const count = Math.min(left, minute);
      expect(await postFromMany(post, count, net)).toEqual({ 201: count });
      left -= count;
    }
    vi.setSystemTime(Date.now() + 61_000);
    const over = await post("198.18.99.1");
    expect(over.status).toBe(429);
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(60 * 60);
    vi.setSystemTime(Date.now() + DAY);
    expect((await post("198.18.99.1")).status).toBe(201);
  }, 15_000);

  it("stops taking guest comments once the report has its fill, and not for the team's own", async () => {
    const { me, cookie, issueId } = await seedReport();
    const post = guestFrom((await createShare(cookie, issueId, { allowGuestComments: true })).token);
    const collab = requireModule(getStore(), "collaboration");
    const comment = { issueId, parentCommentId: null, visibility: "public" as const, body: "x", mentionedUserIds: [] };
    await collab.createComment({ ...comment, authorId: me.id });
    const guests = [];
    for (let i = 0; i < MAX_GUEST_COMMENTS - 1; i++) {
      guests.push(await collab.createComment({ ...comment, authorId: null, guestName: "Guest" }));
    }
    expect((await post("198.18.0.1")).status).toBe(201);
    expect((await post("198.18.0.2")).status).toBe(403);
    await collab.deleteComment(guests[0]!.id);
    expect((await post("198.18.0.3")).status).toBe(201);
  });

  it("caps the emails guest comments send, per report and per project, and still keeps the comments", async () => {
    const { cookie, issueId, project } = await seedReport();
    const { perReport, perProject } = GUEST_COMMENT_EMAIL_LIMITS;
    const alerts = Array.from({ length: 20 }, (_, i) => `alert${i}@acme.test`);
    await getStore().projects.update(project.id, { teamAlertEmails: alerts });
    const sendSpy = vi.spyOn(getEmailer(), "send").mockResolvedValue({ id: "msg" });
    try {
      const share = await createShare(cookie, issueId, { allowGuestComments: true });
      const post = guestFrom(share.token);
      for (let i = 0; i < perReport.max + 2; i++) expect((await post(`198.18.0.${i + 1}`)).status).toBe(201);
      await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(perReport.max * alerts.length));

      const other = await makeIssue(project.id);
      const second = guestFrom((await createShare(cookie, other.id, { allowGuestComments: true })).token);
      for (let i = 0; i < perReport.max; i++) expect((await second(`198.18.1.${i + 1}`)).status).toBe(201);
      await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(perProject.max), { timeout: 4000 });
      // Time for one too many to show up.
      await new Promise((r) => setTimeout(r, 200));
      expect(sendSpy).toHaveBeenCalledTimes(perProject.max);

      const list = (await (await app.request(`/api/shared/${share.token}/comments`)).json()) as SharedComment[];
      expect(list).toHaveLength(perReport.max + 2);
    } finally {
      sendSpy.mockRestore();
    }
  });

  it("turns away an oversized guest body before reading it", async () => {
    const { cookie, issueId } = await seedReport();
    const post = guestFrom((await createShare(cookie, issueId, { allowGuestComments: true })).token);
    const res = await post("198.18.0.1", { junk: "x".repeat(40_000) });
    expect(res.status).toBe(413);
    expect(res.headers.get("cache-control")).toBe("no-store");
    // The longest comment allowed fits, even in a script of 3-byte characters.
    expect((await post("198.18.0.1", { body: "\u0905".repeat(4000) })).status).toBe(201);
  });

  it("puts a guest's name on one line, with nothing that hides or reverses text", async () => {
    const { cookie, issueId, project } = await seedReport();
    await getStore().projects.update(project.id, { teamAlertEmails: ["alerts@acme.test"] });
    const sendSpy = vi.spyOn(getEmailer(), "send").mockResolvedValue({ id: "msg" });
    try {
      const post = guestFrom((await createShare(cookie, issueId, { allowGuestComments: true })).token);
      const res = await post("198.18.0.1", { guestName: "Dana\r\nBcc: x@y.test\u0000\u202E" });
      expect(((await res.json()) as SharedComment).authorName).toBe("Dana Bcc: x@y.test");
      await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));
      expect(sendSpy.mock.calls[0]![0].subject).toMatch(/^Dana Bcc: x@y\.test commented/);
      expect((await post("198.18.0.1", { guestName: "\n\u0007 " })).status).toBe(400);
    } finally {
      sendSpy.mockRestore();
    }
  });

  it("labels a teammate's comment as the team's once their Account is gone", async () => {
    const { cookie, issueId } = await seedReport();
    const share = await createShare(cookie, issueId, { allowGuestComments: true });
    await requireModule(getStore(), "collaboration").createComment({
      issueId,
      authorId: null,
      parentCommentId: null,
      visibility: "public",
      body: "From someone who left",
      mentionedUserIds: [],
    });
    const [comment] = (await (await app.request(`/api/shared/${share.token}/comments`)).json()) as SharedComment[];
    expect(comment).toMatchObject({ authorKind: "team", authorName: "Team" });
  });

  it("falls back to Team for blank display names, resolves former members via auth, and never exposes emails", async () => {
    const { cookie, issueId, project } = await seedReport();
    const share = await createShare(cookie, issueId, { allowGuestComments: true });
    const adapter = getStore().auth.adapter();
    const blank = await adapter.createUser!({
      id: crypto.randomUUID(),
      email: "blank-secret@acme.test",
      emailVerified: null,
      name: "   ",
    });
    await addMember(project.teamId, blank.id, "member");
    const former = await adapter.createUser!({
      id: crypto.randomUUID(),
      email: "former-secret@acme.test",
      emailVerified: null,
      name: "  Alex Former  ",
    });
    const collab = requireModule(getStore(), "collaboration");
    await collab.createComment({
      issueId,
      authorId: blank.id,
      parentCommentId: null,
      visibility: "public",
      body: "Blank name reply",
      mentionedUserIds: [],
    });
    await collab.createComment({
      issueId,
      authorId: former.id,
      parentCommentId: null,
      visibility: "public",
      body: "Former member reply",
      mentionedUserIds: [],
    });
    const res = await app.request(`/api/shared/${share.token}/comments`);
    expect(res.status).toBe(200);
    const raw = await res.text();
    expect(raw).not.toContain("blank-secret@acme.test");
    expect(raw).not.toContain("former-secret@acme.test");
    const comments = JSON.parse(raw) as SharedComment[];
    expect(comments.find((c) => c.body === "Blank name reply")).toMatchObject({
      authorKind: "team",
      authorName: "Team",
    });
    expect(comments.find((c) => c.body === "Former member reply")).toMatchObject({
      authorKind: "team",
      authorName: "Alex Former",
    });
  });

  it("answers 404 on the comment routes of an expired link, and of a Team without a plan", async () => {
    const both = async (token: string) => [
      (await app.request(`/api/shared/${token}/comments`)).status,
      (await guestFrom(token)("198.18.0.1")).status,
    ];
    const { cookie, issueId } = await seedReport();
    const share = await createShare(cookie, issueId, { allowGuestComments: true });
    expect(await both(share.token)).toEqual([200, 201]);
    await requireModule(getStore(), "shares").updateForIssue(issueId, { expiresAt: new Date(Date.now() - 1000) });
    expect(await both(share.token)).toEqual([404, 404]);

    const owner = await makeUser(undefined, { subscribed: false });
    const issue = await makeIssue((await makeProject(owner.id)).id);
    const token = newShareToken();
    await requireModule(getStore(), "shares").create(
      {
        issueId: issue.id,
        tokenHash: await hashToken(token),
        includeReporter: false,
        allowGuestComments: true,
        createdBy: owner.id,
        expiresAt: null,
      },
      new Date(),
    );
    expect(await both(token)).toEqual([404, 404]);
    await subscribeUser(owner.id);
    expect(await both(token)).toEqual([200, 201]);
  });

  it("resolves guest file range requests in one store call and enforces live revocation, expiry, and billing", async () => {
    const { cookie, issueId, project } = await seedReport();
    const videoKey = `${project.id}/${issueId}/recording.webm`;
    const videoBytes = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    await getStorage().put(videoKey, videoBytes, "video/webm");

    vi.useFakeTimers({ toFake: ["Date"] });
    const start = new Date("2026-12-17T12:00:00Z");
    vi.setSystemTime(start);

    const share = await createShare(cookie, issueId, { expiresInDays: 7 });

    const deps = fromEnv();
    const baseStore = deps.store;
    const baseShares = requireModule(baseStore, "shares");
    const baseBilling = requireModule(baseStore, "billing");
    const baseTeams = requireModule(baseStore, "teams");
    const resolveSpy = vi.fn((tokenHash: string) => baseShares.resolveByTokenHash!(tokenHash));
    const findSpy = vi.fn((tokenHash: string) => baseShares.findByTokenHash(tokenHash));
    const issueGetSpy = vi.fn((id: string) => baseStore.issues.get(id));
    const projectGetSpy = vi.fn((id: string) => baseStore.projects.get(id));
    const ownersSpy = vi.fn((teamIds: readonly string[]) => baseTeams.ownersForTeams(teamIds));
    const subsSpy = vi.fn((userIds: readonly string[]) => baseBilling.subscriptionsForUsers(userIds));
    const trialsSpy = vi.fn((emails: readonly string[]) => baseBilling.trialsForEmails(emails));

    const instrumentedStore = new Proxy(baseStore, {
      get(target, prop, receiver) {
        if (prop === "issues")
          return new Proxy(target.issues, { get: (t, p, r) => (p === "get" ? issueGetSpy : Reflect.get(t, p, r)) });
        if (prop === "projects")
          return new Proxy(target.projects, { get: (t, p, r) => (p === "get" ? projectGetSpy : Reflect.get(t, p, r)) });
        if (prop === "teams")
          return new Proxy(baseTeams, {
            get: (t, p, r) => (p === "ownersForTeams" ? ownersSpy : Reflect.get(t, p, r)),
          });
        if (prop === "billing") {
          return new Proxy(baseBilling, {
            get: (t, p, r) => {
              if (p === "subscriptionsForUsers") return subsSpy;
              if (p === "trialsForEmails") return trialsSpy;
              return Reflect.get(t, p, r);
            },
          });
        }
        if (prop === "shares") {
          return new Proxy(baseShares, {
            get: (t, p, r) => {
              if (p === "findByTokenHash") return findSpy;
              if (p === "resolveByTokenHash") return resolveSpy;
              return Reflect.get(t, p, r);
            },
          });
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const instrumented = createApp({ ...deps, store: instrumentedStore });

    const firstRange = await instrumented.request(`/api/shared/${share.token}/files/video`, {
      headers: { range: "bytes=0-3" },
    });
    expect(firstRange.status).toBe(206);
    expect(firstRange.headers.get("content-range")).toBe("bytes 0-3/10");
    expect(firstRange.headers.get("cache-control")).toBe("no-store");
    expect(firstRange.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(firstRange.headers.get("referrer-policy")).toBe("no-referrer");
    expect(new Uint8Array(await firstRange.arrayBuffer())).toEqual(new Uint8Array([0, 1, 2, 3]));

    const secondRange = await instrumented.request(`/api/shared/${share.token}/files/video`, {
      headers: { range: "bytes=4-9" },
    });
    expect(secondRange.status).toBe(206);
    expect(new Uint8Array(await secondRange.arrayBuffer())).toEqual(new Uint8Array([4, 5, 6, 7, 8, 9]));

    const invalidRange = await instrumented.request(`/api/shared/${share.token}/files/video`, {
      headers: { range: "bytes=50-60" },
    });
    expect(invalidRange.status).toBe(416);

    const full = await instrumented.request(`/api/shared/${share.token}/files/video`);
    expect(full.status).toBe(200);
    expect(new Uint8Array(await full.arrayBuffer())).toEqual(videoBytes);

    // Every request resolved the share, issue, project, and team billing in one call.
    expect(resolveSpy).toHaveBeenCalledTimes(4);
    expect(findSpy).not.toHaveBeenCalled();
    expect(issueGetSpy).not.toHaveBeenCalled();
    expect(projectGetSpy).not.toHaveBeenCalled();
    expect(ownersSpy).not.toHaveBeenCalled();
    expect(subsSpy).not.toHaveBeenCalled();
    expect(trialsSpy).not.toHaveBeenCalled();

    // Expiry stops range requests immediately.
    vi.setSystemTime(new Date(start.getTime() + 7 * DAY + 1000));
    expect(
      (await instrumented.request(`/api/shared/${share.token}/files/video`, { headers: { range: "bytes=0-3" } }))
        .status,
    ).toBe(404);
    vi.setSystemTime(start);

    // Replacement and revocation stop range requests immediately.
    const replaced = await createShare(cookie, issueId, { expiresInDays: 7 });
    expect(
      (await instrumented.request(`/api/shared/${share.token}/files/video`, { headers: { range: "bytes=0-3" } }))
        .status,
    ).toBe(404);
    expect(
      (await instrumented.request(`/api/shared/${replaced.token}/files/video`, { headers: { range: "bytes=0-3" } }))
        .status,
    ).toBe(206);

    await app.request(`/api/issues/${issueId}/share`, { method: "DELETE", headers: { cookie } });
    expect(
      (await instrumented.request(`/api/shared/${replaced.token}/files/video`, { headers: { range: "bytes=0-3" } }))
        .status,
    ).toBe(404);
  });

  it("matches case-insensitive trials and multi-owner billing in consolidated share lookup", async () => {
    const lapsedOwner = await makeUser(`Lapsed-${crypto.randomUUID()}@Example.COM`, { subscribed: false });
    const trialOwner = await makeUser(`Trial-${crypto.randomUUID()}@Example.COM`, { subscribed: false });
    const store = getStore();
    const team = await store.teams!.create({ name: "Multi Owner", ownerId: lapsedOwner.id });
    const invite = await store.teams!.createInvite({
      teamId: team.id,
      email: trialOwner.email.toLowerCase(),
      role: "admin",
      invitedBy: lapsedOwner.id,
      expiresAt: new Date(Date.now() + DAY),
    });
    expect(await store.teams!.acceptInvite(invite.id, trialOwner.id, new Date())).toEqual({
      status: "accepted",
      teamId: team.id,
    });
    expect(await store.teams!.setRole(team.id, trialOwner.id, "owner", lapsedOwner.id)).toBe("done");

    const project = await store.projects.create({
      teamId: team.id,
      name: "Multi Owner Project",
      key: generateProjectKey(),
      allowedOrigins: [],
    });
    const issue = await makeIssue(project.id);
    const token = newShareToken();
    await requireModule(store, "shares").create(
      {
        issueId: issue.id,
        tokenHash: await hashToken(token),
        includeReporter: false,
        createdBy: lapsedOwner.id,
        expiresAt: null,
      },
      new Date(),
    );

    // Neither owner has a plan or trial yet.
    expect((await app.request(`/api/shared/${token}`)).status).toBe(404);

    // A live trial on the second owner (with mixed-case email) grants access.
    await seedTrial(trialOwner, { startedAt: new Date(Date.now() - DAY), endsAt: new Date(Date.now() + DAY) });
    expect((await app.request(`/api/shared/${token}`)).status).toBe(200);
  });

  it("falls back to sequential lookup when a custom store omits resolveByTokenHash", async () => {
    const { cookie, issueId } = await seedReport();
    const share = await createShare(cookie, issueId);

    const deps = fromEnv();
    const baseShares = requireModule(deps.store, "shares");
    const legacyShares = {
      create: baseShares.create.bind(baseShares),
      getForIssue: baseShares.getForIssue.bind(baseShares),
      findByTokenHash: baseShares.findByTokenHash.bind(baseShares),
      updateForIssue: baseShares.updateForIssue.bind(baseShares),
      revokeForIssue: baseShares.revokeForIssue.bind(baseShares),
    };
    const legacyStore = new Proxy(deps.store, {
      get: (target, prop, receiver) => (prop === "shares" ? legacyShares : Reflect.get(target, prop, receiver)),
    });
    const legacyApp = createApp({ ...deps, store: legacyStore });

    expect((await legacyApp.request(`/api/shared/${share.token}`)).status).toBe(200);
    expect((await legacyApp.request(`/api/shared/${share.token}/files/screenshot`)).status).toBe(200);

    await app.request(`/api/issues/${issueId}/share`, { method: "DELETE", headers: { cookie } });
    expect((await legacyApp.request(`/api/shared/${share.token}/files/screenshot`)).status).toBe(404);
  });
});
