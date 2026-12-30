import { describe, expect, it, vi } from "vitest";
import type { PublicPortal, PublicVoteResult } from "@tellfix/shared";

import { createApp } from "../create-app.ts";
import type { Storage } from "../storage/types.ts";
import { createMemoryStore } from "../store/memory.ts";
import type { AuthStore, Store } from "../store/types.ts";
import { PORTAL_RATE_LIMIT } from "./portal.ts";

const storage: Storage = {
  put: async () => {},
  presignGet: async (key) => `https://files.test/${key}`,
};

const stubAuth: AuthStore = {
  adapter: () => ({}),
  replaceCode: async () => {},
  revokeCodes: async () => {},
  recordAttempt: async () => 0,
  forgetAttempts: async () => {},
};

const baseOptions = {
  publicUrl: "http://localhost:8787",
  dashboardOrigin: "http://localhost:3000",
  secret: "test-secret-key-for-portal-tests",
  proxyTrust: { mode: "forwarded" as const, hops: 1 },
};

const authOptions = {
  google: { clientId: "test-client", clientSecret: "test-secret" },
  emailMode: "off" as const,
  allowedEmailDomains: ["example.com"],
};

describe("public voting portal routes", () => {
  async function seed(over: Partial<Parameters<Store["projects"]["create"]>[0]> = {}) {
    const base = createMemoryStore();
    if (!base.features) throw new Error("Expected memory store to include features");
    const store: Store & { features: NonNullable<Store["features"]> } = {
      ...base,
      features: base.features,
      auth: stubAuth,
    };
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme App",
      key: "pk_acme",
      allowedOrigins: [],
      portalEnabled: true,
      portalSlug: "acme-app",
      portalShowDeclined: false,
      portalAllowSubmissions: false,
      portalAllowComments: false,
      sendResolutionEmail: true,
      ...over,
    });
    const publicFeature = await store.features.create({
      projectId: project.id,
      title: "Dark mode",
      description: "System-aware dark theme",
      status: "planned",
      isPublic: true,
    });
    const privateFeature = await store.features.create({
      projectId: project.id,
      title: "Secret internal billing rewrite",
      description: "Never show publicly",
      status: "in_progress",
      isPublic: false,
    });
    const declinedFeature = await store.features.create({
      projectId: project.id,
      title: "IE11 support",
      description: "Not planned",
      status: "declined",
      isPublic: true,
    });

    // Attach a private customer report with sensitive PII & screenshot to publicFeature
    const issueId = await store.issues.create({
      id: "iss_private_1",
      projectId: project.id,
      kind: "feature",
      importance: "important",
      text: "Please add dark mode, my SSN is 123-45-6789",
      screenshotKey: "secret-screenshot.png",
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
        url: "https://internal.acme.com/secret",
        title: "Secret Admin",
        viewport: { width: 1280, height: 720 },
        devicePixelRatio: 2,
        userAgent: "SecretUA",
        language: "en",
        timezone: "UTC",
        consoleErrors: ["secret console error"],
        identity: { name: "Jane Confidential", email: "jane.secret@acme.com", phone: "+15551234" },
      },
    });
    await store.features.attach(issueId, publicFeature.id);

    const app = createApp({ store, storage, auth: authOptions, options: baseOptions });
    /** A vote on the public feature, from `ip`. */
    const vote = (body: Record<string, unknown> | string, ip = "203.0.113.10") =>
      app.request(`/api/portal/acme-app/features/${publicFeature.id}/vote`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
    const read = (ip = "203.0.113.10", voterId?: string) =>
      app.request("/api/portal/acme-app/features", {
        headers: { "x-forwarded-for": ip, ...(voterId && { "x-portal-voter": voterId }) },
      });
    return { store, app, project, publicFeature, privateFeature, declinedFeature, vote, read };
  }

  it("returns 404 when slug is unknown or portalEnabled is false", async () => {
    const { store, app, project } = await seed();
    expect((await app.request("/api/portal/no-such-slug/features")).status).toBe(404);

    await store.projects.update(project.id, { portalEnabled: false });
    expect((await app.request("/api/portal/acme-app/features")).status).toBe(404);
  });

  it("returns only public features with strict privacy boundary and hides declined unless enabled", async () => {
    const { store, app, project, publicFeature, declinedFeature } = await seed();

    const res = await app.request("/api/portal/acme-app/features");
    expect(res.status).toBe(200);
    const raw = await res.text();
    const body = JSON.parse(raw) as PublicPortal;

    expect(body.projectName).toBe("Acme App");
    expect(body.slug).toBe("acme-app");
    expect(body.showDeclined).toBe(false);
    expect(body.features).toHaveLength(1);
    expect(body.features[0]).toEqual({
      id: publicFeature.id,
      title: "Dark mode",
      description: "System-aware dark theme",
      status: "planned",
      requestCount: 1,
      voteCount: 0,
      demandCount: 1,
      voted: false,
      commentCount: 0,
      createdAt: publicFeature.createdAt.toISOString(),
      updatedAt: publicFeature.updatedAt.toISOString(),
    });

    // Strict privacy boundary: zero leakage of projectId, issues, PII, screenshots, or private features
    expect(Object.keys(body.features[0]!).sort()).toEqual([
      "commentCount",
      "createdAt",
      "demandCount",
      "description",
      "id",
      "requestCount",
      "status",
      "title",
      "updatedAt",
      "voteCount",
      "voted",
    ]);
    expect(raw).not.toContain(project.id);
    expect(raw).not.toContain("Secret internal billing rewrite");
    expect(raw).not.toContain("IE11 support");
    expect(raw).not.toContain("jane.secret@acme.com");
    expect(raw).not.toContain("Jane Confidential");
    expect(raw).not.toContain("secret-screenshot.png");
    expect(raw).not.toContain("123-45-6789");
    expect(raw).not.toContain("iss_private_1");

    // Enabling portalShowDeclined exposes declined public features
    await store.projects.update(project.id, { portalShowDeclined: true });
    const withDeclined = (await (await app.request("/api/portal/acme-app/features")).json()) as PublicPortal;
    expect(withDeclined.showDeclined).toBe(true);
    expect(withDeclined.features.map((f) => f.id).sort()).toEqual([declinedFeature.id, publicFeature.id].sort());
  });

  it("returns 404 when voting on disabled portal, unpublished feature, or hidden declined feature", async () => {
    const { store, app, project, publicFeature, privateFeature, declinedFeature } = await seed();

    const privRes = await app.request(`/api/portal/acme-app/features/${privateFeature.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ voterId: "voter-0001" }),
    });
    expect(privRes.status).toBe(404);

    const decRes = await app.request(`/api/portal/acme-app/features/${declinedFeature.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ voterId: "voter-0001" }),
    });
    expect(decRes.status).toBe(404);

    await store.projects.update(project.id, { portalEnabled: false });
    const offRes = await app.request(`/api/portal/acme-app/features/${publicFeature.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ voterId: "voter-0001" }),
    });
    expect(offRes.status).toBe(404);
  });

  it("toggles one vote per voter", async () => {
    const { publicFeature, vote, read } = await seed();
    const answer = async (res: Response | Promise<Response>) => (await (await res).json()) as PublicVoteResult;

    expect(await answer(vote({ voterId: "device-1" }))).toEqual({
      featureId: publicFeature.id,
      voted: true,
      requestCount: 1,
      voteCount: 1,
      demandCount: 2,
    });
    const listed = async (voterId: string) =>
      ((await (await read(undefined, voterId)).json()) as PublicPortal).features[0];
    expect(await listed("device-1")).toMatchObject({ voted: true, voteCount: 1, demandCount: 2 });
    expect(await listed("device-2")).toMatchObject({ voted: false, voteCount: 1 });
    expect(await answer(vote({ voterId: "device-1" }))).toMatchObject({ voted: false, voteCount: 0, demandCount: 1 });
  });

  it("answers the same whether or not an email is already on a vote", async () => {
    const { store, publicFeature, vote } = await seed();
    await vote({ voterId: "device-1", email: "boss@example.com", action: "vote" });
    const known = (await (await vote({ voterId: "device-2", email: "Boss@Example.com" })).json()) as PublicVoteResult;
    await vote({ voterId: "device-2", action: "unvote" });
    const fresh = (await (await vote({ voterId: "device-3", email: "new@example.com" })).json()) as PublicVoteResult;
    expect(known).toEqual(fresh);
    expect(known).toMatchObject({ voted: true, voteCount: 2 });
    expect((await store.features.listEmailVotes(publicFeature.id)).map((v) => v.voterEmail)).toEqual([
      "boss@example.com",
      "new@example.com",
    ]);
  });

  it("needs a voter id, and a small body", async () => {
    const { vote } = await seed();
    expect((await vote({ email: "a@example.com" })).status).toBe(400);
    expect((await vote({ voterId: "short" })).status).toBe(400);
    expect((await vote({ voterId: "device-1", email: "not an email" })).status).toBe(400);
    expect((await vote({ voterId: "device-1", junk: "x".repeat(4096) })).status).toBe(413);
  });

  it("says whether voters are emailed, and keeps no address when they aren't", async () => {
    const on = await seed();
    expect(((await (await on.read()).json()) as PublicPortal).notifies).toBe(true);

    const off = await seed({ sendResolutionEmail: false });
    expect(((await (await off.read()).json()) as PublicPortal).notifies).toBe(false);
    expect((await off.vote({ voterId: "device-1", email: "a@example.com" })).status).toBe(200);
    expect(await off.store.features.countVotes(off.publicFeature.id)).toBe(1);
    expect(await off.store.features.listEmailVotes(off.publicFeature.id)).toEqual([]);
  });

  it("is never cached or indexed, whatever it answers", async () => {
    const { app, vote, read } = await seed();
    const answers = [
      await read(),
      await vote({ voterId: "device-1" }),
      await vote({}),
      await vote("x".repeat(5000)),
      await app.request("/api/portal/no-such-slug/features"),
    ];
    expect(answers.map((r) => r.status)).toEqual([200, 200, 400, 413, 404]);
    for (const res of answers) {
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
  });

  it("limits votes per network a minute, an IPv6 one by its /64", async () => {
    const { vote } = await seed();
    // voting and taking it back: one new vote each time, or the day's cap answers first
    const send = (i: number) =>
      vote({ voterId: "device-1", action: i === 0 ? "vote" : "unvote" }, `2001:db8:0:1::${i.toString(16)}`);
    for (let i = 0; i < PORTAL_RATE_LIMIT.voteIp.max; i++) expect((await send(i)).status).toBe(200);
    const blocked = await send(999);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await vote({ voterId: "device-2" }, "2001:db8:0:2::1")).status).toBe(200);
  });

  it("caps a network's new votes on one feature a day, and nobody else's", async () => {
    const { store, project, app, publicFeature, vote } = await seed();
    const ip = "2001:db8:0:1::";
    for (let i = 0; i < PORTAL_RATE_LIMIT.newVotes.max; i++) {
      expect((await vote({ voterId: `voter-${i}000`, action: "vote" }, ip + i)).status).toBe(200);
    }
    const capped = await vote({ voterId: "voter-over", action: "vote" }, `${ip}ffff`);
    expect(capped.status).toBe(429);
    expect(await capped.json()).toMatchObject({ code: "vote_cap" });
    expect(Number(capped.headers.get("retry-after"))).toBeGreaterThan(60 * 60);
    expect(await store.features.countVotes(publicFeature.id)).toBe(PORTAL_RATE_LIMIT.newVotes.max);

    // a vote already cast can still be sent again or taken back
    expect((await vote({ voterId: "voter-0000", action: "vote" }, ip)).status).toBe(200);
    expect((await vote({ voterId: "voter-0000", action: "unvote" }, ip)).status).toBe(200);
    // another feature, and another network
    const other = await store.features.create({
      projectId: project.id,
      title: "CSV export",
      description: null,
      isPublic: true,
    });
    const elsewhere = await app.request(`/api/portal/acme-app/features/${other.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": ip },
      body: JSON.stringify({ voterId: "voter-over" }),
    });
    expect(elsewhere.status).toBe(200);
    expect((await vote({ voterId: "voter-over" }, "198.51.100.7")).status).toBe(200);
  });

  it("limits each project across networks, which no one network can use up", async () => {
    const { vote, read } = await seed();
    const at = (i: number) => `10.0.${Math.floor(i / 250)}.${(i % 250) + 1}`;
    // one network sends far more than the whole project's budget, and is let through for a tenth of it
    let passed = 0;
    for (let i = 0; i < PORTAL_RATE_LIMIT.voteProject.max + 50; i++) {
      if ((await vote({ voterId: `flood-${i}000`, action: "vote" }, "192.0.2.1")).status === 200) passed++;
    }
    expect(passed).toBe(PORTAL_RATE_LIMIT.newVotes.max);
    for (let i = passed; i < PORTAL_RATE_LIMIT.voteProject.max; i++) {
      expect((await vote({ voterId: `voter-${i}000`, action: "vote" }, at(i))).status).toBe(200);
    }
    expect((await vote({ voterId: "voter-last", action: "vote" }, "198.51.100.7")).status).toBe(429);

    for (let i = 0; i < PORTAL_RATE_LIMIT.readIp.max; i++) expect((await read("192.0.2.1")).status).toBe(200);
    for (let i = 0; i < PORTAL_RATE_LIMIT.readProject.max; i++) expect((await read("192.0.2.1")).status).toBe(429);
    for (let i = PORTAL_RATE_LIMIT.readIp.max; i < PORTAL_RATE_LIMIT.readProject.max; i++) {
      expect((await read(at(i))).status).toBe(200);
    }
    expect((await read("198.51.100.7")).status).toBe(429);
  });

  it("gates guest idea submissions behind portalAllowSubmissions and stores them privately", async () => {
    const { app, store, project, read } = await seed();

    // Disabled by default
    const initialPortal = (await (await read()).json()) as PublicPortal;
    expect(initialPortal.allowSubmissions).toBe(false);
    expect(initialPortal.allowComments).toBe(false);

    const blocked = await app.request("/api/portal/acme-app/submissions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Offline mode" }),
    });
    expect(blocked.status).toBe(403);
    expect(blocked.headers.get("cache-control")).toBe("no-store");
    expect(blocked.headers.get("x-robots-tag")).toBe("noindex, nofollow");

    // Opt in
    await store.projects.update(project.id, { portalAllowSubmissions: true });
    const openPortal = (await (await read()).json()) as PublicPortal;
    expect(openPortal.allowSubmissions).toBe(true);

    const created = await app.request("/api/portal/acme-app/submissions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Offline mode",
        description: "Cache recent reports for flights.",
        guestName: "Maya",
        guestEmail: "Maya@Example.com",
      }),
    });
    expect(created.status).toBe(201);
    expect(created.headers.get("cache-control")).toBe("no-store");
    expect(created.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const payload = (await created.json()) as Record<string, unknown>;
    expect(payload).toEqual({ submitted: true });
    expect(JSON.stringify(payload)).not.toContain("maya@example.com");

    // Stored privately as an unattached feature request, never shown on the public portal
    const afterPortal = (await (await read()).json()) as PublicPortal;
    expect(afterPortal.features.map((f) => f.title)).toEqual(["Dark mode"]);
    const unattached = await store.issues.listForProject(project.id, { kind: "feature", featureId: null });
    const submittedIssue = unattached.find((i) => i.text === "Offline mode\n\nCache recent reports for flights.");
    expect(submittedIssue).toBeDefined();
    expect(submittedIssue?.featureId).toBeNull();
    expect(submittedIssue?.metadata.identity).toEqual({ name: "Maya", email: "maya@example.com" });

    // Rejects invalid payloads
    const badEmail = await app.request("/api/portal/acme-app/submissions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Valid title", guestEmail: "not-an-email" }),
    });
    expect(badEmail.status).toBe(400);

    // Rate-limits per network
    for (let i = 0; i < PORTAL_RATE_LIMIT.submitIp.max; i++) {
      const r = await app.request("/api/portal/acme-app/submissions", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.10" },
        body: JSON.stringify({ title: `Idea ${i}` }),
      });
      expect(r.status).toBe(201);
    }
    const limited = await app.request("/api/portal/acme-app/submissions", {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.10" },
      body: JSON.stringify({ title: "One too many" }),
    });
    expect(limited.status).toBe(429);
  });

  it("gates public feature comments, enforces 1-level replies, hides guest emails, and counts comments", async () => {
    const { app, store, project, publicFeature, privateFeature, read } = await seed();

    // Disabled by default
    expect((await app.request(`/api/portal/acme-app/features/${publicFeature.id}/comments`)).status).toBe(403);
    expect(
      (
        await app.request(`/api/portal/acme-app/features/${publicFeature.id}/comments`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ guestName: "Maya", body: "Hello" }),
        })
      ).status,
    ).toBe(403);

    await store.projects.update(project.id, { portalAllowComments: true });

    // Private feature returns 404
    expect((await app.request(`/api/portal/acme-app/features/${privateFeature.id}/comments`)).status).toBe(404);

    // Guest creates top-level comment
    const firstRes = await app.request(`/api/portal/acme-app/features/${publicFeature.id}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        guestName: "Maya K.",
        guestEmail: "maya@secret.example",
        body: "Would save us two hours every Friday.",
      }),
    });
    expect(firstRes.status).toBe(201);
    expect(firstRes.headers.get("cache-control")).toBe("no-store");
    expect(firstRes.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    const first = (await firstRes.json()) as Record<string, unknown>;
    expect(first).toMatchObject({
      authorName: "Maya K.",
      authorKind: "guest",
      body: "Would save us two hours every Friday.",
    });
    expect(first).not.toHaveProperty("guestEmail");
    expect(JSON.stringify(first)).not.toContain("maya@secret.example");

    // A later millisecond than the comment: ones made in the same are listed by id, which is random.
    const commented = Date.now();
    while (Date.now() === commented) await new Promise((r) => setTimeout(r, 1));

    // 1-level reply succeeds
    const replyRes = await app.request(`/api/portal/acme-app/features/${publicFeature.id}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        guestName: "Sam R.",
        body: "Seconding this!",
        parentCommentId: first.id,
      }),
    });
    expect(replyRes.status).toBe(201);
    const reply = (await replyRes.json()) as { id: string; parentCommentId?: string };
    expect(reply.parentCommentId).toBe(first.id);

    // 2-level reply is rejected
    const nestedRes = await app.request(`/api/portal/acme-app/features/${publicFeature.id}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        guestName: "Too Deep",
        body: "Nested reply",
        parentCommentId: reply.id,
      }),
    });
    expect(nestedRes.status).toBe(400);

    // Portal feature list exposes accurate commentCount
    const portalData = (await (await read()).json()) as PublicPortal;
    expect(portalData.allowComments).toBe(true);
    expect(portalData.features[0]?.commentCount).toBe(2);

    // GET comments lists both without leaking emails
    const listRes = await app.request(`/api/portal/acme-app/features/${publicFeature.id}/comments`);
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as Array<{ id: string }>;
    expect(listed.map((c) => c.id)).toEqual([first.id, reply.id]);
    expect(JSON.stringify(listed)).not.toContain("maya@secret.example");
  });

  it("keeps an idea as any report is kept: the team's alert goes out, from the portal", async () => {
    const sent: { to: string; subject: string; text: string }[] = [];
    const { store } = await seed({ portalAllowSubmissions: true, teamAlertEmails: ["team@acme.test"] });
    const app = createApp({
      store,
      storage,
      emailer: {
        send: async (email) => {
          sent.push(email);
          return { id: "msg_1" };
        },
      },
      options: baseOptions,
      auth: authOptions,
    });
    const res = await app.request("/api/portal/acme-app/submissions", {
      method: "POST",
      headers: { "content-type": "application/json", "user-agent": "x".repeat(5000) },
      body: JSON.stringify({ title: "Offline mode", guestName: "Maya" }),
    });
    expect(res.status).toBe(201);
    await vi.waitFor(() => expect(sent.map((email) => email.to)).toEqual(["team@acme.test"]));
    expect(sent[0]!.text).toContain("Offline mode");
    expect(sent[0]!.text).toContain("Maya");
    const project = await store.projects.getByPortalSlug("acme-app");
    const [idea] = await store.issues.listForProject(project!.id, { kind: "feature", featureId: null });
    expect(idea!.metadata.userAgent).toHaveLength(1000);
  });

  it("lets no one network, and no refused request, use up a project's ideas or comments for the day", async () => {
    const { app, publicFeature } = await seed({ portalAllowSubmissions: true, portalAllowComments: true });
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      for (const [path, body, day] of [
        ["submissions", { title: "Idea" }, "submitIpDay"],
        [`features/${publicFeature.id}/comments`, { guestName: "Maya", body: "Hello" }, "commentIpDay"],
      ] as const) {
        const post = (ip: string, sent: unknown) =>
          app.request(`/api/portal/acme-app/${path}`, {
            method: "POST",
            headers: { "content-type": "application/json", "x-forwarded-for": ip },
            body: JSON.stringify(sent),
          });
        // Refused bodies, from enough networks to spend the whole project's day
        for (let i = 0; i < 101; i++) expect((await post(`10.1.0.${i + 1}`, {})).status).toBe(400);
        // One network, a minute apart each time so only the day's rule can stop it
        for (let i = 0; i < PORTAL_RATE_LIMIT[day].max; i++) {
          vi.setSystemTime(new Date(Date.now() + 61_000));
          expect((await post("192.0.2.1", body)).status).toBe(201);
        }
        vi.setSystemTime(new Date(Date.now() + 61_000));
        const over = await post("192.0.2.1", body);
        expect(over.status).toBe(429);
        expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(60 * 60);
        expect((await post("198.51.100.7", body)).status).toBe(201);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("says nothing of earlier comments once they are off, and keeps no commenter's email", async () => {
    const { app, store, project, publicFeature, read } = await seed({ portalAllowComments: true });
    const posted = await app.request(`/api/portal/acme-app/features/${publicFeature.id}/comments`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ guestName: "Maya", guestEmail: "maya@example.com", body: "Hello" }),
    });
    expect(posted.status).toBe(201);
    expect((await store.features.listComments(publicFeature.id)).map((row) => row.guestEmail)).toEqual([null]);
    expect(((await (await read()).json()) as PublicPortal).features[0]!.commentCount).toBe(1);

    await store.projects.update(project.id, { portalAllowComments: false });
    expect(((await (await read()).json()) as PublicPortal).features[0]!.commentCount).toBe(0);
  });
});
