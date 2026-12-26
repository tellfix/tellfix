import type { Storage } from "../storage/types.ts";
import type { IssueRecord, Store } from "../store/types.ts";

// Deleting reports older than the deployment keeps them (RETENTION_DAYS):
// each report's files first, then its row with its activity and deliveries.
// In that order, a run that fails halfway leaves rows whose files may be
// gone, which the next run deletes, and never files nothing points at. Every
// entry runs it on a schedule (src/index.ts, src/azure.ts, src/worker.ts),
// and `pnpm -F @tellfix/backend retention` runs it once.
//
// The same run deletes old webhook event ids (WEBHOOK_EVENTS_RETENTION_DAYS):
// the de-duplication ids billing and integrations record so a resent webhook
// is skipped. A sender stops resending after a few days, so older ids only
// take up room. They are not customer data, so this runs whatever
// RETENTION_DAYS says. `runRetention` does both.

const DAY_MS = 24 * 60 * 60 * 1000;

interface RetentionOptions {
  /** Reports created more than this many days ago are deleted. 0 (or less)
   *  keeps every report. */
  days: number;
  /** Only count and log what would be deleted. */
  dryRun: boolean;
  /** Default: now. */
  now?: Date;
  /** Reports per batch. Default 100. */
  batchSize?: number;
  /** Batches per run, so one run stays bounded; whatever is left goes in the
   *  next. Default 200 (20,000 reports at the default batch size). */
  maxBatches?: number;
  /** Default: console.log. */
  log?: (line: string) => void;
}

type RetentionOutcome =
  | { status: "off" }
  /** The store has no `retention` module, or the storage cannot delete. */
  | { status: "unsupported"; reason: string }
  | { status: "dry-run"; before: Date; reports: number }
  /** `more` is true when the run stopped at `maxBatches` with reports left. */
  | { status: "purged"; before: Date; reports: number; files: number; more: boolean };

/** The stored files a report points at. */
export function issueFileKeys(issue: IssueRecord): string[] {
  return [
    issue.screenshotKey,
    issue.cropKey,
    issue.videoKey,
    issue.sessionKey,
    issue.audioKey,
    issue.eventsKey,
    issue.crashKey,
    ...(issue.attachments?.map((a) => a.key) ?? []),
  ].filter((key): key is string => key !== null);
}

/** Deletes (or with `dryRun`, counts) the reports past the retention period. */
export async function purgeExpiredReports(
  store: Store,
  storage: Storage,
  options: RetentionOptions,
): Promise<RetentionOutcome> {
  const { days, dryRun, batchSize = 100, maxBatches = 200, log = console.log } = options;
  if (!(days > 0)) return { status: "off" };

  const retention = store.retention;
  const deleteFiles = storage.delete?.bind(storage);
  if (!retention || !deleteFiles) {
    const reason = retention ? "the file storage cannot delete files" : "the store has no retention module";
    log(`[retention] RETENTION_DAYS=${days} is set, but ${reason}: nothing was deleted`);
    return { status: "unsupported", reason };
  }

  const before = new Date((options.now ?? new Date()).getTime() - days * DAY_MS);
  const what = `reports created before ${before.toISOString()} (RETENTION_DAYS=${days})`;

  if (dryRun) {
    const reports = await retention.countExpired(before);
    log(
      `[retention] dry run: would delete ${reports} ${what}, with their files, activity and deliveries. ` +
        `Set RETENTION_DRY_RUN=false to delete them.`,
    );
    return { status: "dry-run", before, reports };
  }

  let reports = 0;
  let files = 0;
  let more = false;
  for (let batch = 0; ; batch++) {
    if (batch === maxBatches) {
      more = true;
      break;
    }
    const expired = await retention.listExpired(before, batchSize);
    if (expired.length === 0) break;
    const keys = expired.flatMap(issueFileKeys);
    await deleteFiles(keys);
    files += keys.length;
    const deleted = await retention.deleteIssues(expired.map((issue) => issue.id));
    reports += deleted;
    // A short batch was the last; a batch that deleted nothing would only
    // come back the same, so stop rather than spin.
    if (expired.length < batchSize || deleted === 0) break;
  }
  log(
    `[retention] deleted ${reports} ${what} and ${files} of their files` +
      (more ? "; more remain for the next run" : ""),
  );
  return { status: "purged", before, reports, files, more };
}

interface WebhookEventRetentionOptions {
  /** Event ids received more than this many days ago are deleted. 0 (or
   *  less) keeps them all. */
  days: number;
  /** Only count and log what would be deleted. */
  dryRun: boolean;
  /** Default: now. */
  now?: Date;
  /** Ids per delete. Default 1000. */
  batchSize?: number;
  /** Deletes per run, so one run stays bounded; whatever is left goes in the
   *  next. Default 100 (100,000 ids at the default batch size). */
  maxBatches?: number;
  /** Default: console.log. */
  log?: (line: string) => void;
}

type WebhookEventRetentionOutcome =
  | { status: "off" }
  /** The store has no `retention` module. */
  | { status: "unsupported"; reason: string }
  | { status: "dry-run"; before: Date; events: number }
  /** `more` is true when the run stopped at `maxBatches` with ids left. */
  | { status: "purged"; before: Date; events: number; more: boolean };

/** Deletes (or with `dryRun`, counts) the webhook event ids past their
 *  retention period. */
export async function purgeOldWebhookEvents(
  store: Store,
  options: WebhookEventRetentionOptions,
): Promise<WebhookEventRetentionOutcome> {
  const { days, dryRun, batchSize = 1000, maxBatches = 100, log = console.log } = options;
  if (!(days > 0)) return { status: "off" };

  const retention = store.retention;
  if (!retention) {
    const reason = "the store has no retention module";
    log(`[retention] WEBHOOK_EVENTS_RETENTION_DAYS=${days} is set, but ${reason}: nothing was deleted`);
    return { status: "unsupported", reason };
  }

  const before = new Date((options.now ?? new Date()).getTime() - days * DAY_MS);
  const what = `webhook event ids received before ${before.toISOString()} (WEBHOOK_EVENTS_RETENTION_DAYS=${days})`;

  if (dryRun) {
    const events = await retention.countWebhookEvents(before);
    log(`[retention] dry run: would delete ${events} ${what}. Set RETENTION_DRY_RUN=false to delete them.`);
    return { status: "dry-run", before, events };
  }

  let events = 0;
  let more = false;
  for (let batch = 0; ; batch++) {
    if (batch === maxBatches) {
      more = true;
      break;
    }
    const deleted = await retention.deleteWebhookEvents(before, batchSize);
    events += deleted;
    if (deleted < batchSize) break;
  }
  log(`[retention] deleted ${events} ${what}` + (more ? "; more remain for the next run" : ""));
  return { status: "purged", before, events, more };
}

export interface RetentionRunOptions {
  reports: RetentionOptions;
  webhookEvents: WebhookEventRetentionOptions;
}

/** The daily run: old reports, then old webhook event ids. Each is skipped
 *  when its days are 0. Old reports failing does not stop the webhook ids
 *  being purged; the run still throws afterwards, so the host records it. */
export async function runRetention(
  store: Store,
  storage: Storage,
  options: RetentionRunOptions,
): Promise<{ reports: RetentionOutcome; webhookEvents: WebhookEventRetentionOutcome }> {
  const reports = await purgeExpiredReports(store, storage, options.reports).then(
    (outcome) => ({ ok: true as const, outcome }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  const webhookEvents = await purgeOldWebhookEvents(store, options.webhookEvents);
  if (!reports.ok) throw reports.error;
  return { reports: reports.outcome, webhookEvents };
}

/** Whether the daily run has anything to do with these settings. */
export function retentionEnabled(options: RetentionRunOptions): boolean {
  return options.reports.days > 0 || options.webhookEvents.days > 0;
}
