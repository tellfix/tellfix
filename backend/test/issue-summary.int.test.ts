import type { Issue, IssueSummary, SimilarIssue } from "@tellfix/shared";
import { describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { getStore } from "../src/store/index.ts";
import { testDeps } from "./harness.ts";
import { authCookie, makeIssue, makeProject, makeUser, REPORT_METADATA } from "./helpers.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("GET /api/projects/:id/issues?view=summary & parallel queries", () => {
  it("omits heavy blobs in view=summary while keeping default full Issue[] contract unchanged", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const cookie = await authCookie(me.id);

    const cropKey = `${project.id}/i1/crop.png`;
    const screenshotKey = `${project.id}/i1/screenshot.png`;
    const videoKey = `${project.id}/i2/recording.webm`;
    const audioKey = `${project.id}/i1/audio.webm`;
    const sessionKey = `${project.id}/i1/session.json.gz`;
    const crashKey = `${project.id}/i2/crash.json`;

    await Promise.all([
      testDeps.storage.put(cropKey, new Uint8Array([1, 2, 3]), "image/png"),
      testDeps.storage.put(screenshotKey, new Uint8Array([4, 5, 6]), "image/png"),
      testDeps.storage.put(videoKey, new Uint8Array([7, 8, 9]), "video/webm"),
      testDeps.storage.put(audioKey, new Uint8Array([10, 11]), "audio/webm"),
      testDeps.storage.put(sessionKey, new Uint8Array([12, 13]), "application/gzip"),
      testDeps.storage.put(crashKey, new Uint8Array([14, 15]), "application/json"),
    ]);

    const richMetadata = {
      ...REPORT_METADATA,
      url: "https://app.example.com/checkout",
      title: "Checkout - Acme",
      consoleErrors: [
        "TypeError: Cannot read properties of undefined (reading 'total')",
        "RangeError: Invalid array length",
      ],
      console: Array.from({ length: 20 }, (_, i) => ({
        at: 1_700_000_000_000 + i * 100,
        level: "log" as const,
        text: `Verbose console line ${i} ${"x".repeat(200)}`,
      })),
      requests: Array.from({ length: 15 }, (_, i) => ({
        at: 1_700_000_000_000 + i * 100,
        method: "POST",
        url: `https://api.example.com/v1/orders/${i}`,
        status: 500,
        responseBody: `{"error":"${"z".repeat(300)}"}`,
      })),
      identity: { name: "Ada Lovelace", email: "ada@example.com" },
      fields: [{ label: "Plan", value: "Enterprise" }],
      forAgent: true,
    };

    const first = await makeIssue(project.id, {
      text: "Checkout button throws error on submit",
      screenshotKey,
      cropKey,
      audioKey,
      audioMime: "audio/webm",
      sessionKey,
      region: { x: 10, y: 20, width: 100, height: 50, selector: "button.checkout" },
      metadata: richMetadata,
    });
    const second = await makeIssue(project.id, {
      text: "Checkout button throws error when submitting order",
      screenshotKey: null,
      cropKey: null,
      videoKey,
      videoMime: "video/webm",
      crashKey,
      crash: {
        kind: "crash",
        at: 1_700_000_000_000,
        exception: "NSInternalInconsistencyException",
        reason: "Invalid state",
        appVersion: "2.1.0",
        build: "42",
        stackHead: "0 App 0x001",
        stackLines: 12,
      },
      metadata: {
        ...richMetadata,
        platform: "ios",
        app: { id: "com.acme.app", name: "Acme", version: "2.1.0", build: "42" },
        device: { model: "iPhone16,2", osName: "iOS", osVersion: "18.0" },
      },
    });

    const store = getStore();
    await store.issues.setTranscript(first.id, "audio", { status: "done", text: "Audio transcript secret payload" });
    await store.issues.setTranscript(second.id, "video", { status: "done", text: "Video transcript secret payload" });
    await store.triage?.setEmbedding(
      first.id,
      Array.from({ length: 64 }, () => 0.1),
    );
    await store.triage?.setEmbedding(
      second.id,
      Array.from({ length: 64 }, () => 0.1),
    );

    const [summaryRes, fullRes] = await Promise.all([
      app.request(`/api/projects/${project.id}/issues?view=summary&limit=100`, { headers: { cookie } }),
      app.request(`/api/projects/${project.id}/issues?limit=100`, { headers: { cookie } }),
    ]);

    expect(summaryRes.status).toBe(200);
    expect(fullRes.status).toBe(200);
    expect(summaryRes.headers.get("x-total-count")).toBe("2");
    expect(fullRes.headers.get("x-total-count")).toBe("2");

    const summaryText = await summaryRes.text();
    const summaries = JSON.parse(summaryText) as IssueSummary[];
    const full = (await fullRes.json()) as Issue[];

    expect(summaries).toHaveLength(2);
    expect(full).toHaveLength(2);

    // Regression assertions: summary response must never leak full logs, transcripts, region, or embeddings.
    expect(summaryText).not.toContain("Audio transcript secret payload");
    expect(summaryText).not.toContain("Video transcript secret payload");
    expect(summaryText).not.toContain("Verbose console line");
    expect(summaryText).not.toContain("https://api.example.com/v1/orders/");
    expect(summaryText).not.toContain("Cannot read properties of undefined");

    const byIdSummary = new Map(summaries.map((s) => [s.id, s]));
    const byIdFull = new Map(full.map((i) => [i.id, i]));

    const s1 = byIdSummary.get(first.id);
    const s2 = byIdSummary.get(second.id);
    const f1 = byIdFull.get(first.id);
    const f2 = byIdFull.get(second.id);

    expect(s1).toBeDefined();
    expect(s2).toBeDefined();
    for (const s of summaries) {
      expect("embedding" in s).toBe(false);
      expect("region" in s).toBe(false);
      expect("console" in s.metadata).toBe(false);
      expect("requests" in s.metadata).toBe(false);
      expect("consoleErrors" in s.metadata).toBe(false);
    }

    // Summary fields match full issue data
    expect(s1?.consoleErrorCount).toBe(2);
    expect(s1?.crop?.url).toBeTruthy();
    expect(s1?.screenshot).toBeUndefined(); // crop takes precedence for thumbnail
    expect(s1?.session).toBe(true);
    expect(s1?.audio).toBe(true);
    expect(s1?.similarCount).toBe(f1?.similarCount);
    expect(s1?.similarCount).toBe(1);
    expect(s1?.metadata).toEqual({
      url: "https://app.example.com/checkout",
      title: "Checkout - Acme",
      identity: { name: "Ada Lovelace", email: "ada@example.com" },
      fields: [{ label: "Plan", value: "Enterprise" }],
      forAgent: true,
    });

    expect(s2?.video?.url).toBeTruthy();
    expect("transcript" in (s2?.video ?? {})).toBe(false);
    expect(s2?.crash?.exception).toBe("NSInternalInconsistencyException");
    expect(s2?.metadata.platform).toBe("ios");
    expect(s2?.metadata.app?.id).toBe("com.acme.app");
    expect(s2?.metadata.device?.model).toBe("iPhone16,2");
    expect(s2?.similarCount).toBe(f2?.similarCount);
    expect(s2?.similarCount).toBe(1);

    // Default full response retains full contract
    expect(f1?.audio?.transcript).toBe("Audio transcript secret payload");
    expect(f2?.video?.transcript).toBe("Video transcript secret payload");
    expect(f1?.region?.selector).toBe("button.checkout");
    expect(f1?.metadata.consoleErrors).toHaveLength(2);
    expect(f1?.metadata.console).toHaveLength(20);
    expect(f1?.metadata.requests).toHaveLength(15);

    // GET /api/issues/:id/similar uses listSimilarityCandidates and returns identical matches
    const simSpy = vi.spyOn(store.issues, "listSimilarityCandidates");
    try {
      const simRes = await app.request(`/api/issues/${first.id}/similar`, { headers: { cookie } });
      expect(simRes.status).toBe(200);
      const similar = (await simRes.json()) as SimilarIssue[];
      expect(simSpy).toHaveBeenCalledOnce();
      expect(similar.map((s) => s.issue.id)).toEqual([second.id]);
    } finally {
      simSpy.mockRestore();
    }
  });

  it("skips similarity candidates when listing reports merged into another report", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const cookie = await authCookie(me.id);
    const parent = await makeIssue(project.id);
    const child = await makeIssue(project.id);
    const store = getStore();
    await store.triage?.apply([child.id], { duplicateOf: parent.id }, null);
    const candidates = vi.spyOn(store.issues, "listSimilarityCandidates");
    try {
      for (const view of ["full", "summary"]) {
        const res = await app.request(`/api/projects/${project.id}/issues?duplicateOf=${parent.id}&view=${view}`, {
          headers: { cookie },
        });
        expect(res.status).toBe(200);
        expect(await res.json()).toMatchObject([{ id: child.id, duplicateOf: parent.id }]);
      }
      expect(candidates).not.toHaveBeenCalled();
    } finally {
      candidates.mockRestore();
    }
  });

  it("runs page, count, and similarity candidate queries concurrently", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    await makeIssue(project.id, { text: "First" });
    await makeIssue(project.id, { text: "Second" });
    const cookie = await authCookie(me.id);

    const store = getStore();
    const origSummary = store.issues.listSummariesForProject.bind(store.issues);
    const origCount = store.issues.countForProject.bind(store.issues);
    const origCandidates = store.issues.listSimilarityCandidates.bind(store.issues);

    const gate = deferred<void>();
    const allStarted = deferred<void>();
    const started: string[] = [];
    const recordStart = (name: string) => {
      started.push(name);
      if (started.length === 3) allStarted.resolve();
    };

    const sSpy = vi.spyOn(store.issues, "listSummariesForProject").mockImplementation(async (...args) => {
      recordStart("summary");
      await gate.promise;
      return origSummary(...args);
    });
    const cSpy = vi.spyOn(store.issues, "countForProject").mockImplementation(async (...args) => {
      recordStart("count");
      await gate.promise;
      return origCount(...args);
    });
    const kSpy = vi.spyOn(store.issues, "listSimilarityCandidates").mockImplementation(async (...args) => {
      recordStart("candidates");
      await gate.promise;
      return origCandidates(...args);
    });

    try {
      const req = app.request(`/api/projects/${project.id}/issues?view=summary&limit=1`, { headers: { cookie } });
      // Wait for all three queries to start while the gate is still closed.
      await Promise.race([
        allStarted.promise,
        new Promise<never>((_, reject) =>
          setTimeout(
            () => reject(new Error(`Timed out waiting for concurrent queries; started: ${started.join(", ")}`)),
            2000,
          ),
        ),
      ]);
      expect(started.sort()).toEqual(["candidates", "count", "summary"]);
      gate.resolve();
      const res = await req;
      expect(res.status).toBe(200);
      expect(res.headers.get("x-total-count")).toBe("2");
      expect(res.headers.get("x-next-cursor")).toBeTruthy();
    } finally {
      gate.resolve();
      sSpy.mockRestore();
      cSpy.mockRestore();
      kSpy.mockRestore();
    }
  });

  it("benchmark: cuts payload bytes and query latency on 100 heavy issues", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const cookie = await authCookie(me.id);
    const store = getStore();

    const embedding = Array.from({ length: 1536 }, (_, i) => Math.sin(i) * 0.5);
    const transcript = "This is a detailed user recording transcript describing the checkout issue. ".repeat(40);
    const consoleEntries = Array.from({ length: 25 }, (_, i) => ({
      at: 1_700_000_000_000 + i * 50,
      level: "log" as const,
      text: `console entry ${i} ${"payload".repeat(30)}`,
    }));
    const requestEntries = Array.from({ length: 15 }, (_, i) => ({
      at: 1_700_000_000_000 + i * 50,
      method: "GET",
      url: `https://api.example.com/resource/${i}`,
      status: 200,
      responseBody: `{"items":"${"data".repeat(60)}"}`,
    }));
    const consoleErrors = Array.from({ length: 5 }, (_, i) => `Error ${i}: ${"stackframe ".repeat(25)}`);

    const ids: string[] = [];
    for (let i = 0; i < 100; i++) {
      const issue = await makeIssue(project.id, {
        text: `Report ${i}: checkout fails`,
        audioKey: `${project.id}/i${i}/audio.webm`,
        audioMime: "audio/webm",
        region: { x: 1, y: 2, width: 100, height: 100, selector: `#btn-${i}` },
        metadata: {
          ...REPORT_METADATA,
          url: `https://app.example.com/orders/${i}`,
          title: `Order ${i}`,
          consoleErrors,
          console: consoleEntries,
          requests: requestEntries,
          identity: { name: `User ${i}`, email: `user${i}@example.com` },
        },
      });
      ids.push(issue.id);
    }
    await Promise.all(
      ids.map(async (id) => {
        await store.issues.setTranscript(id, "audio", { status: "done", text: transcript });
        await store.triage?.setEmbedding(id, embedding);
      }),
    );

    const t0Full = performance.now();
    const fullRes = await app.request(`/api/projects/${project.id}/issues?limit=100`, { headers: { cookie } });
    const fullText = await fullRes.text();
    const fullMs = performance.now() - t0Full;

    const t0Summary = performance.now();
    const summaryRes = await app.request(`/api/projects/${project.id}/issues?view=summary&limit=100`, {
      headers: { cookie },
    });
    const summaryText = await summaryRes.text();
    const summaryMs = performance.now() - t0Summary;

    const fullBytes = Buffer.byteLength(fullText, "utf8");
    const summaryBytes = Buffer.byteLength(summaryText, "utf8");

    expect(fullRes.status).toBe(200);
    expect(summaryRes.status).toBe(200);
    expect(JSON.parse(summaryText)).toHaveLength(100);
    // Lean summary payload should be dramatically smaller (>90% reduction on heavy reports)
    expect(summaryBytes).toBeLessThan(fullBytes * 0.1);
    console.info(
      `[benchmark 100 heavy issues] full=${fullBytes}B (${fullMs.toFixed(1)}ms) summary=${summaryBytes}B (${summaryMs.toFixed(1)}ms) reduction=${(((fullBytes - summaryBytes) / fullBytes) * 100).toFixed(1)}%`,
    );
  });

  it("filters unattached feature requests server-side with view=summary and preserves voice/video transcriptTitle", async () => {
    const me = await makeUser();
    const project = await makeProject(me.id);
    const cookie = await authCookie(me.id);
    const store = getStore();

    const feature = await store.features.create({
      projectId: project.id,
      title: "Dark mode",
      description: null,
    });
    const attached = await makeIssue(project.id, { kind: "feature", text: "Already attached", screenshotKey: null });
    await store.features.attach(attached.id, feature.id);

    const typedWaiting = await makeIssue(project.id, { kind: "feature", text: "Typed waiting", screenshotKey: null });
    const voiceWaiting = await makeIssue(project.id, {
      kind: "feature",
      text: null,
      screenshotKey: null,
      audioKey: `${project.id}/voice/audio.webm`,
      audioMime: "audio/webm",
    });
    await store.issues.setTranscript(voiceWaiting.id, "audio", {
      status: "done",
      text: "  Spoken waiting title\nSecond paragraph must not be sent",
    });
    const videoWaiting = await makeIssue(project.id, {
      kind: "feature",
      text: null,
      screenshotKey: null,
      videoKey: `${project.id}/video/rec.webm`,
      videoMime: "video/webm",
    });
    await store.issues.setTranscript(videoWaiting.id, "video", {
      status: "done",
      text: "v".repeat(120),
    });

    const [listRes, countsRes] = await Promise.all([
      app.request(`/api/projects/${project.id}/issues?kind=feature&unattached=true&view=summary&limit=100`, {
        headers: { cookie },
      }),
      app.request(`/api/projects/${project.id}/issues/counts?kind=feature&unattached=true`, {
        headers: { cookie },
      }),
    ]);

    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("x-total-count")).toBe("3");
    expect(listRes.headers.get("x-next-cursor")).toBeNull();
    const bodyText = await listRes.text();
    expect(bodyText).not.toContain("Second paragraph must not be sent");
    const items = JSON.parse(bodyText) as IssueSummary[];
    expect(items.map((i) => i.id).sort()).toEqual([typedWaiting.id, voiceWaiting.id, videoWaiting.id].sort());

    const byId = new Map(items.map((i) => [i.id, i]));
    expect(byId.get(typedWaiting.id)?.text).toBe("Typed waiting");
    expect(byId.get(typedWaiting.id)?.transcriptTitle).toBeUndefined();
    expect(byId.get(voiceWaiting.id)?.transcriptTitle).toBe("Spoken waiting title");
    expect(byId.get(videoWaiting.id)?.transcriptTitle).toBe(`${"v".repeat(79)}…`);

    expect(countsRes.status).toBe(200);
    expect(await countsRes.json()).toMatchObject({ total: 3, byStatus: { new: 3 } });
  });
});
