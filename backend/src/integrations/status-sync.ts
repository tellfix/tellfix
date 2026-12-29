import type { IntegrationProvider, IssueStatus, IssueTriagePatch, StatusSyncProvider } from "@tellfix/shared";

import type { Deps } from "../deps.ts";
import { UnreadableCredentialsError, type SealedCredentials } from "../store/credentials.ts";
import type { ConnectionRecord, DeliveryRecord, DestinationRecord, IntegrationStore } from "../store/types.ts";
import { markConnectionRejected, PROVIDER_NAME, reportUnreadableToken } from "./tokens.ts";
import type { IssueStatusMove } from "./webhook-events.ts";

// Two-way status sync with a tracker, the same rules for every tool. A
// tracker's item and a Tellfix report agree only on "done" or "not done":
// resolving or closing a report moves its item to done, and reopening it
// moves it back; the item moving in or out of done does the same to the
// report. A change within a side (resolved to closed, new to in progress, or
// one done state to another) stays there. A destination turns it off with
// `syncStatus: false`. A change Tellfix made doesn't bounce back: both ways,
// what is sent is read from where it is now, and nothing is sent for an item
// or report already on that side.
//
// Each tool supplies how to read and set where its item is (a `StatusSync`):
// github-sync.ts, azure-devops-sync.ts, linear-sync.ts, shortcut-sync.ts,
// gitlab-sync.ts, jira-sync.ts, clickup-sync.ts, trello-sync.ts, asana-sync.ts,
// notion-sync.ts, zendesk-sync.ts, intercom-sync.ts, monday-sync.ts,
// basecamp-sync.ts, wrike-sync.ts and teamwork-sync.ts. syncs.ts lists them,
// and is the one way a report's change reaches every tracker it was sent to.

/** Resolved and closed are done; the rest are still to do. */
export function isDone(status: IssueStatus): boolean {
  return status === "resolved" || status === "closed";
}

/** Where a tracker's item is, as far as sync cares. A done item can say how
 *  a report that isn't should close (GitHub's "not planned" is a won't-fix);
 *  without that, it is resolved. */
export type TrackerSide =
  | { done: false }
  | {
      done: true;
      patch?: IssueTriagePatch;
      /** When it was done (epoch ms), for a tool a scheduled check reads. */
      at?: number;
    };

/** What the tracker's item being where it is asks of the report; null when
 *  the report is already on that side, which is also what keeps a change
 *  Tellfix made from coming back to it. */
function triageFor(current: IssueStatus, item: TrackerSide): IssueTriagePatch | null {
  if (!item.done) return isDone(current) ? { status: "open" } : null;
  if (isDone(current)) return null;
  return item.patch ?? { status: "resolved" };
}

export type SyncTarget = Awaited<ReturnType<IntegrationStore["deliveryTargets"]>>[number];

/** Where a delivery filed its item: a tool names it by its link (GitHub,
 *  Shortcut) or by its id (Linear). */
export type SentItem = Pick<DeliveryRecord, "externalId" | "externalUrl">;

type SetResult = { ok: true } | { ok: false; error: string };

/** Moves one item to the side a report status is on. */
type SetSide = (status: IssueStatus) => Promise<SetResult>;

/** What a tool gives the sync. */
export interface StatusSync {
  /** A tool that syncs has to be listed in `StatusSyncProvider`, which
   *  `@tellfix/pricing` reads for plan copy. */
  provider: StatusSyncProvider;
  /** Whether this deployment can reach the tool at all. */
  available(deps: Deps): boolean;
  /**
   * Gets ready to move the item a delivery made, doing the slow part (a
   * token) first so the report's status is read as late as it can be. Null
   * to leave this one alone (no link or id it can read, a token it can't
   * open, a connection that needs reconnecting); it logs why.
   */
  setter(deps: Deps, target: SyncTarget, item: SentItem): Promise<SetSide | null>;
  /** Where the item is now. Null to leave it alone; throws when the tool
   *  can't say, so the inbound event is answered with a 500. */
  read(deps: Deps, target: SyncTarget, item: SentItem): Promise<TrackerSide | null>;
}

/** How many times one push sends, chasing changes made while it sends. */
const MAX_PUSHES = 3;

/**
 * Runs `open` to decrypt (and, for OAuth, refresh) a connection's credentials
 * for sync. Logs and returns `null` on `UnreadableCredentialsError`; when
 * `isRejected` matches, logs the error, marks the connection `needs_reauth`,
 * and returns `null`. Transient errors are rethrown.
 */
export async function openSyncCredentials<T>(
  deps: Deps,
  conn: ConnectionRecord,
  open: () => Promise<T | null>,
  isRejected?: (err: unknown) => boolean,
): Promise<T | null> {
  try {
    return await open();
  } catch (err) {
    if (err instanceof UnreadableCredentialsError) {
      reportUnreadableToken(conn, err);
      return null;
    }
    if (isRejected?.(err)) {
      console.error(`[integrations] ${err instanceof Error ? err.message : String(err)}`);
      await markConnectionRejected(deps.store.integrations, conn);
      return null;
    }
    throw err;
  }
}

/**
 * Runs an OAuth sync module's `open` inside `setter()`, catching transient
 * token-fetch errors so one failing destination doesn't abort the others.
 */
export async function openForSetter<T>(
  provider: IntegrationProvider,
  item: SentItem,
  open: () => Promise<T | null>,
): Promise<T | null> {
  try {
    return await open();
  } catch (err) {
    const name = PROVIDER_NAME[provider];
    console.error(
      `[integrations] could not get ${/^[aeiou]/i.test(name) ? "an" : "a"} ${name} token to sync ${item.externalUrl}:`,
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

/** Which HTTP statuses a sync `read()` treats as permanent (retrying won't help). */
type PermanentReadStatus = "404" | "403-404" | "4xx";

function isPermanentReadStatus(status: number | undefined, mode: PermanentReadStatus): boolean {
  if (status === undefined) return false;
  if (mode === "404") return status === 404;
  if (mode === "403-404") return status === 404 || status === 403;
  return status >= 400 && status < 500 && status !== 429;
}

/**
 * Handles a failed sync `read()` response: marks `needs_reauth` and returns
 * `null` on 401, returns `null` on provider-defined permanent 4xx errors
 * (optionally logging via `onPermanent`), and throws `toError()` on transient
 * failures.
 */
export async function handleReadFailure(
  deps: Deps,
  conn: ConnectionRecord,
  failure: { status?: number; error: string },
  opts: {
    credentials?: SealedCredentials | null;
    permanent: PermanentReadStatus;
    onPermanent?: () => void;
    toError: () => Error;
  },
): Promise<null> {
  if (failure.status === 401) {
    await markConnectionRejected(deps.store.integrations, conn, opts.credentials);
    return null;
  }
  if (isPermanentReadStatus(failure.status, opts.permanent)) {
    opts.onPermanent?.();
    return null;
  }
  throw opts.toError();
}

/** A failed tracker API response returned by a sync client. */
export type SyncFailure = { ok: false; status?: number; error: string };

/** Result of a tracker write call, checked for 401 connection rejection. */
export type SyncWriteResult = { ok: true } | SyncFailure;

/** Marks the connection rejected on 401 and normalizes `{ ok, error }`. */
export type CheckWriteResult = (result: SyncWriteResult) => Promise<SetResult>;

export interface CreateStatusSyncOptions<TContext, TFetch extends { ok: true } | SyncFailure> {
  provider: StatusSyncProvider;
  open: (deps: Deps, target: SyncTarget, item: SentItem) => Promise<TContext | null>;
  /** Wrap `open` with `openForSetter` in `setter()` to catch transient token-fetch errors. */
  wrapSetterOpen?: boolean;
  /** Extract refreshed credentials from the opened context for 401 rejection tracking. */
  credentialsOf?: (ctx: TContext) => SealedCredentials | null | undefined;
  /** Fetch the remote item's current state. */
  fetch: (ctx: TContext) => Promise<TFetch>;
  /** Maps a successful `fetch` result to a `TrackerSide` (or `null` to leave it alone) for `read()`. */
  toSide: (ctx: TContext, item: Extract<TFetch, { ok: true }>) => TrackerSide | null | Promise<TrackerSide | null>;
  /**
   * Moves the remote item to match `done` in `setter()`.
   * Invoked only after `fetch` succeeds; 401 on `fetch` is already handled.
   */
  write: (args: {
    deps: Deps;
    target: SyncTarget;
    ctx: TContext;
    item: Extract<TFetch, { ok: true }>;
    done: boolean;
    check: CheckWriteResult;
  }) => Promise<SetResult>;
  /**
   * When provided, catches errors thrown inside `write` (e.g. throwing intermediate lookups),
   * marks the connection rejected when this predicate returns `true`, and returns `{ ok: false, error }`.
   */
  isRejectedError?: (err: unknown) => boolean;
  /** How `read()` classifies and converts failed `fetch` responses via `handleReadFailure`. */
  readFailure: {
    permanent: PermanentReadStatus;
    onPermanent?: (ctx: TContext, failure: SyncFailure) => void;
    toError: (ctx: TContext, failure: SyncFailure) => Error;
  };
}

/**
 * Builds a `StatusSync` for a tracker whose client returns `{ ok, status, error }`
 * responses and marks connections `needs_reauth` on 401.
 */
export function createStatusSync<TContext, TFetch extends { ok: true } | SyncFailure>(
  opts: CreateStatusSyncOptions<TContext, TFetch>,
): StatusSync {
  return {
    provider: opts.provider,
    available: (deps) => deps.integrations.configured(opts.provider),
    async setter(deps, target, item) {
      const ctx = opts.wrapSetterOpen
        ? await openForSetter(opts.provider, item, () => opts.open(deps, target, item))
        : await opts.open(deps, target, item);
      if (!ctx) return null;
      const credentials = opts.credentialsOf?.(ctx);
      const reject = () => markConnectionRejected(deps.store.integrations, target.connection, credentials);
      const check: CheckWriteResult = async (result) => {
        if (!result.ok) {
          if (result.status === 401) await reject();
          return { ok: false, error: result.error };
        }
        return { ok: true };
      };
      return async (status: IssueStatus) => {
        const now = await opts.fetch(ctx);
        if (!now.ok) {
          if (now.status === 401) await reject();
          return { ok: false, error: now.error };
        }
        const done = isDone(status);
        try {
          return await opts.write({ deps, target, ctx, item: now as Extract<TFetch, { ok: true }>, done, check });
        } catch (err) {
          if (!opts.isRejectedError) throw err;
          if (opts.isRejectedError(err)) await reject();
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      };
    },
    async read(deps, target, item) {
      const ctx = await opts.open(deps, target, item);
      if (!ctx) return null;
      const now = await opts.fetch(ctx);
      if (now.ok) return opts.toSide(ctx, now as Extract<TFetch, { ok: true }>);
      return handleReadFailure(deps, target.connection, now, {
        credentials: opts.credentialsOf?.(ctx),
        permanent: opts.readFailure.permanent,
        ...(opts.readFailure.onPermanent && { onPermanent: () => opts.readFailure.onPermanent?.(ctx, now) }),
        toError: () => opts.readFailure.toError(ctx, now),
      });
    },
  };
}

/** The destination a delivery went through, while it is the tool's and still syncs. */
export function syncing(
  provider: IntegrationProvider,
  targets: SyncTarget[],
  destinationId: string,
): SyncTarget | undefined {
  const target = targets.find((t) => t.destination.id === destinationId);
  if (target?.destination.provider !== provider) return undefined;
  const config = target.destination.config;
  if ("syncStatus" in config && config.syncStatus === false) return undefined;
  return target;
}

/**
 * Moves one sent tracker item to match `issueId`'s current status, re-reading
 * before and after each update (up to `MAX_PUSHES`) so two changes made in
 * quick succession leave the item where the last one left the report. Never
 * throws: a failure is logged.
 */
export async function pushDeliveryStatus(
  deps: Deps,
  sync: StatusSync,
  target: SyncTarget,
  delivery: SentItem,
  issueId: string,
): Promise<void> {
  try {
    const set = await sync.setter(deps, target, delivery);
    if (!set) return;
    const where = delivery.externalUrl ?? delivery.externalId;
    let latest = await deps.store.issues.get(issueId);
    // Another change's push may land before this one does. Once this one
    // has landed, the report is read again, and sent again if it has since
    // moved to the other side, so the last request the tool takes is never
    // older than the report's last change.
    for (let attempt = 0; latest && attempt < MAX_PUSHES; attempt++) {
      const sentDone = isDone(latest.status);
      const result = await set(latest.status);
      if (!result.ok) {
        console.error(`[integrations] could not sync issue ${issueId}'s status to ${where}: ${result.error}`);
        break;
      }
      latest = await deps.store.issues.get(issueId);
      if (latest && isDone(latest.status) === sentDone) break;
    }
  } catch (err) {
    console.error(`[integrations] could not sync issue ${issueId}'s status to ${PROVIDER_NAME[sync.provider]}:`, err);
  }
}

/**
 * An item Tellfix filed moved in its tracker: move the report to the side
 * the item is on now, when its destination still syncs and the event came
 * through the connection (`from`, which also sees the destination) the item
 * was filed with. The item is read
 * from the tool rather than taken from the event, since no tool promises
 * events arrive in order or only once. The item is found by its id
 * (`externalId`, within `destinationId` when given), or by its links
 * (`externalUrls`), newest first, as it may
 * have been filed under an older one; the first that was filed counts.
 * Returns the report's status before and the report after when it moved, so
 * the caller can tell the other trackers (`pushStatusEverywhere`, syncs.ts)
 * and its `issue.status_changed` webhooks; null when nothing moved. Throws
 * when the store or the tool fails, so the route answers 500.
 */
export async function pullStatus(
  deps: Deps,
  sync: StatusSync,
  event: (
    | { externalId: string; destinationId?: string }
    | { externalUrls: readonly string[] }
    | { delivery: DeliveryRecord }
  ) & {
    from: (conn: ConnectionRecord, destination: DestinationRecord) => boolean;
    /** A scheduled check must not undo a newer report change or a sync opt-out. */
    recheck?: { done: boolean; updatedAt: number };
  },
): Promise<IssueStatusMove | null> {
  const { store } = deps;
  if (!store.integrations || !store.triage) return null;
  let delivery: DeliveryRecord | null = null;
  if ("delivery" in event) {
    delivery = event.delivery;
  } else if ("externalId" in event) {
    delivery = await store.integrations.findSentDeliveryByExternalId(
      sync.provider,
      event.externalId,
      event.destinationId,
    );
  } else {
    for (const externalUrl of new Set(event.externalUrls)) {
      delivery = await store.integrations.findSentDelivery(sync.provider, externalUrl);
      if (delivery) break;
    }
  }
  const destinationId = delivery?.destinationId;
  if (!delivery || !destinationId) return null;
  const issue = await store.issues.get(delivery.issueId);
  if (!issue) return null;
  const { recheck } = event;
  if (recheck) {
    if (isDone(issue.status) === recheck.done) return null;
    if (issue.statusChangedAt && issue.statusChangedAt.getTime() >= recheck.updatedAt) return null;
  }
  // Read for every item, even in a batch: an earlier one may have refreshed
  // the connection's tokens or had it marked, or someone turned the sync off.
  const targets = await store.integrations.deliveryTargets(issue.projectId, { includePaused: true });
  const target = syncing(sync.provider, targets, destinationId);
  if (!target || !event.from(target.connection, target.destination)) return null;
  const now = await sync.read(deps, target, delivery);
  if (!now) return null;
  if (recheck) {
    const latest = await store.integrations.deliveryTargets(issue.projectId, { includePaused: true });
    const kept = syncing(sync.provider, latest, destinationId);
    if (!kept || !event.from(kept.connection, kept.destination)) return null;
  }
  // Read again: someone may have changed the report while the tool answered.
  const current = await store.issues.get(issue.id);
  if (recheck) {
    const changedAt = current?.statusChangedAt?.getTime();
    if (changedAt !== issue.statusChangedAt?.getTime()) return null;
    // `updatedAt` moves with any edit to the item, so an item done before the
    // report was reopened stays put. A reopened item doesn't say when it was.
    if (now.done && now.at !== undefined && changedAt !== undefined && changedAt >= now.at) return null;
  }
  const patch = current && triageFor(current.status, now);
  if (!current || !patch) return null;
  const [moved] = await store.triage.apply([issue.id], patch, null);
  return moved ? { from: current.status, issue: moved } : null;
}
