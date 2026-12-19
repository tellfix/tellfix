import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  INSTALL_SIGNAL_THROTTLE_MS,
  normalizeSignalOrigin,
  recordProjectInstallSignal,
  resetInstallSignalThrottle,
  shouldWriteInstallSignal,
  toInstallStatus,
} from "./install-status.ts";
import { createMemoryStore } from "../store/memory.ts";
import type { ProjectRecord } from "../store/types.ts";

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "p1",
    teamId: "t1",
    name: "Acme",
    key: "pk_test",
    allowedOrigins: [],
    allowedApps: [],
    sentryOrg: null,
    aiKey: null,
    lastInstallOrigin: null,
    lastInstallOutcome: null,
    lastInstallSeenAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

describe("install-status", () => {
  beforeEach(() => {
    resetInstallSignalThrottle();
  });

  it("normalizes missing, whitespace, and oversized origins", () => {
    expect(normalizeSignalOrigin(undefined)).toBeNull();
    expect(normalizeSignalOrigin("   ")).toBeNull();
    expect(normalizeSignalOrigin("  https://app.example.com  ")).toBe("https://app.example.com");
    expect(normalizeSignalOrigin(`https://${"a".repeat(400)}.com`)).toHaveLength(300);
  });

  it("throttles repeated unchanged signals within the window and writes immediately on change", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({
      teamId: "t1",
      name: "Acme",
      key: "pk_throttle",
      allowedOrigins: [],
    });
    const spy = vi.spyOn(store.projects, "recordInstallSignal");
    const t0 = new Date("2026-07-01T10:00:00Z");

    // First write always persists.
    expect(await recordProjectInstallSignal(store, project, "https://app.example.com", "ok", t0)).toBe(true);
    expect(spy).toHaveBeenCalledTimes(1);

    // Same origin + outcome within throttle window is skipped.
    const t1 = new Date(t0.getTime() + 5_000);
    expect(await recordProjectInstallSignal(store, project, "https://app.example.com", "ok", t1)).toBe(false);
    expect(spy).toHaveBeenCalledTimes(1);

    // Outcome change writes immediately.
    const t2 = new Date(t0.getTime() + 6_000);
    expect(await recordProjectInstallSignal(store, project, "https://app.example.com", "origin_blocked", t2)).toBe(true);
    expect(spy).toHaveBeenCalledTimes(2);

    // Origin change writes immediately.
    const t3 = new Date(t0.getTime() + 7_000);
    expect(await recordProjectInstallSignal(store, project, "https://staging.example.com", "origin_blocked", t3)).toBe(true);
    expect(spy).toHaveBeenCalledTimes(3);

    // After throttle window expires, same origin + outcome writes again.
    const t4 = new Date(t3.getTime() + INSTALL_SIGNAL_THROTTLE_MS + 1);
    expect(await recordProjectInstallSignal(store, project, "https://staging.example.com", "origin_blocked", t4)).toBe(true);
    expect(spy).toHaveBeenCalledTimes(4);
  });

  it("respects persisted timestamp even across a fresh in-memory cache", () => {
    const t0 = new Date("2026-07-01T10:00:00Z");
    const project = makeProject({
      lastInstallOrigin: "https://app.example.com",
      lastInstallOutcome: "ok",
      lastInstallSeenAt: t0,
    });
    expect(shouldWriteInstallSignal(project, "https://app.example.com", "ok", new Date(t0.getTime() + 10_000))).toBe(false);
    expect(
      shouldWriteInstallSignal(project, "https://app.example.com", "ok", new Date(t0.getTime() + INSTALL_SIGNAL_THROTTLE_MS)),
    ).toBe(true);
  });

  it("serializes empty and populated install status", () => {
    expect(toInstallStatus(makeProject({ allowedOrigins: ["https://a.test"] }))).toEqual({
      allowedOrigins: ["https://a.test"],
      lastSignal: null,
    });

    const seenAt = new Date("2026-07-01T12:00:00.000Z");
    expect(
      toInstallStatus(
        makeProject({
          allowedOrigins: ["https://a.test"],
          lastInstallOrigin: "https://b.test",
          lastInstallOutcome: "origin_blocked",
          lastInstallSeenAt: seenAt,
        }),
      ),
    ).toEqual({
      allowedOrigins: ["https://a.test"],
      lastSignal: {
        origin: "https://b.test",
        seenAt: "2026-07-01T12:00:00.000Z",
        outcome: "origin_blocked",
      },
    });
  });
});
