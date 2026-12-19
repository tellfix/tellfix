import type { CreatedIssueShare, IssueShare, IssueShareState, SharedIssue } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { hashToken } from "../src/auth/tokens.ts";
import { getStorage } from "../src/storage/index.ts";
import { getStore } from "../src/store/index.ts";
import { requireModule } from "../src/store/modules.ts";
import { authCookie, makeProject, makeUser, REPORT_METADATA } from "./helpers.ts";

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
    },
  });
  await getStore().issues.setTranscript(issueId, "audio", { status: "done", text: "The checkout button froze." });

  return { me, project, cookie, issueId };
}

describe("guest report share links", () => {
  it("gates /api/issues/:id/share by issueAccess (401 unauthenticated, 404 other team)", async () => {
    const { issueId } = await seedReport();
    const outsider = await makeUser();
    const outsiderCookie = await authCookie(outsider.id);

    expect((await app.request(`/api/issues/${issueId}/share`)).status).toBe(401);
    expect((await app.request(`/api/issues/${issueId}/share`, { method: "POST" })).status).toBe(401);

    expect(
      (await app.request(`/api/issues/${issueId}/share`, { headers: { cookie: outsiderCookie } })).status,
    ).toBe(404);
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

  it("serves read-only guest report without auth, rewrites media to /f/:token, and redacts reporter PII by default", async () => {
    const { cookie, issueId, project } = await seedReport();

    const createdRes = await app.request(`/api/issues/${issueId}/share`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const { share } = (await createdRes.json()) as { share: CreatedIssueShare };

    // Unauthenticated guest request: no cookies, no auth header.
    const guestRes = await app.request(`/api/shared/${share.token}`);
    expect(guestRes.status).toBe(200);
    expect(guestRes.headers.get("cache-control")).toBe("no-store");
    const guest = (await guestRes.json()) as SharedIssue & { projectId?: string; deliveries?: unknown };

    expect(guest.id).toBe(issueId);
    expect(guest.projectName).toBe(project.name);
    expect(guest.text).toBe("Checkout button freezes after applying promo code");
    expect(guest.audio?.transcript).toBe("The checkout button froze.");
    expect(guest.metadata.consoleErrors).toEqual([
      "TypeError: Cannot read properties of undefined (reading 'applyDiscount')",
    ]);

    // Internal fields omitted.
    expect(guest.projectId).toBeUndefined();
    expect(guest.deliveries).toBeUndefined();

    // Reporter PII redacted when includeReporter is false.
    expect(guest.metadata.identity).toBeUndefined();
    expect(guest.metadata.fields).toBeUndefined();
    expect(guest.metadata.reviewLink).toBeUndefined();

    // All media URLs rewritten to cookieless `/f/:token` links that load without auth.
    for (const url of [
      guest.screenshot?.url,
      guest.crop?.url,
      guest.video?.url,
      guest.session?.url,
      guest.audio?.url,
    ]) {
      expect(url).toMatch(/\/f\/[^/]+$/);
      const path = new URL(url!).pathname;
      const fileRes = await app.request(path);
      expect(fileRes.status).toBe(200);
      expect(fileRes.headers.get("access-control-allow-origin")).toBe("*");
    }

    // Enabling includeReporter reveals identity, fields, and reviewLink.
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
});
