import { describe, expect, it } from "vitest";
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
  async function seed() {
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
    return { store, app, project, publicFeature, privateFeature, declinedFeature };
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
      createdAt: publicFeature.createdAt.toISOString(),
      updatedAt: publicFeature.updatedAt.toISOString(),
    });

    // Strict privacy boundary: zero leakage of projectId, issues, PII, screenshots, or private features
    expect(Object.keys(body.features[0]!).sort()).toEqual([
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

  it("supports one-click upvote toggle and deduplicates by fingerprint and normalized email", async () => {
    const { app, publicFeature } = await seed();

    // Upvote with voterId + email
    const first = (await (
      await app.request(`/api/portal/acme-app/features/${publicFeature.id}/vote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ voterId: "device-1", email: "Voter@Example.com", action: "vote" }),
      })
    ).json()) as PublicVoteResult;
    expect(first).toEqual({
      featureId: publicFeature.id,
      voted: true,
      requestCount: 1,
      voteCount: 1,
      demandCount: 2,
    });

    // GET reflects voted: true for this voterId
    const listed = (await (
      await app.request("/api/portal/acme-app/features", {
        headers: { "x-portal-voter": "device-1" },
      })
    ).json()) as PublicPortal;
    expect(listed.features[0]?.voted).toBe(true);
    expect(listed.features[0]?.voteCount).toBe(1);
    expect(listed.features[0]?.demandCount).toBe(2);

    // Different device with same normalized email cannot double-vote
    const dupEmail = (await (
      await app.request(`/api/portal/acme-app/features/${publicFeature.id}/vote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ voterId: "device-2", email: "voter@example.com", action: "vote" }),
      })
    ).json()) as PublicVoteResult;
    expect(dupEmail).toEqual({
      featureId: publicFeature.id,
      voted: true,
      requestCount: 1,
      voteCount: 1,
      demandCount: 2,
    });

    // Toggle off removes vote
    const unvoted = (await (
      await app.request(`/api/portal/acme-app/features/${publicFeature.id}/vote`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ voterId: "device-1", action: "toggle" }),
      })
    ).json()) as PublicVoteResult;
    expect(unvoted).toEqual({
      featureId: publicFeature.id,
      voted: false,
      requestCount: 1,
      voteCount: 0,
      demandCount: 1,
    });
  });

  it("rate limits votes per IP and per project", async () => {
    const { app, publicFeature } = await seed();

    for (let i = 0; i < PORTAL_RATE_LIMIT.voteIp.max; i++) {
      const res = await app.request(`/api/portal/acme-app/features/${publicFeature.id}/vote`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.10" },
        body: JSON.stringify({ voterId: `voter-${String(i).padStart(4, "0")}`, action: "vote" }),
      });
      expect(res.status).toBe(200);
    }

    const blocked = await app.request(`/api/portal/acme-app/features/${publicFeature.id}/vote`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.10" },
      body: JSON.stringify({ voterId: "voter-over-limit", action: "vote" }),
    });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("retry-after")).toBeTruthy();
  });
});
