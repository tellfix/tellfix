import type { CreatedReviewLink, ReviewLink, ReviewLinks, WidgetAccess } from "@tellfix/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { hashToken } from "../src/auth/tokens.ts";
import { REVIEW_TOUCH_INTERVAL_MS } from "../src/lib/review-links.ts";
import { getStore } from "../src/store/index.ts";
import { requireModule } from "../src/store/modules.ts";
import { stored } from "./harness.ts";
import { addMember, authCookie, makeProject, makeUser, REPORT_METADATA, teamOf } from "./helpers.ts";

// Review links: a project's team makes one per reviewer, the widget asks
// whether to show and who is reviewing, and every report is checked against
// the link again, so revoking one ends it on the next request.

const DAY = 24 * 60 * 60_000;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

afterEach(() => vi.useRealTimers());

const links = () => requireModule(getStore(), "reviewLinks");

async function owner() {
  const me = await makeUser();
  const project = await makeProject(me.id);
  return { me, project, cookie: await authCookie(me.id) };
}

async function createLink(projectId: string, cookie: string, body: object = { name: "Dana Client" }) {
  return app.request(`/api/projects/${projectId}/review-links`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function made(projectId: string, cookie: string, body?: object): Promise<CreatedReviewLink> {
  const res = await createLink(projectId, cookie, body);
  expect(res.status).toBe(201);
  return (await res.json()) as CreatedReviewLink;
}

async function revoke(projectId: string, linkId: string, cookie: string) {
  return app.request(`/api/projects/${projectId}/review-links/${linkId}`, { method: "DELETE", headers: { cookie } });
}

async function setRequired(projectId: string, required: boolean, cookie: string) {
  return app.request(`/api/projects/${projectId}/review-links/required`, {
    method: "PUT",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ required }),
  });
}

async function access(projectKey: string, reviewToken?: string, headers: Record<string, string> = {}) {
  const res = await app.request("/ingest/access", {
    method: "POST",
    // What the widget sends: JSON as text/plain, so no preflight.
    headers: { "content-type": "text/plain;charset=UTF-8", ...headers },
    body: JSON.stringify({ projectKey, ...(reviewToken !== undefined && { reviewToken }) }),
  });
  return { res, body: (await res.json()) as WidgetAccess & { error?: string } };
}

async function report(projectKey: string, over: { reviewToken?: string; metadata?: object } = {}) {
  const fd = new FormData();
  fd.append(
    "json",
    JSON.stringify({
      projectKey,
      text: "the total is wrong",
      metadata: over.metadata ?? REPORT_METADATA,
      ...(over.reviewToken !== undefined && { reviewToken: over.reviewToken }),
    }),
  );
  fd.append("screenshot", new File([PNG], "s.png", { type: "image/png" }));
  const res = await app.request("/ingest", { method: "POST", body: fd });
  const body = (await res.json()) as { id?: string; error?: string; code?: string };
  const row = body.id ? (await stored.issues(body.id))[0] : undefined;
  return { res, body, row };
}

/** What the widget captures for someone the host app hasn't identified. */
const { identity: _identity, ...ANONYMOUS } = REPORT_METADATA;

describe("making review links", () => {
  it("hands the token out once, and keeps only its hash", async () => {
    const { project, cookie } = await owner();
    const res = await createLink(project.id, cookie, { name: "  Dana Client ", email: "dana@client.test" });
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const link = (await res.json()) as CreatedReviewLink;
    expect(link).toMatchObject({ name: "Dana Client", email: "dana@client.test" });
    expect(link.token).toMatch(/^tfr_[A-Za-z0-9_-]{43}$/);
    // 30 days unless asked otherwise.
    expect(Date.parse(link.expiresAt ?? "") - Date.parse(link.createdAt)).toBeGreaterThan(29 * DAY);

    const row = await links().find(await hashToken(link.token));
    expect(row).toMatchObject({ id: link.id, projectId: project.id, revokedAt: null });
    expect(JSON.stringify(row)).not.toContain(link.token);

    const listed = await app.request(`/api/projects/${project.id}/review-links`, { headers: { cookie } });
    const body = (await listed.json()) as ReviewLinks;
    expect(body.required).toBe(false);
    expect(body.links).toHaveLength(1);
    expect(body.links[0]).not.toHaveProperty("token");
    expect(JSON.stringify(body)).not.toContain(link.token);
  });

  it("makes every link with a token of its own", async () => {
    const { project, cookie } = await owner();
    const a = await made(project.id, cookie);
    const b = await made(project.id, cookie);
    expect(a.token).not.toBe(b.token);
  });

  it("takes a link that never expires, and a blank email as none", async () => {
    const { project, cookie } = await owner();
    const link = await made(project.id, cookie, { name: "Dana", email: " ", expiresInDays: null });
    expect(link).not.toHaveProperty("expiresAt");
    expect(link).not.toHaveProperty("email");
  });

  it("refuses a link with no name, a bad email or a bad expiry", async () => {
    const { project, cookie } = await owner();
    for (const body of [{ name: " " }, { name: "Dana", email: "not-an-email" }, { name: "Dana", expiresInDays: 0 }]) {
      expect((await createLink(project.id, cookie, body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it("lets members see the links and only admins change them", async () => {
    const { me, project, cookie } = await owner();
    const link = await made(project.id, cookie);
    const member = await makeUser();
    await addMember(await teamOf(me.id), member.id, "member");
    const memberCookie = await authCookie(member.id);

    const listed = await app.request(`/api/projects/${project.id}/review-links`, { headers: { cookie: memberCookie } });
    expect(listed.status).toBe(200);
    expect((await createLink(project.id, memberCookie)).status).toBe(403);
    expect((await revoke(project.id, link.id, memberCookie)).status).toBe(403);
    expect((await setRequired(project.id, true, memberCookie)).status).toBe(403);

    // Someone outside the team learns nothing.
    const stranger = await authCookie((await makeUser()).id);
    expect(
      (await app.request(`/api/projects/${project.id}/review-links`, { headers: { cookie: stranger } })).status,
    ).toBe(404);
  });
});

describe("revoking a review link", () => {
  it("keeps the link listed as revoked, once, and only on its own project", async () => {
    const { project, cookie } = await owner();
    const link = await made(project.id, cookie);
    const other = await owner();
    expect((await revoke(other.project.id, link.id, other.cookie)).status).toBe(404);

    const res = await revoke(project.id, link.id, cookie);
    expect(res.status).toBe(200);
    const first = (await res.json()) as ReviewLink;
    expect(first.revokedAt).toBeDefined();
    const again = (await (await revoke(project.id, link.id, cookie)).json()) as ReviewLink;
    expect(again.revokedAt).toBe(first.revokedAt);
  });

  it("goes with its project", async () => {
    const { project, cookie } = await owner();
    const link = await made(project.id, cookie);
    await app.request(`/api/projects/${project.id}`, { method: "DELETE", headers: { cookie } });
    expect(await links().find(await hashToken(link.token))).toBeNull();
  });
});

describe("the widget's access check", () => {
  it("shows the widget to everyone on a project that doesn't require a link", async () => {
    const { project } = await owner();
    const { res, body } = await access(project.key);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(body).toEqual({ show: true, review: "none" });
  });

  it("names the reviewer of a working link, and records that it was used", async () => {
    const { project, cookie } = await owner();
    const link = await made(project.id, cookie, { name: "Dana Client", email: "dana@client.test" });
    const { body } = await access(project.key, link.token);
    expect(body).toEqual({ show: true, review: "valid", reviewer: { name: "Dana Client", email: "dana@client.test" } });
    expect((await links().find(await hashToken(link.token)))?.lastUsedAt).toBeInstanceOf(Date);
  });

  it("records a use again only after a few minutes", async () => {
    const { project, cookie } = await owner();
    const link = await made(project.id, cookie);
    await access(project.key, link.token);
    const first = (await links().find(await hashToken(link.token)))?.lastUsedAt;
    await access(project.key, link.token);
    expect((await links().find(await hashToken(link.token)))?.lastUsedAt).toEqual(first);

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + REVIEW_TOUCH_INTERVAL_MS + 1000);
    await access(project.key, link.token);
    expect((await links().find(await hashToken(link.token)))?.lastUsedAt?.getTime()).toBeGreaterThan(
      first?.getTime() ?? 0,
    );
  });

  it("stops naming the reviewer the moment the link is revoked", async () => {
    const { project, cookie } = await owner();
    const link = await made(project.id, cookie);
    expect((await access(project.key, link.token)).body.review).toBe("valid");
    await revoke(project.id, link.id, cookie);
    expect((await access(project.key, link.token)).body).toEqual({ show: true, review: "invalid" });
  });

  it("treats an expired link, an unknown one and another project's as invalid", async () => {
    const { project, cookie } = await owner();
    const other = await owner();
    const theirs = await made(other.project.id, other.cookie);
    const soon = await made(project.id, cookie, { name: "Dana", expiresInDays: 1 });

    expect((await access(project.key, theirs.token)).body.review).toBe("invalid");
    expect((await access(project.key, "tfr_nothing")).body.review).toBe("invalid");

    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 2 * DAY);
    expect((await access(project.key, soon.token)).body.review).toBe("invalid");
  });

  it("shows a link-only project's widget only to visitors with a working link", async () => {
    const { project, cookie } = await owner();
    const link = await made(project.id, cookie);
    expect((await setRequired(project.id, true, cookie)).status).toBe(200);

    expect((await access(project.key)).body).toEqual({ show: false, review: "none" });
    expect((await access(project.key, link.token)).body.show).toBe(true);
    await revoke(project.id, link.id, cookie);
    expect((await access(project.key, link.token)).body).toEqual({ show: false, review: "invalid" });

    await setRequired(project.id, false, cookie);
    expect((await access(project.key)).body.show).toBe(true);
  });

  it("refuses an unknown project key, an origin the project doesn't allow, and a malformed or huge body", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id, ["https://app.client.test"]);
    expect((await access("pk_nope")).res.status).toBe(401);
    expect((await access(project.key, undefined, { origin: "https://evil.test" })).res.status).toBe(403);
    expect((await access(project.key, undefined, { origin: "https://app.client.test" })).res.status).toBe(200);
    const bad = await app.request("/ingest/access", { method: "POST", body: "not json" });
    expect(bad.status).toBe(400);
    const huge = await app.request("/ingest/access", {
      method: "POST",
      body: JSON.stringify({ projectKey: project.key, reviewToken: "x".repeat(10_000) }),
    });
    expect(huge.status).toBe(413);
  });
});

describe("reports sent through a review link", () => {
  it("say which link they came through, and name the reviewer the host app didn't", async () => {
    const { project, cookie } = await owner();
    const link = await made(project.id, cookie, { name: "Dana Client", email: "dana@client.test" });
    const { res, row } = await report(project.key, { reviewToken: link.token, metadata: ANONYMOUS });
    expect(res.status).toBe(201);
    expect(row?.metadata.reviewLink).toEqual({ id: link.id, name: "Dana Client" });
    expect(row?.metadata.identity).toEqual({ name: "Dana Client", email: "dana@client.test" });
  });

  it("keep the person the host app identified, beside the link", async () => {
    const { project, cookie } = await owner();
    const link = await made(project.id, cookie, { name: "Dana Client" });
    const { row } = await report(project.key, { reviewToken: link.token });
    expect(row?.metadata.identity).toEqual(REPORT_METADATA.identity);
    expect(row?.metadata.reviewLink?.name).toBe("Dana Client");
  });

  it("never keep a review link's token left in the page address", async () => {
    const { project, cookie } = await owner();
    const link = await made(project.id, cookie);
    const { res, row } = await report(project.key, {
      reviewToken: link.token,
      metadata: { ...ANONYMOUS, url: `https://staging.client.test/pricing?plan=pro&tellfix_review=${link.token}#faq` },
    });
    expect(res.status).toBe(201);
    expect(row?.metadata.url).toBe("https://staging.client.test/pricing?plan=pro#faq");
    // Hash routing puts it after the `#`, where the widget doesn't look.
    const hashed = await report(project.key, {
      metadata: { ...ANONYMOUS, url: `https://staging.client.test/#/settings?tellfix_review=${link.token}` },
    });
    expect(hashed.row?.metadata.url).toBe("https://staging.client.test/#/settings");
  });

  it("can't claim a link the widget made up", async () => {
    const { project } = await owner();
    const { row } = await report(project.key, {
      metadata: { ...ANONYMOUS, reviewLink: { id: "forged", name: "The CEO" } },
    });
    expect(row?.metadata.reviewLink).toBeUndefined();
    expect(row?.metadata.identity).toBeUndefined();
  });

  it("arrive without the reviewer once the link is revoked", async () => {
    const { project, cookie } = await owner();
    const link = await made(project.id, cookie);
    await revoke(project.id, link.id, cookie);
    const { res, row } = await report(project.key, { reviewToken: link.token, metadata: ANONYMOUS });
    expect(res.status).toBe(201);
    expect(row?.metadata.reviewLink).toBeUndefined();
    expect(row?.metadata.identity).toBeUndefined();
  });

  it("are the only reports a link-only project takes", async () => {
    const { project, cookie } = await owner();
    const link = await made(project.id, cookie);
    await setRequired(project.id, true, cookie);

    const without = await report(project.key);
    expect(without.res.status).toBe(403);
    expect(without.body.code).toBe("review_link_required");
    expect((await report(project.key, { reviewToken: "tfr_nothing" })).res.status).toBe(403);
    expect((await report(project.key, { reviewToken: link.token })).res.status).toBe(201);

    await revoke(project.id, link.id, cookie);
    expect((await report(project.key, { reviewToken: link.token })).res.status).toBe(403);
  });
});
