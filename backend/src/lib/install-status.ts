import type { InstallSignal, InstallSignalOutcome, ProjectInstallStatus } from "@tellfix/shared";

import type { ProjectRecord, Store } from "../store/types.ts";

// Live install verification. As widget.js loads it asks POST /ingest/access
// whether to show; that ping is kept on the project as its latest let in, or
// its latest turned away by allowedOrigins, for the dashboard's "Verify
// install" panel. A project keeps one of each, overwritten in place, so
// nothing grows with traffic.

/** How long a project's latest ping of one outcome stands before another
 *  replaces it. Per project and outcome, whatever the origin: a sender that
 *  changes its Origin on every request still writes at most once a window. */
export const INSTALL_SIGNAL_THROTTLE_MS = 60_000;

const MAX_ORIGIN_LENGTH = 300;
const MAX_TRACKED = 10_000;

// When this instance last wrote each project's outcome: holds back a burst
// of page views that all read the project before the first write landed.
// Per instance (each Workers isolate has its own); the persisted time is the
// check every instance shares.
const recentWrites = new Map<string, number>();

/** The Origin header as kept: an http(s) origin, or null for anything else
 *  ("null" from a sandboxed frame or a file, or a value no browser sends). */
export function normalizeSignalOrigin(header: string | undefined): string | null {
  const trimmed = header?.trim();
  if (!trimmed || trimmed.length > MAX_ORIGIN_LENGTH) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    // Exactly an origin, as a browser sends it: no path, no userinfo.
    return url.origin === trimmed ? trimmed : null;
  } catch {
    return null;
  }
}

function lastAt(project: ProjectRecord, outcome: InstallSignalOutcome): Date | null | undefined {
  return outcome === "ok" ? project.installOkAt : project.installBlockedAt;
}

/** Whether a ping should be written now: not when this project's latest of
 *  the same outcome, here or in the store, is younger than `throttleMs`. */
export function shouldWriteInstallSignal(
  project: ProjectRecord,
  outcome: InstallSignalOutcome,
  now: Date,
  throttleMs = INSTALL_SIGNAL_THROTTLE_MS,
): boolean {
  const nowMs = now.getTime();
  const cached = recentWrites.get(`${project.id}:${outcome}`);
  if (cached !== undefined && nowMs - cached < throttleMs) return false;
  const stored = lastAt(project, outcome);
  return !stored || nowMs - stored.getTime() >= throttleMs;
}

/** Keeps a widget access ping for `project` unless the throttle holds it
 *  back. A ping without an Origin header (curl, a server) isn't a browser
 *  loading the widget, so it is never kept. Never throws, so a store error
 *  can't break `POST /ingest/access`. True when it wrote. */
export async function recordProjectInstallSignal(
  store: Store,
  project: ProjectRecord,
  rawOrigin: string | undefined,
  outcome: InstallSignalOutcome,
  now: Date,
  throttleMs = INSTALL_SIGNAL_THROTTLE_MS,
): Promise<boolean> {
  if (!rawOrigin?.trim()) return false;
  if (!shouldWriteInstallSignal(project, outcome, now, throttleMs)) return false;
  const key = `${project.id}:${outcome}`;
  recentWrites.delete(key);
  if (recentWrites.size >= MAX_TRACKED) {
    const oldest = recentWrites.keys().next().value;
    if (oldest !== undefined) recentWrites.delete(oldest);
  }
  recentWrites.set(key, now.getTime());
  try {
    await store.projects.recordInstallSignal(project.id, {
      origin: normalizeSignalOrigin(rawOrigin),
      outcome,
      seenAt: now,
    });
    return true;
  } catch (err) {
    recentWrites.delete(key);
    console.error("[ingest] failed to record install signal:", err);
    return false;
  }
}

/** Clears the in-memory throttle (for tests). */
export function resetInstallSignalThrottle(): void {
  recentWrites.clear();
}

function signal(origin: string | null | undefined, at: Date | null | undefined): InstallSignal | null {
  return at ? { origin: origin ?? null, seenAt: at.toISOString() } : null;
}

/** A project's install verification status, for `GET /api/projects/:id/install-status`. */
export function toInstallStatus(project: ProjectRecord): ProjectInstallStatus {
  return {
    allowedOrigins: project.allowedOrigins,
    lastOk: signal(project.installOkOrigin, project.installOkAt),
    lastBlocked: signal(project.installBlockedOrigin, project.installBlockedAt),
  };
}
