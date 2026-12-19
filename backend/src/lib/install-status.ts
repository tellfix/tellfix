import type { InstallSignalOutcome, ProjectInstallStatus } from "@tellfix/shared";

import type { ProjectRecord, Store } from "../store/types.ts";

/** How long to wait before rewriting an unchanged (same origin + outcome)
 *  install signal for the same project, so high-traffic customer sites do not
 *  overload the database with writes on every page load. */
export const INSTALL_SIGNAL_THROTTLE_MS = 60_000;

const MAX_ORIGIN_LENGTH = 300;
const MAX_TRACKED_PROJECTS = 10_000;

interface LastWrite {
  origin: string | null;
  outcome: InstallSignalOutcome;
  seenAtMs: number;
}

// Per-instance write throttle cache to coalesce concurrent bursts for the same
// project before the persisted columns catch up.
const recentWrites = new Map<string, LastWrite>();

/** Normalizes a request Origin header for storage: trimmed, capped, or null when absent. */
export function normalizeSignalOrigin(header: string | undefined): string | null {
  const trimmed = header?.trim();
  if (!trimmed) return null;
  return trimmed.length > MAX_ORIGIN_LENGTH ? trimmed.slice(0, MAX_ORIGIN_LENGTH) : trimmed;
}

/** Whether a new access ping should be persisted now or skipped by the throttle.
 *  Always writes when no signal was recorded yet, or when the origin or outcome changed. */
export function shouldWriteInstallSignal(
  project: Pick<ProjectRecord, "id" | "lastInstallOrigin" | "lastInstallOutcome" | "lastInstallSeenAt">,
  origin: string | null,
  outcome: InstallSignalOutcome,
  now: Date,
  throttleMs = INSTALL_SIGNAL_THROTTLE_MS,
): boolean {
  const nowMs = now.getTime();
  const cached = recentWrites.get(project.id);
  if (cached && cached.origin === origin && cached.outcome === outcome && nowMs - cached.seenAtMs < throttleMs) {
    return false;
  }
  if (
    project.lastInstallSeenAt &&
    project.lastInstallOutcome === outcome &&
    (project.lastInstallOrigin ?? null) === origin &&
    nowMs - project.lastInstallSeenAt.getTime() < throttleMs
  ) {
    return false;
  }
  return true;
}

/** Records a widget access ping for `project` when not throttled. Never throws
 *  so a transient store error cannot break `POST /ingest/access`. */
export async function recordProjectInstallSignal(
  store: Store,
  project: ProjectRecord,
  rawOrigin: string | undefined,
  outcome: InstallSignalOutcome,
  now: Date,
  throttleMs = INSTALL_SIGNAL_THROTTLE_MS,
): Promise<boolean> {
  const origin = normalizeSignalOrigin(rawOrigin);
  if (!shouldWriteInstallSignal(project, origin, outcome, now, throttleMs)) {
    return false;
  }
  if (recentWrites.size >= MAX_TRACKED_PROJECTS && !recentWrites.has(project.id)) {
    const oldest = recentWrites.keys().next().value;
    if (oldest !== undefined) recentWrites.delete(oldest);
  }
  recentWrites.set(project.id, { origin, outcome, seenAtMs: now.getTime() });
  try {
    await store.projects.recordInstallSignal(project.id, { origin, outcome, seenAt: now });
    return true;
  } catch (err) {
    recentWrites.delete(project.id);
    console.error("[ingest] failed to record install signal:", err);
    return false;
  }
}

/** Clears the in-memory throttle cache (used by tests). */
export function resetInstallSignalThrottle(): void {
  recentWrites.clear();
}

/** Serializes a project's install verification status for `GET /api/projects/:id/install-status`. */
export function toInstallStatus(project: ProjectRecord): ProjectInstallStatus {
  const lastSignal =
    project.lastInstallSeenAt && project.lastInstallOutcome
      ? {
          origin: project.lastInstallOrigin ?? null,
          seenAt: project.lastInstallSeenAt.toISOString(),
          outcome: project.lastInstallOutcome,
        }
      : null;
  return {
    allowedOrigins: project.allowedOrigins,
    lastSignal,
  };
}
