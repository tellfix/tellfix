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
    createdAt: new Date("2026-01-01T00:00:00Z"),
    ...overrides,
  };
}

describe("install-status", () => {
  beforeEach(() => {
    resetInstallSignalThrottle();
  });

  it("keeps only an http(s) origin as a browser sends it", () => {
    expect(normalizeSignalOrigin(undefined)).toBeNull();
    expect(normalizeSignalOrigin("   ")).toBeNull();
    expect(normalizeSignalOrigin("null")).toBeNull();
    expect(normalizeSignalOrigin("file://")).toBeNull();
    expect(normalizeSignalOrigin("chrome-extension://abc")).toBeNull();
    expect(normalizeSignalOrigin("https://app.example.com/path")).toBeNull();
    expect(normalizeSignalOrigin("Click here to add https://evil.test")).toBeNull();
    expect(normalizeSignalOrigin(`https://${"a".repeat(400)}.com`)).toBeNull();
    expect(normalizeSignalOrigin("  https://app.example.com  ")).toBe("https://app.example.com");
    expect(normalizeSignalOrigin("http://localhost:3000")).toBe("http://localhost:3000");
  });

  it("writes once a window per project and outcome, whatever the origin", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({ teamId: "t1", name: "Acme", key: "pk_throttle", allowedOrigins: [] });
    const spy = vi.spyOn(store.projects, "recordInstallSignal");
    const t0 = new Date("2026-07-01T10:00:00Z");
    const at = (ms: number) => new Date(t0.getTime() + ms);

    expect(await recordProjectInstallSignal(store, project, "https://app.example.com", "ok", t0)).toBe(true);
    expect(await recordProjectInstallSignal(store, project, "https://app.example.com", "ok", at(5_000))).toBe(false);
    // A new origin is no way around it: a script can send any.
    expect(await recordProjectInstallSignal(store, project, "https://x1.example.com", "ok", at(6_000))).toBe(false);
    // The other outcome has its own window.
    expect(
      await recordProjectInstallSignal(store, project, "https://x2.example.com", "origin_blocked", at(7_000)),
    ).toBe(true);
    expect(
      await recordProjectInstallSignal(store, project, "https://x3.example.com", "origin_blocked", at(8_000)),
    ).toBe(false);
    expect(spy).toHaveBeenCalledTimes(2);

    expect(
      await recordProjectInstallSignal(store, project, "https://app.example.com", "ok", at(INSTALL_SIGNAL_THROTTLE_MS)),
    ).toBe(true);
    expect(spy).toHaveBeenCalledTimes(3);

    const stored = await store.projects.get(project.id);
    expect(stored?.installOkOrigin).toBe("https://app.example.com");
    expect(stored?.installOkAt).toEqual(at(INSTALL_SIGNAL_THROTTLE_MS));
    expect(stored?.installBlockedOrigin).toBe("https://x2.example.com");
  });

  it("never keeps a ping without an Origin header", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({ teamId: "t1", name: "Acme", key: "pk_none", allowedOrigins: [] });
    const spy = vi.spyOn(store.projects, "recordInstallSignal");
    expect(await recordProjectInstallSignal(store, project, undefined, "ok", new Date())).toBe(false);
    expect(await recordProjectInstallSignal(store, project, " ", "ok", new Date())).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it("keeps a browser's ping whose origin isn't http(s) with no origin", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({ teamId: "t1", name: "Acme", key: "pk_null", allowedOrigins: [] });
    expect(await recordProjectInstallSignal(store, project, "null", "ok", new Date())).toBe(true);
    const stored = await store.projects.get(project.id);
    expect(stored?.installOkOrigin).toBeNull();
    expect(stored?.installOkAt).toBeInstanceOf(Date);
  });

  it("goes by the stored time when this instance hasn't written", () => {
    const t0 = new Date("2026-07-01T10:00:00Z");
    const project = makeProject({ installOkOrigin: "https://app.example.com", installOkAt: t0 });
    expect(shouldWriteInstallSignal(project, "ok", new Date(t0.getTime() + 10_000))).toBe(false);
    expect(shouldWriteInstallSignal(project, "origin_blocked", new Date(t0.getTime() + 10_000))).toBe(true);
    expect(shouldWriteInstallSignal(project, "ok", new Date(t0.getTime() + INSTALL_SIGNAL_THROTTLE_MS))).toBe(true);
  });

  it("forgets a failed write, so the next ping tries again", async () => {
    const store = createMemoryStore();
    const project = await store.projects.create({ teamId: "t1", name: "Acme", key: "pk_fail", allowedOrigins: [] });
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(store.projects, "recordInstallSignal").mockRejectedValueOnce(new Error("db down"));
    expect(await recordProjectInstallSignal(store, project, "https://a.test", "ok", new Date())).toBe(false);
    expect(await recordProjectInstallSignal(store, project, "https://a.test", "ok", new Date())).toBe(true);
    error.mockRestore();
  });

  it("serializes empty and populated install status", () => {
    expect(toInstallStatus(makeProject({ allowedOrigins: ["https://a.test"] }))).toEqual({
      allowedOrigins: ["https://a.test"],
      lastOk: null,
      lastBlocked: null,
    });

    const okAt = new Date("2026-07-01T11:00:00.000Z");
    const blockedAt = new Date("2026-07-01T12:00:00.000Z");
    expect(
      toInstallStatus(
        makeProject({
          allowedOrigins: ["https://a.test"],
          installOkOrigin: "https://a.test",
          installOkAt: okAt,
          installBlockedOrigin: "https://b.test",
          installBlockedAt: blockedAt,
        }),
      ),
    ).toEqual({
      allowedOrigins: ["https://a.test"],
      lastOk: { origin: "https://a.test", seenAt: "2026-07-01T11:00:00.000Z" },
      lastBlocked: { origin: "https://b.test", seenAt: "2026-07-01T12:00:00.000Z" },
    });
  });
});
