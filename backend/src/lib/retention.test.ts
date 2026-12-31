import { describe, expect, it } from "vitest";

import type { Storage } from "../storage/types.ts";
import { createMemoryStore } from "../store/memory.ts";
import type { IssueRecord, RetentionStore, Store } from "../store/types.ts";
import { purgeExpiredReports, purgeOldWebhookEvents, retentionEnabled, runRetention } from "./retention.ts";

const NOW = new Date("2026-12-15T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

function issue(id: string, daysOld: number, over: Partial<IssueRecord> = {}): IssueRecord {
  return {
    id,
    projectId: "p",
    createdAt: new Date(NOW.getTime() - daysOld * DAY),
    status: "new",
    priority: "none",
    closeReason: null,
    duplicateOf: null,
    assigneeId: null,
    statusChangedAt: null,
    kind: "bug",
    importance: null,
    featureId: null,
    text: null,
    screenshotKey: `p/${id}/screenshot.png`,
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
    region: null,
    importSource: null,
    importId: null,
    metadata: {} as IssueRecord["metadata"],
    embedding: null,
    receiptEmailSentAt: null,
    resolutionEmailSentAt: null,
    ...over,
  };
}

/** A store whose retention module keeps `issues` in an array, and a storage
 *  that records what it was asked to delete, in the order things happened. */
function fixture(issues: IssueRecord[], events: { id: string; receivedAt: Date }[] = []) {
  const steps: string[] = [];
  const retention: RetentionStore = {
    async countWebhookEvents(before) {
      return events.filter((e) => e.receivedAt < before).length;
    },
    async deleteWebhookEvents(before, limit) {
      const doomed = events.filter((e) => e.receivedAt < before).slice(0, limit);
      steps.push(`events ${doomed.map((e) => e.id).join(",")}`);
      events.splice(0, events.length, ...events.filter((e) => !doomed.includes(e)));
      return doomed.length;
    },
    async countExpired(before) {
      return issues.filter((i) => i.createdAt < before).length;
    },
    async listExpired(before, limit) {
      return issues.filter((i) => i.createdAt < before).slice(0, limit);
    },
    async deleteIssues(ids) {
      steps.push(`rows ${ids.join(",")}`);
      const before = issues.length;
      issues.splice(0, issues.length, ...issues.filter((i) => !ids.includes(i.id)));
      return before - issues.length;
    },
  };
  const store: Store = { ...createMemoryStore(), retention };
  const deleted: string[] = [];
  const storage: Storage = {
    put: async () => {},
    presignGet: async (key) => key,
    delete: async (keys) => {
      steps.push(`files ${keys.join(",")}`);
      deleted.push(...keys);
    },
  };
  const lines: string[] = [];
  const log = (line: string) => lines.push(line);
  return { store, retention, storage, issues, events, deleted, steps, lines, log };
}

describe("purgeExpiredReports", () => {
  it("does nothing with RETENTION_DAYS=0, which keeps every report", async () => {
    const f = fixture([issue("a", 5000)]);
    expect(await purgeExpiredReports(f.store, f.storage, { days: 0, dryRun: false, now: NOW, log: f.log })).toEqual({
      status: "off",
    });
    expect(f.issues).toHaveLength(1);
    expect(f.lines).toEqual([]);
  });

  it("deletes each old report's files, then its row, and keeps the newer ones", async () => {
    const f = fixture([
      issue("old", 400, {
        cropKey: "p/old/crop.png",
        videoKey: "p/old/recording.webm",
        sessionKey: "p/old/session.json.gz",
        audioKey: "p/old/audio.webm",
        eventsKey: "p/old/events.json",
        crashKey: "p/old/crash.json",
      }),
      issue("recording", 366, { screenshotKey: null, videoKey: "p/recording/recording.webm" }),
      issue("young", 364),
    ]);
    const outcome = await purgeExpiredReports(f.store, f.storage, { days: 365, dryRun: false, now: NOW, log: f.log });
    expect(outcome).toEqual({
      status: "purged",
      before: new Date(NOW.getTime() - 365 * DAY),
      reports: 2,
      files: 8,
      more: false,
    });
    expect(f.issues.map((i) => i.id)).toEqual(["young"]);
    expect(f.steps).toEqual([
      "files p/old/screenshot.png,p/old/crop.png,p/old/recording.webm,p/old/session.json.gz,p/old/audio.webm,p/old/events.json,p/old/crash.json,p/recording/recording.webm",
      "rows old,recording",
    ]);
    expect(f.lines).toEqual([
      "[retention] deleted 2 reports created before 2025-12-15T12:00:00.000Z (RETENTION_DAYS=365) and 8 of their files",
    ]);
  });

  it("includes attachment keys when purging expired reports", async () => {
    const f = fixture([
      issue("with-att", 400, {
        attachments: [
          {
            id: "a1",
            key: "p/with-att/attachments/a1.har",
            filename: "trace.har",
            mime: "application/json",
            sizeBytes: 512,
          },
          {
            id: "a2",
            key: "p/with-att/attachments/a2.png",
            filename: "shot.png",
            mime: "image/png",
            sizeBytes: 1024,
          },
        ],
      }),
    ]);
    const outcome = await purgeExpiredReports(f.store, f.storage, { days: 365, dryRun: false, now: NOW, log: f.log });
    expect(outcome).toMatchObject({ status: "purged", reports: 1, files: 3 });
    expect(f.deleted).toEqual([
      "p/with-att/screenshot.png",
      "p/with-att/attachments/a1.har",
      "p/with-att/attachments/a2.png",
    ]);
  });

  it("only counts and logs on a dry run", async () => {
    const f = fixture([issue("a", 400), issue("b", 500), issue("c", 10)]);
    const outcome = await purgeExpiredReports(f.store, f.storage, { days: 365, dryRun: true, now: NOW, log: f.log });
    expect(outcome).toMatchObject({ status: "dry-run", reports: 2 });
    expect(f.issues).toHaveLength(3);
    expect(f.deleted).toEqual([]);
    expect(f.lines[0]).toMatch(/^\[retention\] dry run: would delete 2 reports created before 2025-12-15/);
    expect(f.lines[0]).toContain("RETENTION_DRY_RUN=false");
  });

  it("works in batches, and stops at maxBatches leaving the rest for the next run", async () => {
    const f = fixture(Array.from({ length: 7 }, (_, n) => issue(`i${n}`, 400 + n)));
    const options = { days: 365, dryRun: false, now: NOW, log: f.log, batchSize: 2, maxBatches: 2 };
    expect(await purgeExpiredReports(f.store, f.storage, options)).toMatchObject({ reports: 4, more: true });
    expect(f.steps.filter((s) => s.startsWith("rows"))).toEqual(["rows i0,i1", "rows i2,i3"]);
    expect(f.lines[0]).toContain("more remain for the next run");
    expect(await purgeExpiredReports(f.store, f.storage, { ...options, maxBatches: 10 })).toMatchObject({
      reports: 3,
      more: false,
    });
    expect(f.issues).toEqual([]);
  });

  it("stops rather than spin when a batch deletes nothing", async () => {
    const f = fixture([issue("a", 400), issue("b", 401)]);
    const stuck: Store = { ...f.store, retention: { ...f.retention, deleteIssues: async () => 0 } };
    const outcome = await purgeExpiredReports(stuck, f.storage, {
      days: 365,
      dryRun: false,
      now: NOW,
      log: f.log,
      batchSize: 2,
    });
    expect(outcome).toMatchObject({ reports: 0, files: 2, more: false });
  });

  it("leaves rows alone when deleting their files fails, so the next run tries again", async () => {
    const f = fixture([issue("a", 400)]);
    f.storage.delete = async () => {
      throw new Error("bucket unreachable");
    };
    await expect(
      purgeExpiredReports(f.store, f.storage, { days: 365, dryRun: false, now: NOW, log: f.log }),
    ).rejects.toThrow("bucket unreachable");
    expect(f.issues).toHaveLength(1);
  });

  it("deletes nothing when the store or the storage can't, and says why", async () => {
    const noModule = fixture([issue("a", 400)]);
    const { retention: _retention, ...core } = noModule.store;
    expect(
      await purgeExpiredReports(core, noModule.storage, { days: 365, dryRun: false, now: NOW, log: noModule.log }),
    ).toEqual({
      status: "unsupported",
      reason: "the store has no retention module",
    });

    const noDelete = fixture([issue("a", 400)]);
    const { delete: _delete, ...readOnly } = noDelete.storage;
    expect(
      await purgeExpiredReports(noDelete.store, readOnly, { days: 365, dryRun: false, now: NOW, log: noDelete.log }),
    ).toEqual({
      status: "unsupported",
      reason: "the file storage cannot delete files",
    });
    expect(noDelete.issues).toHaveLength(1);
    expect(noDelete.lines).toEqual([
      "[retention] RETENTION_DAYS=365 is set, but the file storage cannot delete files: nothing was deleted",
    ]);
  });
});

function event(id: string, daysOld: number) {
  return { id, receivedAt: new Date(NOW.getTime() - daysOld * DAY) };
}

describe("purgeOldWebhookEvents", () => {
  it("does nothing with WEBHOOK_EVENTS_RETENTION_DAYS=0, which keeps them forever", async () => {
    const f = fixture([], [event("a", 5000)]);
    expect(await purgeOldWebhookEvents(f.store, { days: 0, dryRun: false, now: NOW, log: f.log })).toEqual({
      status: "off",
    });
    expect(f.events).toHaveLength(1);
    expect(f.lines).toEqual([]);
  });

  it("deletes the ids received before the period, and keeps the recent ones", async () => {
    const f = fixture([], [event("old", 31), event("older", 400), event("recent", 29)]);
    const outcome = await purgeOldWebhookEvents(f.store, { days: 30, dryRun: false, now: NOW, log: f.log });
    expect(outcome).toEqual({ status: "purged", before: new Date(NOW.getTime() - 30 * DAY), events: 2, more: false });
    expect(f.events.map((e) => e.id)).toEqual(["recent"]);
    expect(f.lines).toEqual([
      "[retention] deleted 2 webhook event ids received before 2026-11-15T12:00:00.000Z (WEBHOOK_EVENTS_RETENTION_DAYS=30)",
    ]);
  });

  it("only counts and logs on a dry run", async () => {
    const f = fixture([], [event("a", 31), event("b", 1)]);
    const outcome = await purgeOldWebhookEvents(f.store, { days: 30, dryRun: true, now: NOW, log: f.log });
    expect(outcome).toMatchObject({ status: "dry-run", events: 1 });
    expect(f.events).toHaveLength(2);
    expect(f.steps).toEqual([]);
    expect(f.lines[0]).toMatch(/^\[retention\] dry run: would delete 1 webhook event ids received before 2026-11-15/);
    expect(f.lines[0]).toContain("RETENTION_DRY_RUN=false");
  });

  it("works in batches, and stops at maxBatches leaving the rest for the next run", async () => {
    const f = fixture(
      [],
      Array.from({ length: 7 }, (_, n) => event(`e${n}`, 40 + n)),
    );
    const options = { days: 30, dryRun: false, now: NOW, log: f.log, batchSize: 2, maxBatches: 2 };
    expect(await purgeOldWebhookEvents(f.store, options)).toMatchObject({ events: 4, more: true });
    expect(f.steps).toEqual(["events e0,e1", "events e2,e3"]);
    expect(f.lines[0]).toContain("more remain for the next run");
    expect(await purgeOldWebhookEvents(f.store, { ...options, maxBatches: 10 })).toMatchObject({
      events: 3,
      more: false,
    });
    expect(f.events).toEqual([]);
  });

  it("deletes nothing when the store has no retention module, and says why", async () => {
    const f = fixture([], [event("a", 40)]);
    const { retention: _retention, ...core } = f.store;
    expect(await purgeOldWebhookEvents(core, { days: 30, dryRun: false, now: NOW, log: f.log })).toEqual({
      status: "unsupported",
      reason: "the store has no retention module",
    });
    expect(f.events).toHaveLength(1);
  });
});

describe("runRetention", () => {
  it("purges webhook event ids even when reports are kept forever", async () => {
    const f = fixture([issue("a", 5000)], [event("e", 40)]);
    const outcome = await runRetention(f.store, f.storage, {
      reports: { days: 0, dryRun: false, now: NOW, log: f.log },
      webhookEvents: { days: 30, dryRun: false, now: NOW, log: f.log },
    });
    expect(outcome.reports).toEqual({ status: "off" });
    expect(outcome.webhookEvents).toMatchObject({ status: "purged", events: 1 });
    expect(f.issues).toHaveLength(1);
    expect(f.events).toEqual([]);
  });

  it("still purges webhook event ids when deleting reports fails, then throws", async () => {
    const f = fixture([issue("a", 400)], [event("e", 40)]);
    f.storage.delete = async () => {
      throw new Error("bucket unreachable");
    };
    await expect(
      runRetention(f.store, f.storage, {
        reports: { days: 365, dryRun: false, now: NOW, log: f.log },
        webhookEvents: { days: 30, dryRun: false, now: NOW, log: f.log },
      }),
    ).rejects.toThrow("bucket unreachable");
    expect(f.issues).toHaveLength(1);
    expect(f.events).toEqual([]);
  });

  it("is enabled when either period is set", () => {
    const off = { days: 0, dryRun: false };
    const on = { days: 1, dryRun: false };
    expect(retentionEnabled({ reports: off, webhookEvents: off })).toBe(false);
    expect(retentionEnabled({ reports: on, webhookEvents: off })).toBe(true);
    expect(retentionEnabled({ reports: off, webhookEvents: on })).toBe(true);
  });
});
