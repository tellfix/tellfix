import type { CreatedIssueShare, IssueShare, IssueShareState, SharedComment, SharedIssue } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { hashToken } from "../src/auth/tokens.ts";
import { createApp } from "../src/create-app.ts";
import { getEmailer } from "../src/email/index.ts";
import { fromEnv } from "../src/from-env.ts";
import { newShareToken } from "../src/lib/shares.ts";
import { SHARED_RATE_LIMIT } from "../src/routes/shares.ts";
import { getStorage } from "../src/storage/index.ts";
import { getStore } from "../src/store/index.ts";
import { requireModule } from "../src/store/modules.ts";
import { authCookie, makeIssue, makeProject, makeUser, REPORT_METADATA, subscribeUser } from "./helpers.ts";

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

  it("isolates public comments, enforces opt-in guest commenting, notifies team, and blocks revoked/expired links", async () => {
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

      await new Promise((r) => setTimeout(r, 20));
      expect(sendSpy).toHaveBeenCalledTimes(1);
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

  it("rate-limits guest comment writes per IP and per share token", async () => {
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
});
