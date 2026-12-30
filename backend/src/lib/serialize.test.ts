import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, vi } from "vitest";
import type { CapturedMetadata, Region } from "@tellfix/shared";

import type { ConnectionRecord, IssueRecord, ProjectRecord } from "../store/types.ts";
import { LocalStorage } from "../storage/local.ts";
import { R2BucketStorage, type R2BucketLike } from "../storage/r2-bucket.ts";
import { S3Storage } from "../storage/s3.ts";
import { PRESIGN_CONCURRENCY, type Storage } from "../storage/types.ts";
import {
  issueTitle,
  toConnection,
  toDuplicateTarget,
  toIssue,
  toIssueEvent,
  toIssues,
  toIssueSummaries,
  toProject,
  toSharedIssue,
  toTicket,
  transcriptTitleFrom,
} from "./serialize.ts";

const region: Region = { x: 0, y: 0, width: 10, height: 10 };
const metadata: CapturedMetadata = {
  url: "http://host/app",
  title: "App",
  viewport: { width: 1, height: 1 },
  devicePixelRatio: 1,
  userAgent: "x",
  language: "en",
  timezone: "UTC",
  consoleErrors: [],
};

// Storage stub - toIssue should only call presignGet.
const storage: Storage = {
  put: async () => {},
  presignGet: async (key) => `https://signed/${key}`,
};

describe("toProject", () => {
  it("maps a row 1:1 with an ISO createdAt and the caller's view of its team", () => {
    const row: ProjectRecord = {
      id: "p1",
      teamId: "t1",
      name: "N",
      key: "pk_x",
      allowedOrigins: ["a.com"],
      allowedApps: ["com.acme.app"],
      sentryOrg: null,
      aiKey: null,
      emailCapture: "off",
      nameCapture: false,
      sendReceiptEmail: false,
      sendResolutionEmail: false,
      replyToEmail: null,
      showFixedNotice: false,
      resolutionMessage: null,
      teamAlertEmails: [],
      portalEnabled: false,
      portalSlug: null,
      portalShowDeclined: false,
      portalAllowSubmissions: false,
      portalAllowComments: false,
      createdAt: new Date("2024-01-01T00:00:00Z"),
    };
    const team = { id: "t1", name: "Acme", role: "member" as const };
    expect(toProject(row, team)).toEqual({
      id: "p1",
      name: "N",
      key: "pk_x",
      allowedOrigins: ["a.com"],
      allowedApps: ["com.acme.app"],
      aiKey: false,
      emailCapture: "off",
      nameCapture: false,
      sendReceiptEmail: false,
      sendResolutionEmail: false,
      replyToEmail: null,
      showFixedNotice: false,
      resolutionMessage: null,
      teamAlertEmails: [],
      portalEnabled: false,
      portalSlug: null,
      portalShowDeclined: false,
      portalAllowSubmissions: false,
      portalAllowComments: false,
      widgetLocale: "en",
      widgetCopy: {},
      widgetColor: null,
      widgetLauncherStyle: "circle",
      widgetLauncherLabel: null,
      widgetLogoUrl: null,
      team,
      createdAt: "2024-01-01T00:00:00.000Z",
    });
  });
});

describe("toIssue", () => {
  const base: IssueRecord = {
    id: "i1",
    projectId: "p1",
    createdAt: new Date("2024-01-01T00:00:00Z"),
    status: "new",
    priority: "none",
    closeReason: null,
    statusChangedAt: null,
    duplicateOf: null,
    assigneeId: null,
    embedding: null,
    kind: "bug",
    importance: null,
    featureId: null,
    text: "hi",
    screenshotKey: "p1/i1/s.png",
    cropKey: null,
    videoKey: null,
    videoMime: null,
    videoTranscript: null,
    videoTranscriptStatus: null,
    sessionKey: null,
    eventsKey: null,
    crashKey: null,
    crash: null,
    audioKey: "p1/i1/a.webm",
    audioMime: "audio/webm",
    audioTranscript: null,
    audioTranscriptStatus: null,
    attachments: null,
    region,
    metadata,
    importSource: null,
    importId: null,
    receiptEmailSentAt: null,
    resolutionEmailSentAt: null,
  };

  it("says where an imported issue came from, and nothing for one the widget sent", async () => {
    expect((await toIssue(base, storage)).imported).toBeUndefined();
    const imported = await toIssue({ ...base, importSource: "bugherd", importId: "42" }, storage);
    expect(imported.imported).toEqual({ source: "bugherd", originalId: "42" });
  });

  it("builds screenshot + audio with signed urls and an ISO date", async () => {
    const issue = await toIssue(base, storage);
    expect(issue.createdAt).toBe("2024-01-01T00:00:00.000Z");
    expect(issue.screenshot).toEqual({ key: "p1/i1/s.png", url: "https://signed/p1/i1/s.png" });
    expect(issue.audio).toEqual({
      key: "p1/i1/a.webm",
      url: "https://signed/p1/i1/a.webm",
      mime: "audio/webm",
    });
    expect(issue.text).toBe("hi");
  });

  it("carries the kind, and a feature request's importance", async () => {
    expect(await toIssue(base, storage)).toMatchObject({ kind: "bug" });
    expect((await toIssue(base, storage)).importance).toBeUndefined();
    const feature = await toIssue({ ...base, kind: "feature", importance: "critical" }, storage);
    expect(feature).toMatchObject({ kind: "feature", importance: "critical" });
  });

  it("omits audio when there is no audioKey", async () => {
    const issue = await toIssue({ ...base, audioKey: null, audioMime: null }, storage);
    expect(issue.audio).toBeUndefined();
  });

  it("maps a finished transcript onto audio", async () => {
    const issue = await toIssue(
      { ...base, audioTranscript: "the save button is broken", audioTranscriptStatus: "done" },
      storage,
    );
    expect(issue.audio?.transcript).toBe("the save button is broken");
    expect(issue.audio?.transcriptStatus).toBe("done");
  });

  it("maps a pending transcription with no transcript text", async () => {
    const issue = await toIssue({ ...base, audioTranscriptStatus: "pending" }, storage);
    expect(issue.audio?.transcript).toBeUndefined();
    expect(issue.audio?.transcriptStatus).toBe("pending");
  });

  it("maps a finished transcript onto video", async () => {
    const issue = await toIssue(
      {
        ...base,
        videoKey: "p1/i1/rec.webm",
        videoMime: "video/webm",
        videoTranscript: "so I click save and nothing happens",
        videoTranscriptStatus: "done",
      },
      storage,
    );
    expect(issue.video?.transcript).toBe("so I click save and nothing happens");
    expect(issue.video?.transcriptStatus).toBe("done");
  });

  it("includes the crop with a signed url when cropKey is set", async () => {
    const issue = await toIssue({ ...base, cropKey: "p1/i1/crop.png" }, storage);
    expect(issue.crop).toEqual({ key: "p1/i1/crop.png", url: "https://signed/p1/i1/crop.png" });
  });

  it("omits crop when there is no cropKey", async () => {
    const issue = await toIssue(base, storage);
    expect(issue.crop).toBeUndefined();
  });

  it("maps a session recording: session present with a signed url", async () => {
    const issue = await toIssue(
      { ...base, screenshotKey: null, region: null, sessionKey: "p1/i1/session.json.gz" },
      storage,
    );
    expect(issue.screenshot).toBeUndefined();
    expect(issue.session).toEqual({
      key: "p1/i1/session.json.gz",
      url: "https://signed/p1/i1/session.json.gz",
    });
  });

  it("maps an app's steps and crash, each with a signed url", async () => {
    const crash = {
      kind: "crash" as const,
      at: 1000,
      reason: "REASON_CRASH",
      appVersion: "2.3.0",
      build: "45",
      stackHead: "boom",
      stackLines: 1,
    };
    const issue = await toIssue(
      { ...base, eventsKey: "p1/i1/events.json", crashKey: "p1/i1/crash.json", crash },
      storage,
    );
    expect(issue.events).toEqual({ key: "p1/i1/events.json", url: "https://signed/p1/i1/events.json" });
    expect(issue.crash).toEqual({ ...crash, key: "p1/i1/crash.json", url: "https://signed/p1/i1/crash.json" });
    // an issue without them has neither
    const plain = await toIssue(base, storage);
    expect(plain.events).toBeUndefined();
    expect(plain.crash).toBeUndefined();
  });

  it("signs attachment URLs on toIssue and omits attachments when absent", async () => {
    const plain = await toIssue(base, storage);
    expect(plain.attachments).toBeUndefined();

    const withAttachments = await toIssue(
      {
        ...base,
        attachments: [
          {
            id: "att1",
            key: "p1/i1/attachments/att1.pdf",
            filename: "invoice.pdf",
            mime: "application/pdf",
            sizeBytes: 2048,
          },
          {
            id: "att2",
            key: "p1/i1/attachments/att2.png",
            filename: "error.png",
            mime: "image/png",
            sizeBytes: 5120,
          },
        ],
      },
      storage,
    );
    expect(withAttachments.attachments).toEqual([
      {
        id: "att1",
        key: "p1/i1/attachments/att1.pdf",
        url: "https://signed/p1/i1/attachments/att1.pdf",
        filename: "invoice.pdf",
        mime: "application/pdf",
        sizeBytes: 2048,
      },
      {
        id: "att2",
        key: "p1/i1/attachments/att2.png",
        url: "https://signed/p1/i1/attachments/att2.png",
        filename: "error.png",
        mime: "image/png",
        sizeBytes: 5120,
      },
    ]);
  });

  it("exposes guest-safe attachment URLs on toSharedIssue without leaking storage keys", () => {
    const shared = toSharedIssue(
      {
        ...base,
        attachments: [
          {
            id: "att1",
            key: "p1/i1/attachments/att1.har",
            filename: "network.har",
            mime: "application/json",
            sizeBytes: 1234,
          },
        ],
      },
      { name: "Project", sentryOrg: null },
      (part) => `/api/share/tok/files/${part}`,
      false,
      false,
      false,
      (id) => `/api/share/tok/files/attachments/${id}`,
    );
    expect(shared.attachments).toEqual([
      {
        id: "att1",
        key: "att1",
        url: "/api/share/tok/files/attachments/att1",
        filename: "network.har",
        mime: "application/json",
        sizeBytes: 1234,
      },
    ]);
  });

  it("maps a recording: video present, screenshot/region absent", async () => {
    const issue = await toIssue(
      { ...base, screenshotKey: null, region: null, videoKey: "p1/i1/rec.webm", videoMime: "video/webm" },
      storage,
    );
    expect(issue.screenshot).toBeUndefined();
    expect(issue.region).toBeUndefined();
    expect(issue.video).toEqual({
      key: "p1/i1/rec.webm",
      url: "https://signed/p1/i1/rec.webm",
      mime: "video/webm",
    });
  });

  it("passes triage through, omitting a close reason and change time it lacks", async () => {
    const issue = await toIssue(base, storage);
    expect(issue.status).toBe("new");
    expect(issue.priority).toBe("none");
    expect(issue.closeReason).toBeUndefined();
    expect(issue.statusChangedAt).toBeUndefined();
  });

  it("maps a closed issue's reason and when it changed", async () => {
    const issue = await toIssue(
      { ...base, status: "closed", closeReason: "duplicate", statusChangedAt: new Date("2024-01-02T00:00:00Z") },
      storage,
    );
    expect(issue.closeReason).toBe("duplicate");
    expect(issue.statusChangedAt).toBe("2024-01-02T00:00:00.000Z");
  });

  it("maps null text to undefined", async () => {
    const issue = await toIssue({ ...base, text: null }, storage);
    expect(issue.text).toBeUndefined();
  });

  it("resolves all 7 attachment keys for one row in a single presignGetMany call", async () => {
    const full = makeFullIssue("i1", base);
    const presignGet = vi.fn(async (key: string) => `https://signed/${key}`);
    const presignGetMany = vi.fn(
      async (keys: readonly string[]) => new Map(keys.map((k) => [k, `https://batched/${k}`])),
    );
    const batchStorage: Storage = { put: async () => {}, presignGet, presignGetMany };

    const issue = await toIssue(full, batchStorage);
    expect(presignGet).not.toHaveBeenCalled();
    expect(presignGetMany).toHaveBeenCalledTimes(1);
    expect(presignGetMany.mock.calls[0]?.[0]).toHaveLength(7);
    expect(issue.screenshot?.url).toBe("https://batched/p1/i1/screenshot.png");
    expect(issue.crop?.url).toBe("https://batched/p1/i1/crop.png");
    expect(issue.video?.url).toBe("https://batched/p1/i1/recording.webm");
    expect(issue.session?.url).toBe("https://batched/p1/i1/session.json.gz");
    expect(issue.events?.url).toBe("https://batched/p1/i1/events.json");
    expect(issue.crash?.url).toBe("https://batched/p1/i1/crash.json");
    expect(issue.audio?.url).toBe("https://batched/p1/i1/audio.webm");
  });

  it("resolves all 7 attachment keys concurrently when storage lacks presignGetMany", async () => {
    const full = makeFullIssue("i1", base);
    let inFlight = 0;
    let maxInFlight = 0;
    const concurrentStorage: Storage = {
      put: async () => {},
      presignGet: async (key) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        return `https://signed/${key}`;
      },
    };

    const issue = await toIssue(full, concurrentStorage);
    expect(maxInFlight).toBe(7);
    expect(issue.audio?.url).toBe("https://signed/p1/i1/audio.webm");
  });

  it("includes duplicateTarget when provided and omits it when absent", async () => {
    expect((await toIssue(base, storage)).duplicateTarget).toBeUndefined();
    const target = toDuplicateTarget({ ...base, id: "parent-1", text: "Checkout freezes", status: "open" });
    const issue = await toIssue({ ...base, duplicateOf: "parent-1" }, storage, undefined, undefined, target);
    expect(issue.duplicateTarget).toEqual({ id: "parent-1", title: "Checkout freezes", status: "open" });
    expect(issueTitle({ text: null, metadata: { ...metadata, title: "" }, crash: null })).toBe("host/app");
    expect(issueTitle({ text: null, metadata: { ...metadata, title: "", url: "" }, crash: null })).toBe(
      "Untitled report",
    );
  });

  it("gives a tracker each screenshot as the type it was stored as, not always PNG", () => {
    const links = {
      dashboardOrigin: "https://app",
      fileUrl: (key: string) => `https://files/${key}`,
      loadFile: async () => new Uint8Array(),
    };
    for (const [key, type] of [
      ["p1/i1/screenshot.png", "image/png"],
      ["p1/i1/screenshot.jpg", "image/jpeg"],
      ["p1/i1/screenshot.webp", "image/webp"],
    ] as const) {
      const shot = toTicket({ ...base, screenshotKey: key }, links).files?.screenshot;
      expect(shot).toMatchObject({ name: key.split("/").pop(), contentType: type });
    }
  });
});

function makeFullIssue(id: string, base: IssueRecord): IssueRecord {
  return {
    ...base,
    id,
    screenshotKey: `p1/${id}/screenshot.png`,
    cropKey: `p1/${id}/crop.png`,
    videoKey: `p1/${id}/recording.webm`,
    videoMime: "video/webm",
    sessionKey: `p1/${id}/session.json.gz`,
    eventsKey: `p1/${id}/events.json`,
    crashKey: `p1/${id}/crash.json`,
    crash: {
      kind: "crash",
      at: 1000,
      reason: "REASON_CRASH",
      appVersion: "2.3.0",
      build: "45",
      stackHead: "boom",
      stackLines: 1,
    },
    audioKey: `p1/${id}/audio.webm`,
    audioMime: "audio/webm",
  };
}

describe("toIssues", () => {
  const base: IssueRecord = {
    id: "i0",
    projectId: "p1",
    createdAt: new Date("2024-01-01T00:00:00Z"),
    status: "new",
    priority: "none",
    closeReason: null,
    statusChangedAt: null,
    duplicateOf: null,
    assigneeId: null,
    embedding: null,
    kind: "bug",
    importance: null,
    featureId: null,
    text: "hi",
    screenshotKey: null,
    cropKey: null,
    videoKey: null,
    videoMime: null,
    videoTranscript: null,
    videoTranscriptStatus: null,
    sessionKey: null,
    eventsKey: null,
    crashKey: null,
    crash: null,
    audioKey: null,
    audioMime: null,
    audioTranscript: null,
    audioTranscriptStatus: null,
    attachments: null,
    region,
    metadata,
    importSource: null,
    importId: null,
    receiptEmailSentAt: null,
    resolutionEmailSentAt: null,
  };

  it("invokes presignGetMany once with all 700 unique keys for 100 7-attachment issues", async () => {
    const rows = Array.from({ length: 100 }, (_, i) => makeFullIssue(`i${i}`, base));
    const presignGet = vi.fn(async (key: string) => `https://signed/${key}`);
    const presignGetMany = vi.fn(
      async (keys: readonly string[]) => new Map(keys.map((k) => [k, `https://batched/${k}`])),
    );
    const batchStorage: Storage = { put: async () => {}, presignGet, presignGetMany };

    const issues = await toIssues(rows, batchStorage);
    expect(issues).toHaveLength(100);
    expect(presignGet).not.toHaveBeenCalled();
    expect(presignGetMany).toHaveBeenCalledTimes(1);
    expect(presignGetMany.mock.calls[0]?.[0]).toHaveLength(700);
    expect(issues[0]?.screenshot?.url).toBe("https://batched/p1/i0/screenshot.png");
    expect(issues[99]?.audio?.url).toBe("https://batched/p1/i99/audio.webm");
  });

  it("deduplicates shared attachment keys across rows", async () => {
    const rowA = makeFullIssue("shared", base);
    const rowB = { ...rowA, id: "i2" };
    const presignGetMany = vi.fn(
      async (keys: readonly string[]) => new Map(keys.map((k) => [k, `https://batched/${k}`])),
    );
    const batchStorage: Storage = {
      put: async () => {},
      presignGet: async () => {
        throw new Error("should not call presignGet");
      },
      presignGetMany,
    };

    const issues = await toIssues([rowA, rowB], batchStorage);
    expect(issues).toHaveLength(2);
    expect(presignGetMany).toHaveBeenCalledTimes(1);
    expect(presignGetMany.mock.calls[0]?.[0]).toHaveLength(7);
    expect(issues[0]?.screenshot?.url).toBe(issues[1]?.screenshot?.url);
  });

  it("caps concurrent presignGet calls on drivers without presignGetMany", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => makeFullIssue(`i${i}`, base));
    let inFlight = 0;
    let maxInFlight = 0;
    const calls: string[] = [];
    const fallbackStorage: Storage = {
      put: async () => {},
      presignGet: async (key) => {
        calls.push(key);
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        return `https://signed/${key}`;
      },
    };

    const issues = await toIssues(rows, fallbackStorage);
    expect(issues).toHaveLength(10);
    expect(calls).toHaveLength(70);
    expect(maxInFlight).toBe(PRESIGN_CONCURRENCY);
    expect(issues.every((issue, i) => issue.audio?.url === `https://signed/p1/i${i}/audio.webm`)).toBe(true);
  });

  it("gives every driver the same URL presignGet gives for each key", async () => {
    vi.useFakeTimers({ now: new Date("2026-12-20T00:00:00Z"), toFake: ["Date"] });
    try {
      const bucket: R2BucketLike = { put: async () => undefined, get: async () => null, delete: async () => {} };
      const drivers: Storage[] = [
        new LocalStorage({ publicUrl: "http://localhost:8787", dir: join(tmpdir(), "tellfix-unused") }),
        new R2BucketStorage(bucket, { publicUrl: "https://api.example" }),
        new S3Storage({
          bucket: "feedback",
          region: "us-east-1",
          credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
        }),
      ];
      const rows = [makeFullIssue("i1", base), makeFullIssue("i2", base)];
      for (const driver of drivers) {
        const issues = await toIssues(rows, driver);
        for (const [i, row] of rows.entries()) {
          const issue = issues[i];
          expect(issue?.screenshot?.url).toBe(await driver.presignGet(row.screenshotKey ?? ""));
          expect(issue?.audio?.url).toBe(await driver.presignGet(row.audioKey ?? ""));
          expect(issue?.crash?.url).toBe(await driver.presignGet(row.crashKey ?? ""));
        }
      }
      // S3's batch URLs keep the single-key hour-long expiry.
      const s3 = await toIssues(rows, drivers[2] as Storage);
      expect(new URL(s3[0]?.screenshot?.url ?? "").searchParams.get("X-Amz-Expires")).toBe("3600");
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives each row only its own files' URLs in a batch across projects", async () => {
    const a = { ...makeFullIssue("i1", base), projectId: "p1" };
    const full = makeFullIssue("i2", base);
    const inP2 = (key: string | null) => key?.replace(/^p1\//, "p2/") ?? null;
    const b: IssueRecord = {
      ...full,
      projectId: "p2",
      screenshotKey: inP2(full.screenshotKey),
      cropKey: inP2(full.cropKey),
      videoKey: inP2(full.videoKey),
      sessionKey: inP2(full.sessionKey),
      eventsKey: inP2(full.eventsKey),
      crashKey: inP2(full.crashKey),
      audioKey: null,
    };
    const issues = await toIssues([a, b], storage);
    expect(issues[0]?.screenshot?.key).toBe("p1/i1/screenshot.png");
    expect(issues[1]?.screenshot?.key).toBe("p2/i2/screenshot.png");
    expect(issues[1]?.screenshot?.url).toContain("p2/i2/screenshot.png");
    expect(issues[1]?.audio).toBeUndefined();
    for (const issue of issues) {
      for (const f of [
        issue.screenshot,
        issue.crop,
        issue.video,
        issue.session,
        issue.events,
        issue.crash,
        issue.audio,
      ]) {
        if (f) expect(f.key.startsWith(`${issue.projectId}/`)).toBe(true);
      }
    }
  });

  it("leaves out an attachment whose file is gone instead of failing the list", async () => {
    const rows = [makeFullIssue("i1", base), makeFullIssue("i2", base)];
    const gone = new Set(["p1/i1/screenshot.png", "p1/i2/crash.json"]);
    const batchStorage: Storage = {
      put: async () => {},
      presignGet: async () => {
        throw new Error("should not call presignGet");
      },
      presignGetMany: async (keys) => new Map(keys.filter((k) => !gone.has(k)).map((k) => [k, `https://batched/${k}`])),
    };
    const issues = await toIssues(rows, batchStorage);
    expect(issues).toHaveLength(2);
    expect(issues[0]?.screenshot).toBeUndefined();
    expect(issues[0]?.audio?.url).toBe("https://batched/p1/i1/audio.webm");
    expect(issues[1]?.screenshot?.url).toBe("https://batched/p1/i2/screenshot.png");
    expect(issues[1]?.crash).toBeUndefined();
  });

  it("works with S3Storage (no presignGetMany) and signs every attachment URL", async () => {
    const s3 = new S3Storage({
      bucket: "feedback",
      region: "us-east-1",
      credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "secret" },
    });
    const rows = [makeFullIssue("i1", base), makeFullIssue("i2", base)];
    const issues = await toIssues(rows, s3);
    expect(issues).toHaveLength(2);
    expect(issues[0]?.screenshot?.url).toContain("feedback.s3.us-east-1.amazonaws.com/p1/i1/screenshot.png");
    expect(issues[1]?.audio?.url).toContain("feedback.s3.us-east-1.amazonaws.com/p1/i2/audio.webm");
  });

  it("makes zero storage calls for empty input or rows without attachments", async () => {
    const presignGet = vi.fn(async (key: string) => `https://signed/${key}`);
    const presignGetMany = vi.fn(async () => new Map<string, string>());
    const spyStorage: Storage = { put: async () => {}, presignGet, presignGetMany };

    expect(await toIssues([], spyStorage)).toEqual([]);
    const issues = await toIssues([base, { ...base, id: "i2" }], spyStorage);
    expect(issues).toHaveLength(2);
    expect(presignGet).not.toHaveBeenCalled();
    expect(presignGetMany).not.toHaveBeenCalled();
  });

  it("supports per-row sentryOrg lookup for cross-project batches", async () => {
    const withSentry = (id: string, projectId: string): IssueRecord => ({
      ...base,
      id,
      projectId,
      metadata: { ...metadata, sentry: { eventId: "evt1" } },
    });
    const orgs = new Map([
      ["i1", "acme"],
      ["i2", "globex"],
    ]);
    const issues = await toIssues([withSentry("i1", "p1"), withSentry("i2", "p2")], storage, {
      sentryOrg: (row) => orgs.get(row.id),
    });
    expect(issues[0]?.sentry?.org).toBe("acme");
    expect(issues[1]?.sentry?.org).toBe("globex");
  });
});

describe("toIssueEvent", () => {
  const row = {
    id: "e1",
    issueId: "i1",
    actorId: "u1",
    kind: "status" as const,
    from: "new",
    to: "open",
    createdAt: new Date("2024-01-01T00:00:00Z"),
  };

  it("names the actor when the name is known", () => {
    expect(toIssueEvent(row, new Map([["u1", "Ada"]]))).toEqual({
      id: "e1",
      issueId: "i1",
      kind: "status",
      from: "new",
      to: "open",
      actor: { id: "u1", name: "Ada" },
      createdAt: "2024-01-01T00:00:00.000Z",
    });
  });

  it("keeps an unnamed actor by id, and leaves a system change without one", () => {
    expect(toIssueEvent(row, new Map()).actor).toEqual({ id: "u1" });
    expect(toIssueEvent({ ...row, actorId: null }, new Map())).not.toHaveProperty("actor");
  });

  it("includes targetTitle on duplicate_of events when known and omits it otherwise", () => {
    const mergedRow = { ...row, kind: "duplicate_of" as const, from: null, to: "target-1" };
    expect(toIssueEvent(mergedRow, new Map(), new Map([["target-1", "Checkout freezes"]])).targetTitle).toBe(
      "Checkout freezes",
    );
    expect(toIssueEvent(mergedRow, new Map(), new Map())).not.toHaveProperty("targetTitle");
    expect(
      toIssueEvent(
        { ...mergedRow, from: "target-1", to: null },
        new Map(),
        new Map([["target-1", "Checkout freezes"]]),
      ),
    ).not.toHaveProperty("targetTitle");
  });
});

describe("toConnection", () => {
  const row: ConnectionRecord = {
    id: "c1",
    teamId: "t1",
    provider: "github",
    externalId: "123",
    label: "acme",
    auth: "app",
    status: "active",
    credentials: null,
    createdAt: new Date("2024-01-01T00:00:00Z"),
  };

  it("omits usedByProjects when absent and preserves it when provided", () => {
    expect(toConnection(row)).not.toHaveProperty("usedByProjects");
    expect(
      toConnection({
        ...row,
        usedByProjects: [
          { id: "p1", name: "Web App" },
          { id: "p2", name: "Mobile" },
        ],
      }),
    ).toEqual({
      id: "c1",
      provider: "github",
      externalId: "123",
      label: "acme",
      auth: "app",
      status: "active",
      createdAt: "2024-01-01T00:00:00.000Z",
      usedByProjects: [
        { id: "p1", name: "Web App" },
        { id: "p2", name: "Mobile" },
      ],
    });
  });
});

describe("transcriptTitleFrom", () => {
  it("returns null whenever typed text is present", () => {
    expect(transcriptTitleFrom("Typed request", "Audio transcript", "Video transcript")).toBeNull();
  });

  it("extracts the first non-empty line from audio or video transcript when text is absent or blank", () => {
    expect(transcriptTitleFrom(null, "\n  Add   dark mode \nsecond paragraph", null)).toBe("Add dark mode");
    expect(transcriptTitleFrom("   ", null, "\n  Export invoices to CSV\nmore details")).toBe("Export invoices to CSV");
    expect(transcriptTitleFrom(null, "   \n ", "Fallback video line")).toBe("Fallback video line");
    expect(transcriptTitleFrom(null, null, null)).toBeNull();
  });

  it("truncates long transcript lines to 80 characters with an ellipsis", () => {
    const title = transcriptTitleFrom(null, "a".repeat(120), null);
    expect(title).toHaveLength(80);
    expect(title?.endsWith("…")).toBe(true);
  });

  it("never cuts an emoji in half", () => {
    expect(transcriptTitleFrom(null, `${"a".repeat(78)}🎉🎉🎉`, null)).toBe(`${"a".repeat(78)}🎉…`);
  });
});

describe("toIssueSummaries", () => {
  it("includes transcriptTitle only when non-null", async () => {
    const [withTitle, withoutTitle] = await toIssueSummaries(
      [
        {
          id: "i1",
          projectId: "p1",
          createdAt: new Date("2024-01-01T00:00:00Z"),
          status: "new",
          priority: "none",
          closeReason: null,
          duplicateOf: null,
          assigneeId: null,
          kind: "feature",
          importance: null,
          featureId: null,
          text: null,
          transcriptTitle: "Spoken feature request",
          screenshotKey: null,
          cropKey: null,
          videoKey: null,
          hasSession: false,
          hasAudio: true,
          hasCrashFile: false,
          crash: null,
          consoleErrorCount: 0,
          metadata: { url: "http://host/app", title: "App" },
        },
        {
          id: "i2",
          projectId: "p1",
          createdAt: new Date("2024-01-01T00:00:00Z"),
          status: "new",
          priority: "none",
          closeReason: null,
          duplicateOf: null,
          assigneeId: null,
          kind: "feature",
          importance: null,
          featureId: null,
          text: "Typed request",
          transcriptTitle: null,
          screenshotKey: null,
          cropKey: null,
          videoKey: null,
          hasSession: false,
          hasAudio: true,
          hasCrashFile: false,
          crash: null,
          consoleErrorCount: 0,
          metadata: { url: "http://host/app", title: "App" },
        },
      ],
      storage,
    );
    expect(withTitle?.transcriptTitle).toBe("Spoken feature request");
    expect(withoutTitle).not.toHaveProperty("transcriptTitle");
  });
});
