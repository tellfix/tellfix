import type { IssueStatus, WidgetTargeting } from "@tellfix/shared";
import { beforeEach, describe, expect, it } from "vitest";

import { generateProjectKey } from "../lib/projectKey.ts";
import { asSealedCredentials } from "../store/credentials.ts";
import { DELIVERY_LEASE_MS } from "../store/delivery-rules.ts";
import { TagConflictError } from "../store/tag-conflict.ts";
import type { FeatureVoteAction, IssueRecord, NewIssue, Store, StoreModule, StoreWith } from "../store/types.ts";

// What every Store must do, checked against the store itself rather than
// through HTTP: the core, and each optional module the store has. Postgres,
// Convex and the in-memory store all run it; so can yours:
//
//   import { describeStoreConformance } from "@tellfix/backend/testing";
//   describeStoreConformance("Mongo", { store: () => mongo, reset: () => mongo.drop() });
//
// The backend's integration tests (test/*.int.test.ts) remain the full
// contract for this repo's stores; this is the part a store of your own can
// run without them.

export interface ConformanceOptions {
  /** The store under test. Called while the suite is collected, to see which
   *  modules it has, and again in every test. */
  store: () => Store;
  /** Empties the store; runs before every test when given. Without it, the
   *  suite only ever reads back what each test wrote. */
  reset?: () => Promise<void>;
}

/** Registers the conformance tests for one store (vitest). */
export function describeStoreConformance(name: string, options: ConformanceOptions): void {
  const has = (...modules: StoreModule[]) => modules.every((m) => options.store()[m] !== undefined);
  const { reset } = options;

  describe(`${name} store conformance`, () => {
    if (reset) beforeEach(reset);

    describe("projects", () => projectTests(options.store));
    describe("issues", () => issueTests(options.store));
    describe.skipIf(!has("auth"))("auth", () => authTests(options.store as () => StoreWith<"auth">));
    describe.skipIf(!has("auth", "teams"))("teams", () =>
      teamTests(options.store as () => StoreWith<"auth" | "teams">),
    );
    describe.skipIf(!has("triage"))("triage", () => triageTests(options.store as () => StoreWith<"triage">));
    describe.skipIf(!has("features"))("features", () => featureTests(options.store as () => StoreWith<"features">));
    describe.skipIf(!has("integrations"))("integrations", () =>
      integrationTests(options.store as () => StoreWith<"integrations">),
    );
    describe.skipIf(!has("auth", "billing"))("billing", () =>
      billingTests(options.store as () => StoreWith<"auth" | "billing">),
    );
    describe.skipIf(!has("waitlist"))("waitlist", () => waitlistTests(options.store as () => StoreWith<"waitlist">));
    describe.skipIf(!has("auth", "tokens"))("tokens", () =>
      tokenTests(options.store as () => StoreWith<"auth" | "tokens">),
    );
    describe.skipIf(!has("reviewLinks"))("review links", () =>
      reviewLinkTests(options.store as () => StoreWith<"reviewLinks">),
    );
    describe.skipIf(!has("shares"))("shares", () => shareTests(options.store as () => StoreWith<"shares">));
    describe.skipIf(!has("rateLimits"))("rateLimits", () =>
      rateLimitTests(options.store as () => StoreWith<"rateLimits">),
    );
    describe.skipIf(!has("retention"))("retention", () =>
      retentionTests(options.store as () => StoreWith<"retention">),
    );
    describe.skipIf(!has("collaboration"))("collaboration", () =>
      collaborationTests(options.store as () => StoreWith<"collaboration">),
    );
  });
}

// --- seeds ---

const unique = () => crypto.randomUUID().slice(0, 8);

/** The value, which a step before has to have produced. */
function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("expected a value");
  return value;
}

/** Stores stamp rows with their own clock; a pause keeps "newest first" from
 *  hanging on a tie. */
const tick = () => new Promise((r) => setTimeout(r, 5));

async function newUser(store: StoreWith<"auth">, email = `u-${unique()}@conformance.test`) {
  const adapter = store.auth.adapter();
  if (!adapter.createUser) throw new Error("the auth adapter cannot create users");
  return adapter.createUser({ id: crypto.randomUUID(), email, emailVerified: null, name: "Conformance" });
}

/** A Team id a project can belong to: a real Team when the store keeps them
 *  (a database may insist), any id otherwise. */
async function newTeamId(store: Store): Promise<string> {
  if (!store.auth || !store.teams) return `team-${unique()}`;
  const owner = await newUser({ ...store, auth: store.auth });
  return (await store.teams.create({ name: "Conformance", ownerId: owner.id })).id;
}

async function newProject(store: Store, teamId?: string) {
  return store.projects.create({
    teamId: teamId ?? (await newTeamId(store)),
    name: "Conformance",
    key: generateProjectKey(),
    allowedOrigins: [],
  });
}

export function issueInput(projectId: string, over: Partial<NewIssue> = {}): NewIssue {
  return {
    id: crypto.randomUUID(),
    projectId,
    kind: "bug",
    importance: null,
    text: "broken",
    screenshotKey: `${projectId}/i/screenshot.png`,
    cropKey: null,
    videoKey: null,
    videoMime: null,
    videoTranscriptStatus: null,
    sessionKey: null,
    eventsKey: null,
    crashKey: null,
    crash: null,
    audioKey: null,
    audioMime: null,
    audioTranscriptStatus: null,
    region: { x: 1, y: 2, width: 3, height: 4 },
    metadata: {
      url: "https://app.example.com/billing",
      title: "Billing",
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 2,
      userAgent: "Conformance",
      language: "en",
      timezone: "UTC",
      consoleErrors: ["TypeError: x is undefined"],
      identity: { id: "u1", email: "ada@example.com" },
    },
    ...over,
  };
}

/** Every field present, all the way down: optional ones, and null ones too.
 *  A field added to the shared report types (Region, CapturedMetadata, ...)
 *  stops this file type-checking until `everyField` below has it, and then
 *  the round trip that stores it fails on a store that drops or refuses it. */
type Complete<T> = T extends Date | string | number | boolean
  ? T
  : T extends readonly (infer U)[]
    ? Complete<U>[]
    : T extends object
      ? { [K in keyof T]-?: Complete<NonNullable<T[K]>> }
      : T;

function everyField(projectId: string, assigneeId: string): Complete<NewIssue> {
  return {
    id: crypto.randomUUID(),
    projectId,
    createdAt: new Date("2026-03-04T05:06:07.000Z"),
    status: "closed",
    priority: "high",
    assigneeId,
    closeReason: "duplicate",
    kind: "feature",
    importance: "important",
    text: "every field",
    screenshotKey: `${projectId}/i/screenshot.png`,
    cropKey: `${projectId}/i/crop.png`,
    videoKey: `${projectId}/i/video.webm`,
    videoMime: "video/webm",
    videoTranscriptStatus: "pending",
    sessionKey: `${projectId}/i/session.json.gz`,
    eventsKey: `${projectId}/i/events.json`,
    crashKey: `${projectId}/i/crash.json`,
    crash: {
      kind: "anr",
      at: 1_500,
      reason: "Input dispatching timed out",
      exception: "ANR",
      signal: "SIGQUIT",
      appVersion: "2.1.0",
      build: "421",
      stackHead: "main\n\tat Pay.pay",
      stackLines: 40,
    },
    audioKey: `${projectId}/i/audio.webm`,
    audioMime: "audio/webm",
    audioTranscriptStatus: "failed",
    attachments: [
      {
        id: "att-1",
        key: `${projectId}/i/attachments/att-1.har`,
        filename: "checkout-error.har",
        mime: "application/json",
        sizeBytes: 1420,
      },
    ],
    region: {
      x: 1,
      y: 2,
      width: 3,
      height: 4,
      selector: "main > button",
      component: { stack: ["App", "Billing", "SaveButton"], source: { file: "src/Save.tsx", line: 12, column: 5 } },
    },
    metadata: {
      url: "https://app.example.com/billing",
      title: "Billing",
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 2,
      userAgent: "Conformance",
      language: "en",
      timezone: "UTC",
      selector: "main > button",
      component: { stack: ["App", "SaveButton"], source: { file: "src/Save.tsx", line: 12, column: 5 } },
      consoleErrors: ["TypeError: x is undefined"],
      console: [{ at: 1_700_000_000_000, level: "warn", text: "slow", repeats: 3 }],
      requests: [
        {
          at: 1_700_000_000_100,
          method: "POST",
          url: "https://api.example.com/save",
          status: 0,
          ms: 12.5,
          failed: "network",
          requestHeaders: { "content-type": "application/json", authorization: "redacted" },
          responseHeaders: { "content-type": "application/json" },
          requestBody: '{"ok":true}',
          responseBody: '{"error":"failed"}',
        },
      ],
      actions: [
        {
          at: 1_700_000_000_090,
          type: "click",
          target: "main > button",
          label: "Save",
          url: "https://app.example.com/billing",
          repeats: 2,
        },
      ],
      slowInteractions: [{ at: 1_700_000_000_200, type: "click", target: "main > button", ms: 340 }],
      identity: { id: "u1", email: "ada@example.com", name: "Ada", phone: "+1 555 0100" },
      fields: [{ label: "Plan", value: "pro", type: "text", highlight: true }],
      source: "extension",
      platform: "ios",
      app: { id: "com.example.app", name: "Example", version: "2.1.0", build: "421" },
      device: {
        model: "iPhone16,2",
        manufacturer: "Apple",
        osName: "iOS",
        osVersion: "19.1",
        orientation: "portrait",
        network: "wifi",
      },
      sdk: { name: "tellfix-ios", version: "0.3.0" },
      reviewLink: { id: "link-1", name: "Ada" },
      comment: { quote: "Save", element: 'button "Save"' },
      forAgent: true,
      sentry: {
        eventId: "0123456789abcdef0123456789abcdef",
        replayId: "fedcba9876543210fedcba9876543210",
        traceId: "00112233445566778899aabbccddeeff",
        orgId: "12",
        projectId: "34",
        host: "acme.sentry.io",
      },
    },
    importSource: "markerio",
    importId: "m-1",
  };
}

async function newIssue(store: Store, projectId: string, over: Partial<NewIssue> = {}) {
  const input = issueInput(projectId, over);
  await store.issues.create(input);
  const row = await store.issues.get(input.id);
  if (!row) throw new Error("a created issue could not be read back");
  return row;
}

// --- core ---

function projectTests(get: () => Store) {
  it("creates a project and finds it by id and by key", async () => {
    const store = get();
    const teamId = await newTeamId(store);
    const key = generateProjectKey();
    const created = await store.projects.create({ teamId, name: "Shop", key, allowedOrigins: ["https://a.test"] });
    expect(created).toMatchObject({ teamId, name: "Shop", key, allowedOrigins: ["https://a.test"], aiKey: null });
    expect(typeof created.id).toBe("string");
    expect(created.createdAt).toBeInstanceOf(Date);
    expect(await store.projects.get(created.id)).toEqual(created);
    expect(await store.projects.getByKey(key)).toEqual(created);
  });

  it("refuses a second project with the same key", async () => {
    const store = get();
    const project = await newProject(store);
    await expect(
      store.projects.create({ teamId: project.teamId, name: "Copy", key: project.key, allowedOrigins: [] }),
    ).rejects.toThrow();
    expect((await store.projects.getByKey(project.key))?.id).toBe(project.id);
  });

  it("keeps its own copy of what it is given", async () => {
    const store = get();
    const origins = ["https://a.test"];
    const project = await store.projects.create({
      teamId: await newTeamId(store),
      name: "Shop",
      key: generateProjectKey(),
      allowedOrigins: origins,
    });
    origins.push("https://evil.test");
    expect((await store.projects.get(project.id))?.allowedOrigins).toEqual(["https://a.test"]);
  });

  it("has nothing for an unknown id or key", async () => {
    const store = get();
    expect(await store.projects.get(crypto.randomUUID())).toBeNull();
    expect(await store.projects.getByKey(generateProjectKey())).toBeNull();
  });

  it("updates the name and origins it is given, and nothing else", async () => {
    const store = get();
    const project = await newProject(store);
    const renamed = await store.projects.update(project.id, { name: "Renamed" });
    expect(renamed).toEqual({ ...project, name: "Renamed" });
    const locked = await store.projects.update(project.id, { allowedOrigins: ["https://b.test"] });
    expect(locked).toEqual({ ...project, name: "Renamed", allowedOrigins: ["https://b.test"] });
    expect(await store.projects.get(project.id)).toEqual(locked);
    expect(await store.projects.update(crypto.randomUUID(), { name: "x" })).toBeNull();
  });

  it("keeps the widget's language and words, English and none unless given, and clears words again", async () => {
    const store = get();
    const project = await newProject(store);
    expect(project).toMatchObject({ widgetLocale: "en", widgetCopy: {} });
    const words = { panelTitle: "Un souci ?", confirmationMessage: "Merci !" };
    const french = await store.projects.update(project.id, { widgetLocale: "fr", widgetCopy: words });
    expect(french).toEqual({ ...project, widgetLocale: "fr", widgetCopy: words });
    expect(await store.projects.getByKey(project.key)).toEqual(french);
    // The words are replaced whole, not merged, and the language stays.
    expect(await store.projects.update(project.id, { widgetCopy: {} })).toEqual({ ...project, widgetLocale: "fr" });
  });

  it("keeps a project's apps, none unless given, and updates them alone", async () => {
    const store = get();
    const project = await newProject(store);
    expect(project.allowedApps).toEqual([]);
    const apps = ["com.acme.app", "com.acme.app.debug"];
    const withApps = await store.projects.update(project.id, { allowedApps: apps });
    expect(withApps).toEqual({ ...project, allowedApps: apps });
    expect(await store.projects.getByKey(project.key)).toEqual(withApps);

    const given = await store.projects.create({
      teamId: project.teamId,
      name: "App",
      key: generateProjectKey(),
      allowedOrigins: [],
      allowedApps: ["com.acme.app"],
    });
    expect((await store.projects.get(given.id))?.allowedApps).toEqual(["com.acme.app"]);
  });

  it("keeps a project's widget targeting, and forgets it on null", async () => {
    const store = get();
    const project = await newProject(store);
    expect(project.widgetTargeting).toBeNull();
    const widgetTargeting: WidgetTargeting = {
      includePaths: ["/app/**"],
      excludePaths: ["/app/billing"],
      devices: ["desktop"],
      segments: [{ field: "Plan", operator: "not_equals", value: "Free" }],
    };
    expect(await store.projects.update(project.id, { widgetTargeting })).toEqual({ ...project, widgetTargeting });
    expect(await store.projects.update(project.id, { name: "Renamed" })).toMatchObject({ widgetTargeting });
    expect((await store.projects.getByKey(project.key))?.widgetTargeting).toEqual(widgetTargeting);
    expect(await store.projects.update(project.id, { widgetTargeting: null })).toEqual({ ...project, name: "Renamed" });
  });

  it("keeps a sealed AI key, and forgets it on null", async () => {
    const store = get();
    const project = await newProject(store);
    const sealed = asSealedCredentials("v1.iv.sealed-ai-key");
    expect(await store.projects.update(project.id, { aiKey: sealed })).toEqual({ ...project, aiKey: sealed });
    expect(await store.projects.update(project.id, { name: "Renamed" })).toMatchObject({ aiKey: sealed });
    expect((await store.projects.getByKey(project.key))?.aiKey).toBe(sealed);
    expect(await store.projects.update(project.id, { aiKey: null })).toMatchObject({ name: "Renamed", aiKey: null });
  });

  it("starts with the fixed notice off and no message, and keeps them as set", async () => {
    const store = get();
    const project = await newProject(store);
    expect(project).toMatchObject({ showFixedNotice: false, resolutionMessage: null });
    const set = await store.projects.update(project.id, { showFixedNotice: true, resolutionMessage: "Fixed, thanks!" });
    expect(set).toEqual({ ...project, showFixedNotice: true, resolutionMessage: "Fixed, thanks!" });
    expect(await store.projects.update(project.id, { name: "Renamed" })).toMatchObject({
      showFixedNotice: true,
      resolutionMessage: "Fixed, thanks!",
    });
    expect(await store.projects.update(project.id, { resolutionMessage: null })).toMatchObject({
      showFixedNotice: true,
      resolutionMessage: null,
    });
  });

  it("lists a set of Teams' projects newest first, with their counts", async () => {
    const store = get();
    const [teamA, teamB, teamC] = [await newTeamId(store), await newTeamId(store), await newTeamId(store)];
    const older = await newProject(store, teamA);
    await tick();
    const newer = await newProject(store, teamB);
    await newProject(store, teamC);
    await newIssue(store, newer.id);
    await newIssue(store, newer.id, { kind: "feature", importance: "important", screenshotKey: null });

    const rows = await store.projects.listForTeams([teamA, teamB]);
    expect(rows.map((r) => r.id)).toEqual([newer.id, older.id]);
    expect(rows[0]).toMatchObject({ ...newer, issueCount: 2, featureRequestCount: 1 });
    expect(rows[1]).toMatchObject({ issueCount: 0, featureRequestCount: 0 });
    expect(await store.projects.listForTeams([])).toEqual([]);
  });

  it("batches unsubscribe lookups case-insensitively, scoped per project, and across chunks", async () => {
    const store = get();
    const projectA = await newProject(store);
    const projectB = await newProject(store);

    expect(await store.projects.listUnsubscribedEmails(projectA.id, [])).toEqual(new Set());

    await store.projects.unsubscribeEmail(projectA.id, "  Alice@Example.com ");
    await store.projects.unsubscribeEmail(projectA.id, "bob@example.com");
    await store.projects.unsubscribeEmail(projectB.id, "carol@example.com");

    const found = await store.projects.listUnsubscribedEmails(projectA.id, [
      "ALICE@example.com",
      " alice@example.com ",
      "carol@example.com",
      "dave@example.com",
    ]);
    expect(found).toEqual(new Set(["alice@example.com"]));

    // Crosses the 500-address chunk boundary in Postgres and Convex stores.
    const bulk = Array.from({ length: 520 }, (_, i) => `user${i}@example.com`);
    await store.projects.unsubscribeEmail(projectA.id, "user515@example.com");
    const bulkFound = await store.projects.listUnsubscribedEmails(projectA.id, [
      "  USER515@EXAMPLE.COM  ",
      ...bulk,
      "BOB@EXAMPLE.COM",
    ]);
    expect(bulkFound).toEqual(new Set(["bob@example.com", "user515@example.com"]));
  });

  it("deletes a project with its issues", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);
    await store.projects.delete(project.id);
    expect(await store.projects.get(project.id)).toBeNull();
    expect(await store.projects.getByKey(project.key)).toBeNull();
    expect(await store.issues.get(issue.id)).toBeNull();
  });
}

function issueTests(get: () => Store) {
  it("applies the inclusive history boundary before paging, search, projections and totals", async () => {
    const store = get();
    const project = await newProject(store);
    const since = Date.UTC(2024, 1, 29);
    const old = await newIssue(store, project.id, {
      createdAt: new Date(since - 1),
      text: "matching old",
      kind: "feature",
    });
    const current = await newIssue(store, project.id, { createdAt: new Date(since), text: "matching visible" });
    const filter = { since, q: "matching" };
    expect((await store.issues.listForProject(project.id, filter)).map((i) => i.id)).toEqual([current.id]);
    expect(await store.issues.listForProject(project.id, { since, after: current })).toEqual([]);
    expect(await store.issues.listForProject(project.id, { since, after: old })).toEqual([]);
    expect((await store.issues.listSummariesForProject(project.id, { since })).map((i) => i.id)).toEqual([current.id]);
    expect((await store.issues.listExportRows(project.id, { since })).map((i) => i.id)).toEqual([current.id]);
    expect((await store.issues.listSimilarityCandidates(project.id, { since })).map((i) => i.id)).toEqual([current.id]);
    expect(await store.issues.countForProject(project.id, filter)).toBe(1);
    expect((await store.issues.countByStatus(project.id, { since })).new).toBe(1);
    expect(await store.projects.listForTeams([project.teamId], new Map([[project.teamId, since]]))).toMatchObject([
      { issueCount: 1, featureRequestCount: 0 },
    ]);
    expect(await store.issues.countForProject(project.id)).toBe(2);
  });

  it("preserves a hidden footer separately from the default and custom text", async () => {
    const store = get();
    const project = await newProject(store);
    for (const widgetBrand of ["Acme", "", null]) {
      await store.projects.update(project.id, { widgetBrand });
      expect((await store.projects.getByKey(project.key))?.widgetBrand).toBe(widgetBrand);
    }
  });

  it("keeps the widget's visual branding, and clears it", async () => {
    const store = get();
    const project = await newProject(store);
    const unset = {
      widgetColor: null,
      widgetLauncherStyle: "circle",
      widgetLauncherLabel: null,
      widgetLogoKey: null,
    } as const;
    expect(await store.projects.getByKey(project.key)).toMatchObject(unset);
    const branding = {
      widgetColor: "#4F46E5",
      widgetLauncherStyle: "pill",
      widgetLauncherLabel: "Report a bug",
      widgetLogoKey: `${project.id}/brand/logo.png`,
    } as const;
    await store.projects.update(project.id, branding);
    await store.projects.update(project.id, { name: "Renamed" });
    expect(await store.projects.getByKey(project.key)).toMatchObject(branding);
    await store.projects.update(project.id, unset);
    expect(await store.projects.getByKey(project.key)).toMatchObject(unset);
  });

  it("reserves a reporter's resolution emails together and only releases the winning claim", async () => {
    const store = get();
    const project = await newProject(store);
    const a = await newIssue(store, project.id);
    const b = await newIssue(store, project.id);
    const c = await newIssue(store, project.id);
    const first = new Date(1000);
    const second = new Date(2000);
    const [one, two] = await Promise.all([
      store.issues.claimResolutionEmail([a.id, b.id], first),
      store.issues.claimResolutionEmail([b.id, a.id], second),
    ]);
    expect(one).not.toBe(two);
    const ids = [a.id, b.id];
    await store.issues.releaseResolutionEmail(ids, one ? second : first);
    expect(await store.issues.claimResolutionEmail([b.id, c.id], second)).toBe(false);
    expect((await store.issues.get(c.id))?.resolutionEmailSentAt).toBeNull();
    await store.issues.releaseResolutionEmail(ids, one ? first : second);
    expect(await store.issues.claimResolutionEmail(ids, second)).toBe(true);
  });

  it("stores an issue under the id the caller picks, exactly as given", async () => {
    const store = get();
    const project = await newProject(store);
    const input = issueInput(project.id, {
      audioKey: "a.webm",
      audioMime: "audio/webm",
      audioTranscriptStatus: "pending",
    });
    await store.issues.create(input);
    const row = await store.issues.get(input.id);
    const { createdAt: _createdAt, ...given } = input;
    expect(row).toMatchObject(given);
    expect(row?.createdAt).toBeInstanceOf(Date);
  });

  it("starts every issue untriaged, unsorted and untranscribed", async () => {
    const store = get();
    const project = await newProject(store);
    const row = await newIssue(store, project.id);
    expect(row).toMatchObject({
      status: "new",
      priority: "none",
      closeReason: null,
      statusChangedAt: null,
      duplicateOf: null,
      embedding: null,
      featureId: null,
      audioTranscript: null,
      videoTranscript: null,
    });
  });

  it("keeps an app's steps and crash, and reads an issue given neither as having none", async () => {
    const store = get();
    const project = await newProject(store);
    const crash = {
      kind: "anr" as const,
      at: 60_000,
      reason: "REASON_ANR",
      appVersion: "2.3.0",
      build: "45",
      stackHead: '"main" prio=5 tid=1 Blocked',
      stackLines: 400,
    };
    const row = await newIssue(store, project.id, {
      screenshotKey: null,
      eventsKey: `${project.id}/i/events.json`,
      crashKey: `${project.id}/i/crash.json`,
      crash,
    });
    expect(row).toMatchObject({
      eventsKey: `${project.id}/i/events.json`,
      crashKey: `${project.id}/i/crash.json`,
      crash,
    });

    const { eventsKey: _e, crashKey: _c, crash: _crash, ...older } = issueInput(project.id);
    await store.issues.create(older);
    expect(await store.issues.get(older.id)).toMatchObject({ eventsKey: null, crashKey: null, crash: null });
  });

  it("keeps a feature request's importance", async () => {
    const store = get();
    const project = await newProject(store);
    const row = await newIssue(store, project.id, { kind: "feature", importance: "critical", screenshotKey: null });
    expect(row).toMatchObject({ kind: "feature", importance: "critical", screenshotKey: null });
  });

  it("keeps every field of a report, optional ones included, and gives them back as given", async () => {
    const store = get();
    const project = await newProject(store);
    const assigneeId = store.auth ? (await newUser({ ...store, auth: store.auth })).id : `user-${unique()}`;
    const input = everyField(project.id, assigneeId);
    await store.issues.create(input);
    const row = must(await store.issues.get(input.id));
    const { createdAt, ...given } = input;
    expect(row).toMatchObject(given);
    expect(row.createdAt.toISOString()).toBe(createdAt.toISOString());
    // whole, so nothing extra comes back either
    expect(row.region).toEqual(input.region);
    expect(row.metadata).toEqual(input.metadata);
    expect((await store.issues.listForProject(project.id))[0]).toEqual(row);
  });

  it("keeps an imported issue's createdAt", async () => {
    const store = get();
    const project = await newProject(store);
    const at = new Date("2026-01-02T03:04:05.000Z");
    expect((await newIssue(store, project.id, { createdAt: at })).createdAt.toISOString()).toBe(at.toISOString());
  });

  it("lists a project's issues newest first, and only its own", async () => {
    const store = get();
    const project = await newProject(store);
    const other = await newProject(store);
    const old = await newIssue(store, project.id, { createdAt: new Date("2026-01-01T00:00:00Z") });
    const recent = await newIssue(store, project.id, { createdAt: new Date("2026-03-01T00:00:00Z") });
    const middle = await newIssue(store, project.id, { createdAt: new Date("2026-02-01T00:00:00Z") });
    await newIssue(store, other.id);
    const rows = await store.issues.listForProject(project.id);
    expect(rows.map((r) => r.id)).toEqual([recent.id, middle.id, old.id]);
    expect(rows[0]).toEqual(recent);
  });

  it("lists and counts only a project's issues that match a filter, newest first", async () => {
    const store = get();
    const project = await newProject(store);
    const other = await newProject(store);
    const at = (day: number) => new Date(Date.UTC(2026, 0, day));
    const bug = await newIssue(store, project.id, { createdAt: at(1), text: "Checkout button broken" });
    const feature = await newIssue(store, project.id, {
      createdAt: at(2),
      kind: "feature",
      importance: "nice",
      text: "Dark mode please",
    });
    const spoken = await newIssue(store, project.id, {
      createdAt: at(3),
      text: null,
      audioTranscriptStatus: "pending",
    });
    await store.issues.setTranscript(spoken.id, "audio", { status: "done", text: "the CHECKOUT page froze" });
    const byPage = await newIssue(store, project.id, {
      createdAt: at(4),
      text: "it froze",
      metadata: { ...issueInput(project.id).metadata, url: "https://shop.test/checkout", consoleErrors: [] },
    });
    await newIssue(store, other.id, { text: "Checkout button broken" });
    const ids = async (filter: Parameters<Store["issues"]["listForProject"]>[1]) =>
      (await store.issues.listForProject(project.id, filter)).map((r) => r.id);
    const count = (filter: Parameters<Store["issues"]["countForProject"]>[1]) =>
      store.issues.countForProject(project.id, filter);

    expect(await ids({})).toEqual([byPage.id, spoken.id, feature.id, bug.id]);
    expect(await count({})).toBe(4);
    expect(await ids({ kind: "feature" })).toEqual([feature.id]);
    expect(await count({ kind: "bug" })).toBe(3);
    expect(await ids({ status: ["new"] })).toHaveLength(4);
    expect(await ids({ status: [] })).toHaveLength(4);
    expect(await count({ status: ["closed", "resolved"] })).toBe(0);
    // every word, in any case, in what was typed or said or the page
    expect(await ids({ q: "checkout" })).toEqual([byPage.id, spoken.id, bug.id]);
    expect(await count({ q: "  Checkout   BROKEN " })).toBe(1);
    expect(await ids({ q: "froze checkout" })).toEqual([byPage.id, spoken.id]);
    expect(await ids({ q: "ada@example.com typeerror" })).toEqual([spoken.id, feature.id, bug.id]);
    expect(await ids({ q: "checkout dark" })).toEqual([]);
    // a word's % or _ is only itself
    expect(await ids({ q: "%" })).toEqual([]);
    expect(await ids({ q: "check\0out" })).toEqual([]);
    expect(await ids({ q: "   " })).toHaveLength(4);
    expect(await ids({ q: "checkout", kind: "bug", limit: 2 })).toEqual([byPage.id, spoken.id]);
    expect(await count({ q: "checkout", kind: "bug" })).toBe(3);
  });

  it("counts the project's issues in each status, with the list's filters, in one read", async () => {
    const store = get();
    const project = await newProject(store);
    const other = await newProject(store);
    await newIssue(store, project.id, { text: "checkout broken" });
    await newIssue(store, project.id, { text: "checkout slow" });
    await newIssue(store, project.id, { text: "idea", kind: "feature", importance: "nice" });
    await newIssue(store, other.id, { text: "checkout elsewhere" });
    const none = { new: 0, open: 0, in_progress: 0, resolved: 0, closed: 0 };

    // every status listed, those with none at 0
    expect(await store.issues.countByStatus(project.id)).toEqual({ ...none, new: 3 });
    expect(await store.issues.countByStatus(project.id, { kind: "bug" })).toEqual({ ...none, new: 2 });
    expect(await store.issues.countByStatus(project.id, { q: "CHECKOUT slow" })).toEqual({ ...none, new: 1 });
    expect(await store.issues.countByStatus(project.id, { status: ["resolved"] })).toEqual(none);
    expect(await store.issues.countByStatus(crypto.randomUUID())).toEqual(none);
  });

  it("computes project analytics rollups identically across stores and respects retention clamping", async () => {
    const store = get();
    const project = await newProject(store);
    const other = await newProject(store);
    const now = new Date("2026-06-15T12:00:00.000Z");
    const baseMeta = issueInput(project.id).metadata;

    // Two current-window issues (within 7d of 2026-06-15) and one prior-window issue.
    const bug = await newIssue(store, project.id, {
      createdAt: new Date("2026-06-13T08:00:00.000Z"),
      status: "open",
      priority: "urgent",
      kind: "bug",
      metadata: {
        ...baseMeta,
        url: "https://app.example.com/checkout?token=secret#step1",
        platform: "web",
        source: "extension",
      },
    });
    const feature = await newIssue(store, project.id, {
      createdAt: new Date("2026-06-14T10:00:00.000Z"),
      status: "new",
      priority: "high",
      kind: "feature",
      importance: "nice",
      metadata: {
        ...baseMeta,
        url: "https://app.example.com/checkout/?utm=abc",
        platform: "ios",
      },
    });
    await newIssue(store, project.id, {
      createdAt: new Date("2026-06-05T10:00:00.000Z"),
      status: "open",
      priority: "low",
      kind: "bug",
      metadata: { ...baseMeta, url: "https://app.example.com/login" },
    });
    // Noise in another project must never bleed in.
    await newIssue(store, other.id, {
      createdAt: new Date("2026-06-14T10:00:00.000Z"),
      priority: "urgent",
      metadata: { ...baseMeta, url: "https://other.example.com/secret" },
    });

    const tag = store.collaboration
      ? await store.collaboration.createTag({
          projectId: project.id,
          name: "Checkout",
          slug: "checkout",
          description: null,
        })
      : null;
    if (tag && store.collaboration) {
      await store.collaboration.setIssueTags(bug.id, [tag.id], null);
      await store.collaboration.setIssueTags(feature.id, [tag.id], null);
    }

    const all = await store.issues.getAnalytics(project.id, { range: "7d", now });
    expect(all.range).toBe("7d");
    expect(all.kind).toBeNull();
    expect(all.granularity).toBe("day");
    expect(all.clampedByRetention).toBe(false);
    expect(all.kpis.totalFeedback).toEqual({ value: 2, previous: 1, deltaPct: 100 });
    expect(all.kpis.requiringAction).toEqual({ value: 2, previous: 1, deltaPct: 100 });
    expect(all.kpis.medianResolutionMs).toEqual({ value: null, previous: null, deltaPct: null });
    expect(all.kpis.resolutionRate).toEqual({ value: 0, previous: 0, deltaPct: null });
    expect(all.series).toHaveLength(7);
    expect(all.series.reduce((sum, p) => sum + p.created, 0)).toBe(2);
    expect(all.breakdowns.byStatus).toEqual([
      { status: "new", count: 1 },
      { status: "open", count: 1 },
      { status: "in_progress", count: 0 },
      { status: "resolved", count: 0 },
      { status: "closed", count: 0 },
    ]);
    expect(all.breakdowns.byPriority).toEqual([
      { priority: "urgent", count: 1 },
      { priority: "high", count: 1 },
      { priority: "medium", count: 0 },
      { priority: "low", count: 0 },
      { priority: "none", count: 0 },
    ]);
    expect(all.breakdowns.byKind).toEqual([
      { kind: "bug", count: 1 },
      { kind: "feature", count: 1 },
    ]);
    expect(all.breakdowns.topPages).toEqual([{ path: "https://app.example.com/checkout", count: 2 }]);
    expect(all.breakdowns.byPlatform).toEqual([
      { platform: "ios", source: "widget", count: 1 },
      { platform: "web", source: "extension", count: 1 },
    ]);
    if (tag) {
      expect(all.breakdowns.byTag).toEqual([{ tagId: tag.id, name: "Checkout", slug: "checkout", count: 2 }]);
    }

    // Kind filter
    const bugsOnly = await store.issues.getAnalytics(project.id, { range: "7d", kind: "bug", now });
    expect(bugsOnly.kind).toBe("bug");
    expect(bugsOnly.kpis.totalFeedback.value).toBe(1);
    expect(bugsOnly.breakdowns.byKind).toEqual([
      { kind: "bug", count: 1 },
      { kind: "feature", count: 0 },
    ]);

    // Retention clamping: since = 2026-06-14T00:00:00.000Z excludes the June 13 bug and previous window
    const clamped = await store.issues.getAnalytics(project.id, {
      range: "12m",
      since: Date.parse("2026-06-14T00:00:00.000Z"),
      now,
    });
    expect(clamped.clampedByRetention).toBe(true);
    expect(clamped.windowStart).toBe("2026-06-14T00:00:00.000Z");
    expect(clamped.kpis.totalFeedback).toEqual({ value: 1, previous: 0, deltaPct: null });

    // History that reaches only part of the previous period gives nothing to compare with
    const partly = await store.issues.getAnalytics(project.id, {
      range: "7d",
      since: Date.parse("2026-06-05T00:00:00.000Z"),
      now,
    });
    expect(partly.clampedByRetention).toBe(false);
    expect(partly.kpis.totalFeedback).toEqual({ value: 2, previous: 0, deltaPct: null });
  });

  it("counts every report once when an import gives hundreds the same time", async () => {
    const store = get();
    const project = await newProject(store);
    const createdAt = new Date("2026-06-13T00:00:00.000Z");
    // more than one Convex page (256)
    for (let i = 0; i < 300; i++) await newIssue(store, project.id, { createdAt });
    const { kpis } = await store.issues.getAnalytics(project.id, {
      range: "7d",
      now: new Date("2026-06-15T12:00:00.000Z"),
    });
    expect(kpis.totalFeedback.value).toBe(300);
  });

  it("searches the reporter's phone, the host's fields, a crash and the app's name", async () => {
    const store = get();
    const project = await newProject(store);
    const base = issueInput(project.id).metadata;
    const at = (day: number) => new Date(`2026-05-0${day}T00:00:00Z`);
    const withFields = await newIssue(store, project.id, {
      createdAt: at(1),
      metadata: {
        ...base,
        identity: { ...base.identity, phone: "+1 555 201 8842" },
        fields: [{ label: "Clinic", value: "Acme Vet" }],
      },
    });
    const crashed = await newIssue(store, project.id, {
      createdAt: at(2),
      text: null,
      crash: {
        kind: "crash",
        at: 1000,
        reason: "REASON_CRASH",
        exception: "java.lang.IllegalStateException",
        signal: "SIGABRT",
        appVersion: "2.3.0",
        build: "45",
        stackHead: "at Main",
        stackLines: 1,
      },
      metadata: { ...base, app: { id: "com.acme.shop", name: "Acme Shop", version: "2.3.0", build: "45" } },
    });
    const ids = async (q: string) => (await store.issues.listForProject(project.id, { q })).map((r) => r.id);

    expect(await ids("201 8842")).toEqual([withFields.id]);
    expect(await ids("ACME VET")).toEqual([withFields.id]);
    // a field's label is not what was entered
    expect(await ids("clinic")).toEqual([]);
    expect(await ids("IllegalStateException sigabrt")).toEqual([crashed.id]);
    expect(await ids("reason_crash")).toEqual([crashed.id]);
    expect(await ids("acme shop")).toEqual([crashed.id]);
    expect(await store.issues.countForProject(project.id, { q: "acme" })).toBe(2);
  });

  it("lists only the issues sent to an agent, with forAgent", async () => {
    const store = get();
    const project = await newProject(store);
    const base = issueInput(project.id).metadata;
    const at = (day: number) => new Date(`2026-04-0${day}T00:00:00Z`);
    const comment = { quote: "Buy nwo", element: 'button "Buy nwo"' };
    const sent = await newIssue(store, project.id, {
      createdAt: at(1),
      metadata: { ...base, selector: "button#buy", comment, forAgent: true },
    });
    const kept = await newIssue(store, project.id, { createdAt: at(2), metadata: { ...base, comment } });
    const plain = await newIssue(store, project.id, { createdAt: at(3) });
    const ids = async (forAgent?: boolean) =>
      (await store.issues.listForProject(project.id, { forAgent })).map((r) => r.id);

    expect(await ids(true)).toEqual([sent.id]);
    expect(await store.issues.countForProject(project.id, { forAgent: true, kind: "bug" })).toBe(1);
    expect(await ids(false)).toEqual([plain.id, kept.id, sent.id]);
    expect(await ids()).toEqual([plain.id, kept.id, sent.id]);
    // the comment is kept as sent
    expect((await store.issues.get(sent.id))?.metadata).toMatchObject({ comment, forAgent: true });
  });

  it("finds words in any case outside ASCII too", async () => {
    const store = get();
    const project = await newProject(store);
    const screen = await newIssue(store, project.id, { text: "ÉCRAN NOIR à İstanbul" });
    await newIssue(store, project.id, { text: "écrit" });
    const ids = async (q: string) => (await store.issues.listForProject(project.id, { q })).map((r) => r.id);
    expect(await ids("écran")).toEqual([screen.id]);
    expect(await ids("Écran noir")).toEqual([screen.id]);
    // folded the same way on both sides, though İ lowers to two characters in JS
    expect(await ids("İstanbul")).toEqual([screen.id]);
    expect(await store.issues.countForProject(project.id, { q: "ÉCR" })).toBe(2);
  });

  it("matches a search of many words, repeated or not", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id, { text: "a b c checkout" });
    const many = Array.from({ length: 200 }, (_, i) => "abc"[i % 3]).join(" ");
    expect((await store.issues.listForProject(project.id, { q: `${many} checkout` })).map((r) => r.id)).toEqual([
      issue.id,
    ]);
    expect(await store.issues.countForProject(project.id, { q: `${many} nowhere-found` })).toBe(0);
  });

  it("orders issues created at once by id, the higher first", async () => {
    const store = get();
    const project = await newProject(store);
    const createdAt = new Date("2026-01-01T00:00:00Z");
    const created = [];
    for (let i = 0; i < 5; i++) created.push(await newIssue(store, project.id, { createdAt }));
    const byId = created.map((r) => r.id).sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
    expect((await store.issues.listForProject(project.id)).map((r) => r.id)).toEqual(byId);
    expect((await store.issues.listForProject(project.id, { limit: 2 })).map((r) => r.id)).toEqual(byId.slice(0, 2));
  });

  it("stops a project's list at the limit", async () => {
    const store = get();
    const project = await newProject(store);
    await newIssue(store, project.id, { createdAt: new Date("2026-01-01T00:00:00Z") });
    const recent = await newIssue(store, project.id, { createdAt: new Date("2026-03-01T00:00:00Z") });
    const middle = await newIssue(store, project.id, { createdAt: new Date("2026-02-01T00:00:00Z") });
    const list = (limit: number) => store.issues.listForProject(project.id, { limit });
    expect((await list(2)).map((r) => r.id)).toEqual([recent.id, middle.id]);
    expect(await list(1)).toEqual([recent]);
    expect(await list(5)).toHaveLength(3);
    expect(await store.issues.countForProject(crypto.randomUUID())).toBe(0);
  });

  it("pages a project's list after a given issue, filtered or not", async () => {
    const store = get();
    const project = await newProject(store);
    const other = await newProject(store);
    const at = (day: number) => new Date(Date.UTC(2026, 0, day));
    const old = await newIssue(store, project.id, { createdAt: at(1) });
    const feature = await newIssue(store, project.id, { createdAt: at(2), kind: "feature", importance: "nice" });
    const middle = await newIssue(store, project.id, { createdAt: at(3) });
    const recent = await newIssue(store, project.id, { createdAt: at(4) });
    await newIssue(store, other.id, { createdAt: at(2) });
    const ids = async (page: Parameters<Store["issues"]["listForProject"]>[1]) =>
      (await store.issues.listForProject(project.id, page)).map((r) => r.id);

    expect(await ids({ after: recent, limit: 2 })).toEqual([middle.id, feature.id]);
    expect(await ids({ after: feature })).toEqual([old.id]);
    expect(await ids({ after: old })).toEqual([]);
    expect(await ids({ after: recent, kind: "bug" })).toEqual([middle.id, old.id]);
    // an issue that is gone still places the page, by its time
    expect(await ids({ after: { createdAt: new Date(Date.UTC(2026, 0, 2, 12)), id: crypto.randomUUID() } })).toEqual([
      feature.id,
      old.id,
    ]);
  });

  it("pages through issues created at once, or at times the store keeps finer than a Date", async () => {
    const store = get();
    const project = await newProject(store);
    const createdAt = new Date("2026-01-01T00:00:00Z");
    const created = [];
    for (let i = 0; i < 3; i++) created.push((await newIssue(store, project.id, { createdAt })).id);
    // created now, as reports are: Postgres keeps their microseconds
    for (let i = 0; i < 3; i++) created.push((await newIssue(store, project.id)).id);
    const seen: string[] = [];
    let page = await store.issues.listForProject(project.id, { limit: 1 });
    while (page.length > 0) {
      seen.push(...page.map((r) => r.id));
      page = await store.issues.listForProject(project.id, { limit: 1, after: page.at(-1) });
    }
    expect(seen).toEqual((await store.issues.listForProject(project.id)).map((r) => r.id));
    expect([...seen].sort()).toEqual([...created].sort());
  });

  it("filters by priority and content filter across list, summary, and count queries", async () => {
    const store = get();
    const project = await newProject(store);
    const baseMeta = {
      url: "https://app.example.com/app",
      title: "App",
      viewport: { width: 1280, height: 800 },
      devicePixelRatio: 2,
      userAgent: "Conformance",
      language: "en",
      timezone: "UTC",
      consoleErrors: [] as string[],
    };
    const urgentReplay = await newIssue(store, project.id, {
      priority: "urgent",
      sessionKey: `${project.id}/r/session.json.gz`,
      metadata: baseMeta,
    });
    const highVideo = await newIssue(store, project.id, {
      priority: "high",
      videoKey: `${project.id}/v/video.webm`,
      videoMime: "video/webm",
      metadata: baseMeta,
    });
    const mediumErrors = await newIssue(store, project.id, {
      priority: "medium",
      metadata: { ...baseMeta, consoleErrors: ["TypeError: boom"] },
    });
    const lowCrash = await newIssue(store, project.id, {
      priority: "low",
      crashKey: `${project.id}/c/crash.json`,
      crash: {
        kind: "anr",
        at: 1000,
        reason: "Blocked",
        appVersion: "1.0.0",
        build: "1",
        stackHead: "main",
        stackLines: 10,
      },
      metadata: baseMeta,
    });
    const nonePlain = await newIssue(store, project.id, {
      priority: "none",
      metadata: baseMeta,
    });

    const check = async (filter: Parameters<Store["issues"]["listForProject"]>[1], expectedIds: string[]) => {
      const full = await store.issues.listForProject(project.id, filter);
      const summaries = await store.issues.listSummariesForProject(project.id, filter);
      const exportRows = await store.issues.listExportRows(project.id, filter);
      const count = await store.issues.countForProject(project.id, filter);
      expect(full.map((r) => r.id)).toEqual(expectedIds);
      expect(summaries.map((r) => r.id)).toEqual(expectedIds);
      expect(exportRows.map((r) => r.id)).toEqual(expectedIds);
      expect(count).toBe(expectedIds.length);
    };

    await check({ priority: ["urgent"] }, [urgentReplay.id]);
    await check({ priority: ["high"] }, [highVideo.id]);
    await check({ priority: ["medium"] }, [mediumErrors.id]);
    await check({ priority: ["low"] }, [lowCrash.id]);
    await check({ priority: ["none"] }, [nonePlain.id]);
    await check({ filter: "replay" }, [urgentReplay.id]);
    await check({ filter: "video" }, [highVideo.id]);
    await check({ filter: "errors" }, [mediumErrors.id]);
    await check({ filter: "crash" }, [lowCrash.id]);
    await check({ priority: ["urgent"], filter: "replay" }, [urgentReplay.id]);
    await check({ priority: ["urgent"], filter: "video" }, []);
  });

  it("sorts by priority rank then newest first and keyset-pages cleanly across duplicate timestamps", async () => {
    const store = get();
    const project = await newProject(store);
    const sameTime = new Date("2026-02-01T12:00:00.000Z");
    const olderTime = new Date("2026-01-01T12:00:00.000Z");

    const noneNew = await newIssue(store, project.id, { priority: "none", createdAt: sameTime });
    const lowOld = await newIssue(store, project.id, { priority: "low", createdAt: olderTime });
    const medium = await newIssue(store, project.id, { priority: "medium", createdAt: sameTime });
    const highOld = await newIssue(store, project.id, { priority: "high", createdAt: olderTime });
    const highTieA = await newIssue(store, project.id, { priority: "high", createdAt: sameTime });
    const highTieB = await newIssue(store, project.id, { priority: "high", createdAt: sameTime });
    const urgent = await newIssue(store, project.id, { priority: "urgent", createdAt: olderTime });

    const all = await store.issues.listForProject(project.id, { sort: "priority" });
    const expectedHighTies = [highTieA.id, highTieB.id].sort((a, b) => (a < b ? 1 : -1));
    const expectedOrder = [urgent.id, ...expectedHighTies, highOld.id, medium.id, lowOld.id, noneNew.id];
    expect(all.map((r) => r.id)).toEqual(expectedOrder);

    // Keyset-page 2 at a time for both listForProject and listSummariesForProject
    const pagedFull: string[] = [];
    let page = await store.issues.listForProject(project.id, { sort: "priority", limit: 2 });
    while (page.length > 0) {
      pagedFull.push(...page.map((r) => r.id));
      const last = page.at(-1);
      page = last ? await store.issues.listForProject(project.id, { sort: "priority", limit: 2, after: last }) : [];
    }
    expect(pagedFull).toEqual(expectedOrder);

    const pagedSummaries: string[] = [];
    let sPage = await store.issues.listSummariesForProject(project.id, { sort: "priority", limit: 2 });
    while (sPage.length > 0) {
      pagedSummaries.push(...sPage.map((r) => r.id));
      const last = sPage.at(-1);
      sPage = last
        ? await store.issues.listSummariesForProject(project.id, { sort: "priority", limit: 2, after: last })
        : [];
    }
    expect(pagedSummaries).toEqual(expectedOrder);

    const pagedExport: string[] = [];
    let ePage = await store.issues.listExportRows(project.id, { sort: "priority", limit: 2 });
    while (ePage.length > 0) {
      pagedExport.push(...ePage.map((r) => r.id));
      const last = ePage.at(-1);
      ePage = last ? await store.issues.listExportRows(project.id, { sort: "priority", limit: 2, after: last }) : [];
    }
    expect(pagedExport).toEqual(expectedOrder);
  });

  it("projects lean summaries with consoleErrorCount and attachment flags", async () => {
    const store = get();
    const project = await newProject(store);
    const full = await newIssue(store, project.id, {
      text: "Checkout fails",
      screenshotKey: "p/i/screenshot.png",
      cropKey: "p/i/crop.png",
      videoKey: "p/i/video.webm",
      videoMime: "video/webm",
      sessionKey: "p/i/session.json.gz",
      audioKey: "p/i/audio.webm",
      audioMime: "audio/webm",
      region: { x: 1, y: 2, width: 30, height: 40, selector: "button.pay" },
      metadata: {
        url: "https://app.example.com/checkout",
        title: "Checkout",
        viewport: { width: 1280, height: 720 },
        devicePixelRatio: 2,
        userAgent: "TestAgent",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: ["TypeError: boom", "ReferenceError: nope"],
        console: [{ at: 1, level: "error", text: "huge log" }],
        requests: [{ at: 1, method: "POST", url: "https://api.example.com/pay", status: 500 }],
        identity: { name: "Ada", email: "ada@example.com" },
        fields: [{ label: "Clinic", value: "North" }],
        forAgent: true,
      },
    });
    await store.issues.setTranscript(full.id, "audio", { status: "done", text: "voice transcript" });
    await store.issues.setTranscript(full.id, "video", { status: "done", text: "video transcript" });

    const [summary] = await store.issues.listSummariesForProject(project.id, { limit: 10 });
    expect(summary).toBeDefined();
    expect(summary?.id).toBe(full.id);
    expect(summary?.consoleErrorCount).toBe(2);
    expect(summary?.hasSession).toBe(true);
    expect(summary?.hasAudio).toBe(true);
    expect(summary?.hasCrashFile).toBe(false);
    expect(summary?.cropKey).toBe("p/i/crop.png");
    expect(summary?.metadata).toEqual({
      url: "https://app.example.com/checkout",
      title: "Checkout",
      identity: { name: "Ada", email: "ada@example.com" },
      fields: [{ label: "Clinic", value: "North" }],
      forAgent: true,
    });
    expect("embedding" in (summary as object)).toBe(false);
    expect("audioTranscript" in (summary as object)).toBe(false);
    expect("videoTranscript" in (summary as object)).toBe(false);
    expect("region" in (summary as object)).toBe(false);
    expect(summary?.transcriptTitle).toBeNull();

    // When text is absent, summary projects a short single-line transcriptTitle from audio or video.
    const voiceOnly = await newIssue(store, project.id, {
      kind: "feature",
      text: null,
      screenshotKey: null,
      audioKey: "p/i/audio2.webm",
      audioMime: "audio/webm",
    });
    await store.issues.setTranscript(voiceOnly.id, "audio", {
      status: "done",
      text: "\n  Export   invoices to CSV\nSecond paragraph should not appear",
    });
    const videoOnly = await newIssue(store, project.id, {
      kind: "feature",
      text: null,
      screenshotKey: null,
      videoKey: "p/i/video.webm",
      videoMime: "video/webm",
    });
    await store.issues.setTranscript(videoOnly.id, "video", {
      status: "done",
      text: "x".repeat(120),
    });

    const featureSummaries = await store.issues.listSummariesForProject(project.id, {
      kind: "feature",
      featureId: null,
      limit: 10,
    });
    const byId = new Map(featureSummaries.map((s) => [s.id, s]));
    expect(byId.get(voiceOnly.id)?.transcriptTitle).toBe("Export invoices to CSV");
    expect(byId.get(videoOnly.id)?.transcriptTitle).toBe(`${"x".repeat(79)}…`);
  });

  it("projects lean export rows for listExportRows and getExportRowsByIds", async () => {
    const store = get();
    const project = await newProject(store);
    const full = await newIssue(store, project.id, {
      text: "Checkout fails on submit",
      status: "open",
      priority: "high",
      crash: {
        kind: "crash",
        at: 1_700_000_000_000,
        exception: "NSInvalidArgumentException",
        reason: "Bad payload",
        appVersion: "1.2.3",
        build: "45",
        stackHead: "0 App 0x001",
        stackLines: 8,
      },
      region: { x: 1, y: 2, width: 30, height: 40, selector: "button.pay" },
      metadata: {
        url: "https://app.example.com/checkout",
        title: "Checkout",
        viewport: { width: 1440, height: 900 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0 TestAgent",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: ["TypeError: boom", "ReferenceError: nope"],
        console: [{ at: 1, level: "error", text: "huge console log" }],
        requests: [{ at: 1, method: "POST", url: "https://api.example.com/pay", status: 500 }],
        actions: [{ at: 1, type: "click", target: "button.pay" }],
        slowInteractions: [{ at: 1, type: "click", target: "button.pay", ms: 400 }],
        identity: { name: "Ada", email: "ada@example.com" },
        platform: "ios",
        app: { id: "com.acme.app", name: "Acme", version: "1.2.3", build: "45" },
        device: { model: "iPhone16,2", osName: "iOS", osVersion: "18.0" },
        fields: [{ label: "Plan", value: "Pro" }],
      },
    });
    const second = await newIssue(store, project.id, {
      text: "Second report",
      createdAt: new Date(full.createdAt.getTime() - 1000),
    });
    await store.issues.setTranscript(full.id, "audio", { status: "done", text: "voice transcript" });
    await store.issues.setTranscript(full.id, "video", { status: "done", text: "video transcript" });

    const assertLeanExportRow = (row: Awaited<ReturnType<Store["issues"]["listExportRows"]>>[number] | undefined) => {
      expect(row).toBeDefined();
      expect(Object.keys(row as object).sort()).toEqual([
        "assigneeId",
        "consoleErrorCount",
        "crash",
        "createdAt",
        "id",
        "kind",
        "metadata",
        "priority",
        "projectId",
        "status",
        "statusChangedAt",
        "text",
      ]);
      expect(row?.id).toBe(full.id);
      expect(row?.projectId).toBe(project.id);
      expect(row?.status).toBe("open");
      expect(row?.priority).toBe("high");
      expect(row?.kind).toBe("bug");
      expect(row?.text).toBe("Checkout fails on submit");
      expect(row?.crash?.exception).toBe("NSInvalidArgumentException");
      expect(row?.consoleErrorCount).toBe(2);
      expect(row?.metadata).toEqual({
        url: "https://app.example.com/checkout",
        title: "Checkout",
        platform: "ios",
        identity: { name: "Ada", email: "ada@example.com" },
        app: { id: "com.acme.app", name: "Acme", version: "1.2.3", build: "45" },
        userAgent: "Mozilla/5.0 TestAgent",
        viewport: { width: 1440, height: 900 },
      });
      expect("embedding" in (row as object)).toBe(false);
      expect("audioTranscript" in (row as object)).toBe(false);
      expect("videoTranscript" in (row as object)).toBe(false);
      expect("region" in (row as object)).toBe(false);
    };

    const listed = await store.issues.listExportRows(project.id, { limit: 10 });
    expect(listed.map((r) => r.id)).toEqual([full.id, second.id]);
    assertLeanExportRow(listed[0]);

    expect(await store.issues.getExportRowsByIds([])).toEqual([]);
    const byIds = await store.issues.getExportRowsByIds([full.id, "missing", full.id, second.id]);
    expect(byIds.map((r) => r.id).sort()).toEqual([full.id, second.id].sort());
    assertLeanExportRow(byIds.find((r) => r.id === full.id));
  });

  it("projects lean feature requests with since filtering, newest-first id tie-breaking, and keyset paging", async () => {
    const store = get();
    if (!store.features) return;
    const project = await newProject(store);
    const feature = await store.features.create({ projectId: project.id, title: "CSV Export", description: null });
    const otherFeature = await store.features.create({ projectId: project.id, title: "Other", description: null });

    const oldTime = new Date("2026-01-01T00:00:00Z");
    const tieTime = new Date("2026-01-02T00:00:00Z");
    const newTime = new Date("2026-01-03T00:00:00Z");

    const oldReq = await newIssue(store, project.id, {
      id: "req_1_old",
      createdAt: oldTime,
      kind: "feature",
      text: "Old request",
      screenshotKey: null,
    });
    const tieA = await newIssue(store, project.id, {
      id: "req_2_a",
      createdAt: tieTime,
      kind: "feature",
      importance: "critical",
      text: null,
      screenshotKey: "p/i/screen.png",
      audioKey: "p/i/audio.webm",
      audioMime: "audio/webm",
      region: { x: 1, y: 2, width: 3, height: 4, selector: "button" },
      metadata: {
        url: "https://app.example.com/export",
        title: "Export",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "TestAgent",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: ["secret error"],
        console: [{ at: 1, level: "log", text: "verbose log" }],
        requests: [{ at: 1, method: "GET", url: "https://api.example.com/secret" }],
        identity: { name: "Ada", email: "ada@example.com" },
        fields: [{ label: "Plan", value: "Pro", highlight: true }],
      },
    });
    await store.issues.setTranscript(tieA.id, "audio", { status: "done", text: "Spoken request" });
    const tieB = await newIssue(store, project.id, {
      id: "req_2_b",
      createdAt: tieTime,
      kind: "feature",
      text: "Tie B",
      screenshotKey: null,
      videoKey: "p/i/video.webm",
      videoMime: "video/webm",
    });
    await store.issues.setTranscript(tieB.id, "video", { status: "done", text: "Video transcript" });
    const newest = await newIssue(store, project.id, {
      id: "req_3_new",
      createdAt: newTime,
      kind: "feature",
      text: "Newest",
      screenshotKey: null,
    });
    const otherReq = await newIssue(store, project.id, {
      id: "req_4_other",
      createdAt: newTime,
      kind: "feature",
      text: "Other feature",
      screenshotKey: null,
    });

    await store.features.attachMany([oldReq.id, tieA.id, tieB.id, newest.id], feature.id);
    await store.features.attach(otherReq.id, otherFeature.id);

    // Full ordering (newest first, higher id first on tie) and keyset paging 2 at a time
    const page1 = await store.issues.listFeatureRequests(project.id, { featureId: feature.id, limit: 2 });
    expect(page1.map((r) => r.id)).toEqual([newest.id, tieB.id]);

    const page2 = await store.issues.listFeatureRequests(project.id, {
      featureId: feature.id,
      limit: 2,
      after: page1.at(-1),
    });
    expect(page2.map((r) => r.id)).toEqual([tieA.id, oldReq.id]);

    const page3 = await store.issues.listFeatureRequests(project.id, {
      featureId: feature.id,
      limit: 2,
      after: page2.at(-1),
    });
    expect(page3).toEqual([]);

    // Verify lean projection fields and omission of heavy fields
    const projected = page2[0];
    expect(projected).toBeDefined();
    if (!projected) throw new Error("expected projected feature request");
    expect(projected).toEqual({
      id: tieA.id,
      createdAt: tieTime,
      importance: "critical",
      text: null,
      audioTranscript: "Spoken request",
      videoTranscript: null,
      hasAudio: true,
      metadata: {
        identity: { name: "Ada", email: "ada@example.com" },
        fields: [{ label: "Plan", value: "Pro", highlight: true }],
      },
    });
    expect("embedding" in projected).toBe(false);
    expect("region" in projected).toBe(false);
    expect("screenshotKey" in projected).toBe(false);
    expect("consoleErrors" in projected.metadata).toBe(false);

    // `since` excludes older requests
    const recent = await store.issues.listFeatureRequests(project.id, {
      featureId: feature.id,
      since: tieTime.getTime(),
      limit: 10,
    });
    expect(recent.map((r) => r.id)).toEqual([newest.id, tieB.id, tieA.id]);
  });

  it("projects only id and reporter email for listFeatureRecipients in newest-first order", async () => {
    const store = get();
    if (!store.features) return;
    const project = await newProject(store);
    const otherProject = await newProject(store);
    const feature = await store.features.create({ projectId: project.id, title: "Dark Mode", description: null });
    const otherFeature = await store.features.create({ projectId: project.id, title: "Other", description: null });
    const otherProjectFeature = await store.features.create({
      projectId: otherProject.id,
      title: "Other Project Feature",
      description: null,
    });

    const oldTime = new Date("2026-01-01T00:00:00Z");
    const tieTime = new Date("2026-01-02T00:00:00Z");
    const newTime = new Date("2026-01-03T00:00:00Z");

    const oldIssue = await newIssue(store, project.id, {
      id: "recip_1_old",
      createdAt: oldTime,
      kind: "feature",
      text: "Old request",
      screenshotKey: null,
      metadata: {
        url: "https://app.example.com/old",
        title: "Old",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "TestAgent",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: ["err"],
        identity: { email: "old@example.com" },
      },
    });
    // Mark oldIssue as already notified to ensure listFeatureRecipients still returns it
    // so sendShippedOnce can pass all issueIds to claimResolutionEmail.
    expect(await store.issues.claimResolutionEmail([oldIssue.id], new Date("2026-01-04T00:00:00Z"))).toBe(true);

    const tieA = await newIssue(store, project.id, {
      id: "recip_2_a",
      createdAt: tieTime,
      kind: "feature",
      text: "Tie A with heavy metadata",
      screenshotKey: "p/i/screen.png",
      region: { x: 1, y: 2, width: 3, height: 4, selector: "button" },
      metadata: {
        url: "https://app.example.com/tie-a",
        title: "Tie A",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "TestAgent",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: ["secret error"],
        console: [{ at: 1, level: "log", text: "verbose log" }],
        requests: [{ at: 1, method: "GET", url: "https://api.example.com/secret" }],
        identity: { name: "Ada", email: "  ADA@example.com  " },
        fields: [{ label: "Plan", value: "Pro", highlight: true }],
      },
    });
    await store.triage?.setEmbedding(tieA.id, [0.1, 0.2, 0.3]);

    const tieB = await newIssue(store, project.id, {
      id: "recip_2_b",
      createdAt: tieTime,
      kind: "feature",
      text: "Tie B",
      screenshotKey: null,
      metadata: {
        url: "https://app.example.com/tie-b",
        title: "Tie B",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "TestAgent",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
        identity: { email: "bob@example.com" },
      },
    });
    const anonNoIdentity = await newIssue(store, project.id, {
      id: "recip_3_anon_none",
      createdAt: newTime,
      kind: "feature",
      text: "Anonymous without identity",
      screenshotKey: null,
      metadata: {
        url: "https://app.example.com/anon-none",
        title: "Anon None",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "TestAgent",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
      },
    });
    const anonNoEmail = await newIssue(store, project.id, {
      id: "recip_4_anon_name_only",
      createdAt: newTime,
      kind: "feature",
      text: "Anonymous with name only",
      screenshotKey: null,
      metadata: {
        url: "https://app.example.com/anon",
        title: "Anon",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "TestAgent",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
        identity: { name: "No Email" },
      },
    });
    const newest = await newIssue(store, project.id, {
      id: "recip_5_new",
      createdAt: newTime,
      kind: "feature",
      text: "Newest",
      screenshotKey: null,
      metadata: {
        url: "https://app.example.com/new",
        title: "New",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "TestAgent",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
        identity: { email: "carol@example.com" },
      },
    });
    const otherFeatureIssue = await newIssue(store, project.id, {
      id: "recip_6_other_feat",
      createdAt: newTime,
      kind: "feature",
      text: "Other feature",
      screenshotKey: null,
      metadata: {
        url: "https://app.example.com/other",
        title: "Other",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "TestAgent",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
        identity: { email: "other-feature@example.com" },
      },
    });
    const otherProjectIssue = await newIssue(store, otherProject.id, {
      id: "recip_7_other_proj",
      createdAt: newTime,
      kind: "feature",
      text: "Other project",
      screenshotKey: null,
      metadata: {
        url: "https://app.example.com/other-proj",
        title: "Other Proj",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "TestAgent",
        language: "en-US",
        timezone: "UTC",
        consoleErrors: [],
        identity: { email: "other-project@example.com" },
      },
    });

    await store.features.attachMany(
      [oldIssue.id, tieA.id, tieB.id, anonNoIdentity.id, anonNoEmail.id, newest.id],
      feature.id,
    );
    await store.features.attach(otherFeatureIssue.id, otherFeature.id);
    await store.features.attach(otherProjectIssue.id, otherProjectFeature.id);

    const recipients = await store.issues.listFeatureRecipients(project.id, feature.id);
    expect(recipients).toEqual([
      { id: newest.id, email: "carol@example.com" },
      { id: tieB.id, email: "bob@example.com" },
      { id: tieA.id, email: "  ADA@example.com  " },
      { id: oldIssue.id, email: "old@example.com" },
    ]);

    // Verify lean projection omits heavy issue fields
    const projected = recipients[2];
    expect(projected).toBeDefined();
    if (!projected) throw new Error("expected projected recipient");
    expect(Object.keys(projected).sort()).toEqual(["email", "id"]);
    expect("metadata" in projected).toBe(false);
    expect("embedding" in projected).toBe(false);
    expect("region" in projected).toBe(false);
    expect("screenshotKey" in projected).toBe(false);

    // Project isolation: querying with wrong projectId returns empty
    expect(await store.issues.listFeatureRecipients(otherProject.id, feature.id)).toEqual([]);
  });

  it("projects only the Comparable columns and JSONB subfields for similarity candidates and excludes merged duplicates", async () => {
    const store = get();
    const project = await newProject(store);
    const open = await newIssue(store, project.id, {
      createdAt: new Date("2026-01-02T00:00:00Z"),
      text: "Save button broken",
      region: { x: 10, y: 20, width: 100, height: 40, selector: "button.save" },
      metadata: {
        url: "https://example.com/settings",
        title: "Settings",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "Mozilla/5.0 TestAgent",
        language: "en-US",
        timezone: "UTC",
        selector: "button.save-meta",
        consoleErrors: ["TypeError: save failed"],
        console: [{ at: 1700000000000, level: "error", text: "TypeError: save failed" }],
        requests: [
          {
            at: 1700000000000,
            method: "POST",
            url: "https://api.example.com/save",
            status: 500,
            ms: 120,
            requestBody: '{"a":1}',
            responseBody: '{"error":"boom"}',
          },
        ],
        slowInteractions: [{ at: 1700000000000, type: "click", target: "button.save", ms: 350 }],
      },
    });
    const noSelectors = await newIssue(store, project.id, {
      createdAt: new Date("2026-01-01T00:00:00Z"),
      text: "No selector report",
      region: { x: 1, y: 2, width: 3, height: 4 },
    });
    await store.issues.setTranscript(open.id, "audio", { status: "done", text: "spoken note" });

    const candidates = await store.issues.listSimilarityCandidates(project.id, {
      status: ["new", "open", "in_progress"],
      limit: 10,
    });
    expect(candidates).toHaveLength(2);
    const [first, second] = candidates;
    expect(Object.keys(first ?? {}).sort()).toEqual([
      "audioTranscript",
      "embedding",
      "id",
      "kind",
      "metadata",
      "region",
      "text",
      "videoTranscript",
    ]);
    expect(first?.id).toBe(open.id);
    expect(first?.audioTranscript).toBe("spoken note");
    expect(first?.region).toEqual({ selector: "button.save" });
    expect(Object.keys(first?.region ?? {})).toEqual(["selector"]);
    expect(first?.metadata).toEqual({
      url: "https://example.com/settings",
      selector: "button.save-meta",
      consoleErrors: ["TypeError: save failed"],
    });
    expect(Object.keys(first?.metadata ?? {}).sort()).toEqual(["consoleErrors", "selector", "url"]);
    for (const unused of ["console", "requests", "slowInteractions", "userAgent", "title", "viewport"]) {
      expect(unused in ((first?.metadata ?? {}) as object)).toBe(false);
    }

    // Mutating returned consoleErrors must not leak into store state
    first?.metadata.consoleErrors.push("mutated");
    const reread = await store.issues.get(open.id);
    expect(reread?.metadata.consoleErrors).toEqual(["TypeError: save failed"]);

    // Region without selector collapses to null; absent metadata.selector is omitted
    expect(second?.id).toBe(noSelectors.id);
    expect(second?.region).toBeNull();
    expect("selector" in ((second?.metadata ?? {}) as object)).toBe(false);
    expect(second?.metadata).toEqual({
      url: noSelectors.metadata.url,
      consoleErrors: noSelectors.metadata.consoleErrors,
    });
  });

  it("has nothing for an unknown id", async () => {
    expect(await get().issues.get(crypto.randomUUID())).toBeNull();
  });

  it("gets many issues by id, ignoring missing and duplicate ids", async () => {
    const store = get();
    const project = await newProject(store);
    const other = await newProject(store);
    const first = await newIssue(store, project.id, { text: "First" });
    const second = await newIssue(store, other.id, { text: "Second" });

    expect(await store.issues.getMany([])).toEqual([]);
    expect(await store.issues.getMany([crypto.randomUUID()])).toEqual([]);

    const rows = await store.issues.getMany([first.id, crypto.randomUUID(), first.id, second.id]);
    expect(rows).toHaveLength(2);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(first.id)).toEqual(first);
    expect(byId.get(second.id)).toEqual(second);

    // Mutating returned records must not leak into store state
    const fetchedFirst = byId.get(first.id);
    if (fetchedFirst) fetchedFirst.text = "mutated";
    expect((await store.issues.get(first.id))?.text).toBe("First");
  });

  it("stores a report from an app with its app, device and sdk, and finds it by them", async () => {
    const store = get();
    const project = await newProject(store);
    const metadata = {
      ...issueInput(project.id).metadata,
      url: "",
      title: "CheckoutViewController",
      platform: "android" as const,
      app: { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45" },
      device: {
        model: "Pixel 8",
        manufacturer: "Google",
        osName: "Android",
        osVersion: "15",
        orientation: "portrait" as const,
        network: "cellular" as const,
      },
      sdk: { name: "tellfix-android", version: "0.1.0" },
    };
    const issue = await newIssue(store, project.id, { text: "pay fails", metadata });
    expect(issue.metadata).toEqual(metadata);
    const ids = async (q: string) => (await store.issues.listForProject(project.id, { q })).map((r) => r.id);
    expect(await ids("2.3.0 pixel")).toEqual([issue.id]);
    expect(await ids("Google 45 com.acme.app")).toEqual([issue.id]);
    expect(await ids("2.4.0")).toEqual([]);
  });

  it("stores one issue per idempotency key, and starts a key afresh after its window", async () => {
    const store = get();
    const project = await newProject(store);
    const other = await newProject(store);
    const since = new Date(Date.now() - 60_000);
    const once = { key: "retry-1", since };

    const first = issueInput(project.id);
    expect(await store.issues.findByIdempotencyKey(project.id, once)).toBeNull();
    expect(await store.issues.create(first, once)).toBe(first.id);
    expect(await store.issues.findByIdempotencyKey(project.id, once)).toBe(first.id);

    // a retry: nothing stored, the first issue's id back
    const retry = issueInput(project.id);
    expect(await store.issues.create(retry, once)).toBe(first.id);
    expect(await store.issues.get(retry.id)).toBeNull();
    expect(await store.issues.countForProject(project.id)).toBe(1);

    // two at once store one
    const [a, b] = [issueInput(project.id), issueInput(project.id)];
    const both = await Promise.all([
      store.issues.create(a, { key: "race", since }),
      store.issues.create(b, { key: "race", since }),
    ]);
    expect(both[0]).toBe(both[1]);
    expect(await store.issues.countForProject(project.id)).toBe(2);

    // another project's key of the same name is its own
    const elsewhere = issueInput(other.id);
    expect(await store.issues.create(elsewhere, once)).toBe(elsewhere.id);

    // a use from before `since` no longer counts, and the key moves on
    await tick();
    const later = { key: "retry-1", since: new Date(Date.now() + 1) };
    expect(await store.issues.findByIdempotencyKey(project.id, later)).toBeNull();
    const fresh = issueInput(project.id);
    expect(await store.issues.create(fresh, later)).toBe(fresh.id);
    expect(await store.issues.findByIdempotencyKey(project.id, { key: "retry-1", since })).toBe(fresh.id);

    // without a key, every create stores
    const plain = issueInput(project.id);
    expect(await store.issues.create(plain)).toBe(plain.id);
  });

  it("keeps an imported issue's origin and triage, and finds it by them", async () => {
    const store = get();
    const project = await newProject(store);
    const row = await newIssue(store, project.id, {
      importSource: "bugherd",
      importId: "123",
      status: "closed",
      priority: "high",
      closeReason: "duplicate",
    });
    expect(row).toMatchObject({
      importSource: "bugherd",
      importId: "123",
      status: "closed",
      priority: "high",
      closeReason: "duplicate",
    });
    expect((await store.issues.findImported(project.id, "bugherd", "123"))?.id).toBe(row.id);
    expect(await store.issues.findImported(project.id, "bugherd", "124")).toBeNull();
    expect(await store.issues.findImported(project.id, "markerio", "123")).toBeNull();
    // one the widget sent is not imported
    expect(await newIssue(store, project.id)).toMatchObject({ importSource: null, importId: null });
  });

  it("finds many imported issues in one batch, ignoring missing, mismatched, and other-project refs", async () => {
    const store = get();
    const project = await newProject(store);
    const other = await newProject(store);
    const bh1 = await newIssue(store, project.id, { importSource: "bugherd", importId: "1" });
    const bh2 = await newIssue(store, project.id, { importSource: "bugherd", importId: "2" });
    const mk1 = await newIssue(store, project.id, { importSource: "markerio", importId: "1" });
    await newIssue(store, other.id, { importSource: "bugherd", importId: "99" });

    expect(await store.issues.findImportedMany(project.id, [])).toEqual([]);

    const found = await store.issues.findImportedMany(project.id, [
      { source: "bugherd", importId: "1" },
      { source: "bugherd", importId: "2" },
      { source: "bugherd", importId: "1" }, // duplicate ref
      { source: "bugherd", importId: "missing" },
      { source: "bugherd", importId: "99" }, // belongs to another project
      { source: "markerio", importId: "1" },
      { source: "markerio", importId: "2" }, // mismatched source
    ]);
    const sorted = [...found].sort((a, b) => `${a.source}:${a.importId}`.localeCompare(`${b.source}:${b.importId}`));
    expect(sorted).toEqual([
      { source: "bugherd", importId: "1", id: bh1.id },
      { source: "bugherd", importId: "2", id: bh2.id },
      { source: "markerio", importId: "1", id: mk1.id },
    ]);
  });

  it("imports an issue once per project, and the same one into another project", async () => {
    const store = get();
    const project = await newProject(store);
    const other = await newProject(store);
    const origin = { importSource: "markerio", importId: "MK-1" };
    await newIssue(store, project.id, origin);
    const again = issueInput(project.id, origin);
    await expect(store.issues.create(again)).rejects.toThrow();
    expect(await store.issues.get(again.id)).toBeNull();
    expect(await store.issues.countForProject(project.id)).toBe(1);
    expect((await newIssue(store, other.id, origin)).importId).toBe("MK-1");
    // the same id from another tool is another issue
    expect((await newIssue(store, project.id, { ...origin, importSource: "bugherd" })).importSource).toBe("bugherd");
  });

  it("refuses an issue for a project it doesn't have", async () => {
    const store = get();
    const input = issueInput(crypto.randomUUID());
    await expect(store.issues.create(input)).rejects.toThrow();
    expect(await store.issues.get(input.id)).toBeNull();
  });

  it("records a transcript, or that it failed, on the audio or the video", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id, {
      audioKey: "a.webm",
      audioMime: "audio/webm",
      audioTranscriptStatus: "pending",
      videoKey: "r.webm",
      videoMime: "video/webm",
      videoTranscriptStatus: "pending",
    });
    await store.issues.setTranscript(issue.id, "audio", { status: "done", text: "it crashes" });
    await store.issues.setTranscript(issue.id, "video", { status: "failed" });
    expect(await store.issues.get(issue.id)).toMatchObject({
      audioTranscriptStatus: "done",
      audioTranscript: "it crashes",
      videoTranscriptStatus: "failed",
      videoTranscript: null,
    });
  });

  it("records a cropKey after the issue is created, and ignores an unknown id", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id, { cropKey: null });
    expect(issue.cropKey).toBeNull();

    const cropKey = `${project.id}/${issue.id}/crop.png`;
    await expect(store.issues.setCropKey(issue.id, cropKey)).resolves.toBe(true);
    expect((await store.issues.get(issue.id))?.cropKey).toBe(cropKey);

    // Unknown issue id is a no-op.
    await expect(store.issues.setCropKey(crypto.randomUUID(), cropKey)).resolves.toBe(false);
  });
}

// --- modules ---

function authTests(get: () => StoreWith<"auth">) {
  it("keeps users for Auth.js", async () => {
    const store = get();
    const email = `ada-${unique()}@conformance.test`;
    const user = await newUser(store, email);
    const adapter = store.auth.adapter();
    expect(await adapter.getUser?.(user.id)).toMatchObject({ id: user.id, email });
    expect(await adapter.getUserByEmail?.(email)).toMatchObject({ id: user.id });
  });

  it("counts attempts at a pending code, and nothing without one", async () => {
    const { auth } = get();
    const email = `code-${unique()}@conformance.test`;
    const now = Date.now();
    const at = (s: number) => ({ at: new Date(now + s * 1000), since: new Date(now - 60_000), keep: 3 });

    expect(await auth.recordAttempt(email, at(0))).toBe(0);
    await auth.replaceCode({ identifier: email, token: "hash-1", expires: new Date(now + 600_000) });
    expect(await auth.recordAttempt(email, at(1))).toBe(1);
    expect(await auth.recordAttempt(email, at(2))).toBe(2);
    // A new code replaces the old one but buys no fresh attempts.
    await auth.replaceCode({ identifier: email, token: "hash-2", expires: new Date(now + 600_000) });
    expect(await auth.recordAttempt(email, at(3))).toBe(3);
    await auth.forgetAttempts(email);
    expect(await auth.recordAttempt(email, at(4))).toBe(1);
    await auth.revokeCodes(email);
    expect(await auth.recordAttempt(email, at(5))).toBe(0);
  });

  it("only counts attempts since the window opened", async () => {
    const { auth } = get();
    const email = `window-${unique()}@conformance.test`;
    const now = Date.now();
    await auth.replaceCode({ identifier: email, token: "hash", expires: new Date(now + 600_000) });
    await auth.recordAttempt(email, { at: new Date(now - 120_000), since: new Date(now - 600_000), keep: 5 });
    expect(await auth.recordAttempt(email, { at: new Date(now), since: new Date(now - 60_000), keep: 5 })).toBe(1);
  });
}

function teamTests(get: () => StoreWith<"auth" | "teams">) {
  it("creates a Team with its Owner, and lists it for them", async () => {
    const store = get();
    const owner = await newUser(store);
    const team = await store.teams.create({ name: "Acme", ownerId: owner.id });
    expect(team).toMatchObject({ name: "Acme" });
    expect(await store.teams.get(team.id)).toEqual(team);
    expect(await store.teams.listForUser(owner.id)).toEqual([{ ...team, role: "owner" }]);
    expect(await store.teams.membership(team.id, owner.id)).toMatchObject({
      teamId: team.id,
      userId: owner.id,
      role: "owner",
    });
    const [member] = await store.teams.members(team.id);
    expect(member).toMatchObject({ userId: owner.id, role: "owner", email: owner.email });
    expect((await store.teams.rename(team.id, "Acme Inc"))?.name).toBe("Acme Inc");
  });

  it("batches owner lookups across teams and excludes non-owners", async () => {
    const store = get();
    const ownerA = await newUser(store);
    const ownerB = await newUser(store);
    const admin = await newUser(store);
    const member = await newUser(store);
    const teamA = await store.teams.create({ name: "Team A", ownerId: ownerA.id });
    const teamB = await store.teams.create({ name: "Team B", ownerId: ownerB.id });

    const expiresAt = new Date(Date.now() + 60_000);
    const invAdmin = await store.teams.createInvite({
      teamId: teamA.id,
      email: admin.email,
      role: "admin",
      invitedBy: ownerA.id,
      expiresAt,
    });
    const invMember = await store.teams.createInvite({
      teamId: teamA.id,
      email: member.email,
      role: "member",
      invitedBy: ownerA.id,
      expiresAt,
    });
    const invCoOwner = await store.teams.createInvite({
      teamId: teamB.id,
      email: ownerA.email,
      role: "admin",
      invitedBy: ownerB.id,
      expiresAt,
    });
    await store.teams.acceptInvite(invAdmin.id, admin.id, new Date());
    await store.teams.acceptInvite(invMember.id, member.id, new Date());
    await store.teams.acceptInvite(invCoOwner.id, ownerA.id, new Date());
    await store.teams.setRole(teamB.id, ownerA.id, "owner", ownerB.id);

    expect(await store.teams.ownersForTeams([])).toEqual([]);
    expect(await store.teams.ownersForTeams([crypto.randomUUID()])).toEqual([]);

    const owners = await store.teams.ownersForTeams([teamA.id, teamB.id, teamA.id, crypto.randomUUID()]);
    expect(owners).toHaveLength(3);
    expect(owners).toEqual(
      expect.arrayContaining([
        { teamId: teamA.id, userId: ownerA.id, email: ownerA.email },
        { teamId: teamB.id, userId: ownerB.id, email: ownerB.email },
        { teamId: teamB.id, userId: ownerA.id, email: ownerA.email },
      ]),
    );
  });

  it("never leaves a Team without an Owner", async () => {
    const store = get();
    const owner = await newUser(store);
    const team = await store.teams.create({ name: "Acme", ownerId: owner.id });
    expect(await store.teams.setRole(team.id, owner.id, "admin")).toBe("last_owner");
    expect(await store.teams.removeMember(team.id, owner.id)).toBe("last_owner");
    expect(await store.teams.setRole(team.id, crypto.randomUUID(), "admin")).toBe("not_found");
    expect(await store.teams.membership(team.id, owner.id)).toMatchObject({ role: "owner" });
  });

  it("replaces an open invite to the same address, and accepts it once", async () => {
    const store = get();
    const owner = await newUser(store);
    const team = await store.teams.create({ name: "Acme", ownerId: owner.id });
    const email = `new-${unique()}@conformance.test`;
    const expiresAt = new Date(Date.now() + 60_000);
    const first = await store.teams.createInvite({
      teamId: team.id,
      email,
      role: "member",
      invitedBy: owner.id,
      expiresAt,
    });
    const second = await store.teams.createInvite({
      teamId: team.id,
      email,
      role: "admin",
      invitedBy: owner.id,
      expiresAt,
    });
    expect(second.id).not.toBe(first.id);
    expect(await store.teams.getInvite(first.id)).toBeNull();
    expect((await store.teams.listInvites(team.id)).map((i) => i.id)).toEqual([second.id]);
    expect((await store.teams.invitesForEmail(email)).map((i) => i.id)).toEqual([second.id]);

    const joiner = await newUser(store, email);
    expect(await store.teams.acceptInvite(second.id, joiner.id, new Date())).toEqual({
      status: "accepted",
      teamId: team.id,
    });
    expect(await store.teams.membership(team.id, joiner.id)).toMatchObject({ role: "admin" });
    expect(await store.teams.acceptInvite(second.id, joiner.id, new Date())).toEqual({ status: "not_found" });
  });

  it("refuses an expired invite, and revokes one", async () => {
    const store = get();
    const owner = await newUser(store);
    const team = await store.teams.create({ name: "Acme", ownerId: owner.id });
    const late = await store.teams.createInvite({
      teamId: team.id,
      email: `late-${unique()}@conformance.test`,
      role: "member",
      invitedBy: null,
      expiresAt: new Date(Date.now() - 1000),
    });
    const joiner = await newUser(store);
    expect(await store.teams.acceptInvite(late.id, joiner.id, new Date())).toEqual({ status: "expired" });
    await store.teams.revokeInvite(team.id, late.id);
    expect(await store.teams.getInvite(late.id)).toBeNull();
  });

  it("lets a member leave, and keeps an existing member's role on a new invite", async () => {
    const store = get();
    const owner = await newUser(store);
    const team = await store.teams.create({ name: "Acme", ownerId: owner.id });
    const admin = await newUser(store);
    const invite = await store.teams.createInvite({
      teamId: team.id,
      email: admin.email,
      role: "admin",
      invitedBy: owner.id,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await store.teams.acceptInvite(invite.id, admin.id, new Date());
    const again = await store.teams.createInvite({
      teamId: team.id,
      email: admin.email,
      role: "member",
      invitedBy: owner.id,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await store.teams.acceptInvite(again.id, admin.id, new Date());
    expect(await store.teams.membership(team.id, admin.id)).toMatchObject({ role: "admin" });
    expect(await store.teams.removeMember(team.id, admin.id)).toBe("done");
    expect(await store.teams.listForUser(admin.id)).toEqual([]);
  });

  it("checks who may change whom with their roles as they are at the change", async () => {
    const store = get();
    const owner = await newUser(store);
    const team = await store.teams.create({ name: "Acme", ownerId: owner.id });
    const join = async (role: "admin" | "member") => {
      const user = await newUser(store);
      const invite = await store.teams.createInvite({
        teamId: team.id,
        email: user.email,
        role,
        invitedBy: owner.id,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await store.teams.acceptInvite(invite.id, user.id, new Date());
      return user;
    };
    const admin = await join("admin");
    const member = await join("member");

    // An Admin manages Members, but neither touches Owners nor makes them,
    // themselves included.
    expect(await store.teams.setRole(team.id, member.id, "admin", admin.id)).toBe("done");
    expect(await store.teams.setRole(team.id, member.id, "member", admin.id)).toBe("done");
    expect(await store.teams.setRole(team.id, owner.id, "member", admin.id)).toBe("forbidden");
    expect(await store.teams.setRole(team.id, admin.id, "owner", admin.id)).toBe("forbidden");
    expect(await store.teams.removeMember(team.id, owner.id, admin.id)).toBe("forbidden");

    // Demoted a moment ago: a request that passed its role check before
    // then is refused now.
    expect(await store.teams.setRole(team.id, admin.id, "member", owner.id)).toBe("done");
    expect(await store.teams.setRole(team.id, member.id, "admin", admin.id)).toBe("forbidden");
    expect(await store.teams.removeMember(team.id, member.id, admin.id)).toBe("forbidden");
    // Nor can someone no longer in the Team.
    expect(await store.teams.removeMember(team.id, admin.id, owner.id)).toBe("done");
    expect(await store.teams.setRole(team.id, member.id, "admin", admin.id)).toBe("forbidden");
    expect(await store.teams.membership(team.id, member.id)).toMatchObject({ role: "member" });
    expect(await store.teams.membership(team.id, owner.id)).toMatchObject({ role: "owner" });
  });

  it("clears a removed member's issue assignments in that team without deleting issues", async () => {
    const store = get();
    if (!store.triage) return;
    const owner = await newUser(store);
    const member = await newUser(store);
    const team = await store.teams.create({ name: "Triage Team", ownerId: owner.id });
    const otherTeam = await store.teams.create({ name: "Other Team", ownerId: owner.id });
    for (const target of [team, otherTeam]) {
      const invite = await store.teams.createInvite({
        teamId: target.id,
        email: member.email,
        role: "member",
        invitedBy: owner.id,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await store.teams.acceptInvite(invite.id, member.id, new Date());
    }
    const teamProject = await newProject(store, team.id);
    const otherProject = await newProject(store, otherTeam.id);
    const teamIssue = await newIssue(store, teamProject.id);
    const otherIssue = await newIssue(store, otherProject.id);
    await store.triage.apply([teamIssue.id, otherIssue.id], { assigneeId: member.id }, owner.id);

    expect(await store.teams.removeMember(team.id, member.id, owner.id)).toBe("done");
    expect((await store.issues.get(teamIssue.id))?.assigneeId).toBeNull();
    expect((await store.issues.get(otherIssue.id))?.assigneeId).toBe(member.id);
    // A bulk write validated before removal must fail atomically after it.
    await expect(
      store.triage.apply([otherIssue.id, teamIssue.id], { assigneeId: member.id, priority: "high" }, owner.id),
    ).rejects.toThrow("Assignee must be a member");
    expect((await store.issues.get(teamIssue.id))?.assigneeId).toBeNull();
    expect((await store.issues.get(otherIssue.id))?.priority).toBe("none");
  });

  it("creates, finds, lists, revokes, and atomically accepts shareable invite links", async () => {
    const store = get();
    const owner = await newUser(store);
    const team = await store.teams.create({ name: "Acme", ownerId: owner.id });

    const hashA = `hash-a-${unique()}`;
    const link = await store.teams.createInviteLink({
      teamId: team.id,
      tokenHash: hashA,
      role: "member",
      createdBy: owner.id,
      expiresAt: new Date(Date.now() + 60_000),
      maxUses: 2,
    });
    expect(link).toMatchObject({ teamId: team.id, tokenHash: hashA, role: "member", useCount: 0, revokedAt: null });
    expect(await store.teams.findInviteLink(hashA)).toMatchObject({ id: link.id });
    expect((await store.teams.listInviteLinks(team.id)).map((l) => l.id)).toEqual([link.id]);

    // Existing member keeps their role and does not consume a use.
    expect(await store.teams.acceptInviteLink(hashA, owner.id, new Date())).toEqual({
      status: "accepted",
      teamId: team.id,
      alreadyMember: true,
    });
    expect(await store.teams.membership(team.id, owner.id)).toMatchObject({ role: "owner" });
    expect((await store.teams.findInviteLink(hashA))?.useCount).toBe(0);

    // Three concurrent non-members racing for 2 slots: at most 2 succeed, 1 is exhausted.
    const [u1, u2, u3] = await Promise.all([newUser(store), newUser(store), newUser(store)]);
    const outcomes = await Promise.all([
      store.teams.acceptInviteLink(hashA, u1.id, new Date()),
      store.teams.acceptInviteLink(hashA, u2.id, new Date()),
      store.teams.acceptInviteLink(hashA, u3.id, new Date()),
    ]);
    expect(outcomes.filter((o) => o.status === "accepted" && !o.alreadyMember)).toHaveLength(2);
    expect(outcomes.filter((o) => o.status === "exhausted")).toHaveLength(1);
    expect((await store.teams.findInviteLink(hashA))?.useCount).toBe(2);

    // Revoking stamps revokedAt once and blocks further accepts.
    const revokedAt = new Date();
    const revoked = await store.teams.revokeInviteLink(team.id, link.id, revokedAt);
    expect(revoked?.revokedAt).toBeInstanceOf(Date);
    expect(await store.teams.revokeInviteLink(team.id, link.id, new Date(revokedAt.getTime() + 5000))).toMatchObject({
      revokedAt: revoked?.revokedAt,
    });
    const u4 = await newUser(store);
    expect(await store.teams.acceptInviteLink(hashA, u4.id, new Date())).toEqual({ status: "revoked" });

    // Expired link is rejected.
    const hashExpired = `hash-exp-${unique()}`;
    await store.teams.createInviteLink({
      teamId: team.id,
      tokenHash: hashExpired,
      role: "admin",
      createdBy: owner.id,
      expiresAt: new Date(Date.now() - 1000),
      maxUses: null,
    });
    expect(await store.teams.acceptInviteLink(hashExpired, u4.id, new Date())).toEqual({ status: "expired" });
    expect(await store.teams.acceptInviteLink(`missing-${unique()}`, u4.id, new Date())).toEqual({
      status: "not_found",
    });
  });

  it("closes a Team's links when someone is put out, but not when someone leaves", async () => {
    const store = get();
    const [owner, leaver, removed] = await Promise.all([newUser(store), newUser(store), newUser(store)]);
    const team = await store.teams.create({ name: "Acme", ownerId: owner.id });
    const other = await store.teams.create({ name: "Other", ownerId: owner.id });
    const link = async (teamId: string) => {
      const tokenHash = `hash-${unique()}`;
      await store.teams.createInviteLink({
        teamId,
        tokenHash,
        role: "member",
        createdBy: owner.id,
        expiresAt: null,
        maxUses: null,
      });
      return tokenHash;
    };
    const mine = await link(team.id);
    const elsewhere = await link(other.id);
    await store.teams.acceptInviteLink(mine, leaver.id, new Date());
    await store.teams.acceptInviteLink(mine, removed.id, new Date());

    expect(await store.teams.removeMember(team.id, leaver.id)).toBe("done");
    expect((await store.teams.findInviteLink(mine))?.revokedAt).toBeNull();
    expect(await store.teams.removeMember(team.id, removed.id, owner.id)).toBe("done");
    expect(await store.teams.acceptInviteLink(mine, removed.id, new Date())).toEqual({ status: "revoked" });
    expect(await store.teams.membership(team.id, removed.id)).toBeNull();
    expect((await store.teams.findInviteLink(elsewhere))?.revokedAt).toBeNull();
  });

  it("drops the email invite of someone who joins by link, or is removed", async () => {
    const store = get();
    const [owner, user] = await Promise.all([newUser(store), newUser(store)]);
    const team = await store.teams.create({ name: "Acme", ownerId: owner.id });
    const invite = () =>
      store.teams.createInvite({
        teamId: team.id,
        email: user.email.toLowerCase(),
        role: "admin",
        invitedBy: owner.id,
        expiresAt: new Date(Date.now() + 60_000),
      });
    await invite();
    const tokenHash = `hash-${unique()}`;
    await store.teams.createInviteLink({
      teamId: team.id,
      tokenHash,
      role: "member",
      createdBy: owner.id,
      expiresAt: null,
      maxUses: null,
    });
    await store.teams.acceptInviteLink(tokenHash, user.id, new Date());
    expect(await store.teams.membership(team.id, user.id)).toMatchObject({ role: "member" });
    expect(await store.teams.listInvites(team.id)).toEqual([]);

    await invite();
    await store.teams.removeMember(team.id, user.id, owner.id);
    expect(await store.teams.listInvites(team.id)).toEqual([]);
  });

  it("settles a removal and an accept at once without a deadlock", async () => {
    const store = get();
    const owner = await newUser(store);
    const team = await store.teams.create({ name: "Acme", ownerId: owner.id });
    for (let round = 0; round < 5; round++) {
      const [member, joiner] = await Promise.all([newUser(store), newUser(store)]);
      const tokenHash = `hash-${unique()}`;
      await store.teams.createInviteLink({
        teamId: team.id,
        tokenHash,
        role: "member",
        createdBy: owner.id,
        expiresAt: null,
        maxUses: null,
      });
      await store.teams.acceptInviteLink(tokenHash, member.id, new Date());
      const [removal, join] = await Promise.all([
        store.teams.removeMember(team.id, member.id, owner.id),
        store.teams.acceptInviteLink(tokenHash, joiner.id, new Date()),
      ]);
      expect(removal).toBe("done");
      expect(["accepted", "revoked"]).toContain(join.status);
    }
  });
}

function triageTests(get: () => StoreWith<"triage">) {
  it("changes status and priority, and logs each change", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);
    const [row] = await store.triage.apply([issue.id], { status: "in_progress", priority: "high" }, null);
    expect(row).toMatchObject({ id: issue.id, status: "in_progress", priority: "high", closeReason: null });
    expect(row?.statusChangedAt).toBeInstanceOf(Date);
    expect(await store.issues.get(issue.id)).toMatchObject({ status: "in_progress", priority: "high" });
    const events = await store.triage.listEvents(issue.id);
    expect(events.map((e) => [e.kind, e.from, e.to])).toEqual([
      ["status", "new", "in_progress"],
      ["priority", "none", "high"],
    ]);
    expect(events[0]).toMatchObject({ issueId: issue.id, actorId: null });
  });

  it("counts a project's triaged issues in each status in one read", async () => {
    const store = get();
    const project = await newProject(store);
    const a = await newIssue(store, project.id, { text: "checkout broken" });
    const b = await newIssue(store, project.id, { text: "checkout slow" });
    const c = await newIssue(store, project.id, { text: "idea", kind: "feature", importance: "nice" });
    await newIssue(store, project.id, { text: "checkout gone" });
    await store.triage.apply([a.id], { status: "resolved" }, null);
    await store.triage.apply([b.id], { status: "in_progress" }, null);
    await store.triage.apply([c.id], { status: "closed", closeReason: "wont_fix" }, null);
    const none = { new: 0, open: 0, in_progress: 0, resolved: 0, closed: 0 };

    expect(await store.issues.countByStatus(project.id)).toEqual({
      ...none,
      new: 1,
      in_progress: 1,
      resolved: 1,
      closed: 1,
    });
    expect(await store.issues.countByStatus(project.id, { kind: "bug", q: "checkout" })).toEqual({
      ...none,
      new: 1,
      in_progress: 1,
      resolved: 1,
    });
    // what each status counts is what the list holds in it
    for (const status of ["new", "in_progress", "resolved", "closed"] as const) {
      const counted = (await store.issues.countByStatus(project.id))[status];
      expect(counted).toBe(await store.issues.countForProject(project.id, { status: [status] }));
    }
  });

  it("lists and counts a project's issues by status", async () => {
    const store = get();
    const project = await newProject(store);
    const fresh = await newIssue(store, project.id, { createdAt: new Date("2026-01-01T00:00:00Z") });
    const working = await newIssue(store, project.id, { createdAt: new Date("2026-01-02T00:00:00Z") });
    const done = await newIssue(store, project.id, { createdAt: new Date("2026-01-03T00:00:00Z") });
    await store.triage.apply([working.id], { status: "in_progress" }, null);
    await store.triage.apply([done.id], { status: "resolved" }, null);
    const ids = async (status: IssueStatus[]) =>
      (await store.issues.listForProject(project.id, { status })).map((r) => r.id);
    expect(await ids(["new"])).toEqual([fresh.id]);
    expect(await ids(["in_progress", "resolved"])).toEqual([done.id, working.id]);
    expect(await store.issues.countForProject(project.id, { status: ["new", "resolved"] })).toBe(2);
    expect(await store.issues.countForProject(project.id, { status: ["closed"] })).toBe(0);
  });

  it("writes no event for a change to what it already is", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);
    await store.triage.apply([issue.id], { priority: "none" }, null);
    expect(await store.triage.listEvents(issue.id)).toEqual([]);
  });

  it("puts resolved reports in the day they were resolved, with the median time it took", async () => {
    const store = get();
    const project = await newProject(store);
    const day = 24 * 3_600_000;
    const ids: string[] = [];
    for (const daysAgo of [2, 4]) {
      ids.push((await newIssue(store, project.id, { createdAt: new Date(Date.now() - daysAgo * day) })).id);
    }
    const [first, second] = await store.triage.apply(ids, { status: "resolved" }, null);
    if (!first?.statusChangedAt || !second?.statusChangedAt) throw new Error("expected statusChangedAt");
    const took = (r: IssueRecord) => (r.statusChangedAt?.getTime() ?? 0) - r.createdAt.getTime();

    const { kpis, series } = await store.issues.getAnalytics(project.id, { range: "7d" });
    const median = (took(first) + took(second)) / 2;
    expect(Math.abs((kpis.medianResolutionMs.value ?? 0) - median)).toBeLessThanOrEqual(1);
    expect(kpis.resolutionRate.value).toBe(100);
    expect(kpis.requiringAction.value).toBe(0);
    const on = (at: Date) => series.find((p) => p.bucketStart.slice(0, 10) === at.toISOString().slice(0, 10));
    expect(on(first.statusChangedAt)).toMatchObject({ created: 0, resolved: 2 });
    expect(on(first.createdAt)).toMatchObject({ created: 1, resolved: 0 });
    expect(on(second.createdAt)).toMatchObject({ created: 1, resolved: 0 });
  });

  it("preserves statusChangedAt on rows whose status did not change in a batch", async () => {
    const store = get();
    const project = await newProject(store);
    const alreadyOpen = await newIssue(store, project.id);
    const fresh = await newIssue(store, project.id);
    const [opened] = await store.triage.apply([alreadyOpen.id], { status: "open" }, null);
    const originalChangedAt = opened?.statusChangedAt;
    expect(originalChangedAt).toBeInstanceOf(Date);
    if (!originalChangedAt) throw new Error("expected statusChangedAt");

    // Wait briefly so any overwritten timestamp would differ from originalChangedAt.
    await new Promise((r) => setTimeout(r, 15));
    const rows = await store.triage.apply([alreadyOpen.id, fresh.id], { status: "open", priority: "high" }, null);
    const byId = new Map(rows.map((r) => [r.id, r]));
    expect(byId.get(alreadyOpen.id)?.statusChangedAt?.getTime()).toBe(originalChangedAt.getTime());
    expect(byId.get(alreadyOpen.id)?.priority).toBe("high");
    expect(byId.get(fresh.id)?.status).toBe("open");
    expect(byId.get(fresh.id)?.priority).toBe("high");
    expect(byId.get(fresh.id)?.statusChangedAt?.getTime()).toBeGreaterThan(originalChangedAt.getTime());

    // Confirm persisted values match returned values
    expect((await store.issues.get(alreadyOpen.id))?.statusChangedAt?.getTime()).toBe(originalChangedAt.getTime());
    expect((await store.triage.listEvents(alreadyOpen.id)).map((e) => e.kind)).toEqual(["status", "priority"]);
    expect((await store.triage.listEvents(fresh.id)).map((e) => e.kind)).toEqual(["status", "priority"]);
  });

  it("writes all of a bulk change or none of it", async () => {
    const store = get();
    const project = await newProject(store);
    const closed = await newIssue(store, project.id);
    const open = await newIssue(store, project.id);
    await store.triage.apply([closed.id], { status: "closed", closeReason: "duplicate" }, null);
    // A close reason is only for closed issues: `open` refuses it, so neither changes.
    await expect(store.triage.apply([closed.id, open.id], { closeReason: "spam" }, null)).rejects.toThrow();
    expect(await store.issues.get(closed.id)).toMatchObject({ closeReason: "duplicate" });
    expect(await store.triage.listEvents(open.id)).toEqual([]);
  });

  it("clears the close reason when an issue is reopened", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);
    await store.triage.apply([issue.id], { status: "closed", closeReason: "wont_fix" }, null);
    const [row] = await store.triage.apply([issue.id], { status: "open" }, null);
    expect(row).toMatchObject({ status: "open", closeReason: null });
  });

  it("changes nothing for no ids", async () => {
    expect(await get().triage.apply([], { status: "open" }, null)).toEqual([]);
  });

  it("excludes merged reports before limiting similarity candidates", async () => {
    const store = get();
    const project = await newProject(store);
    const parent = await newIssue(store, project.id, { createdAt: new Date("2026-01-01T00:00:00Z") });
    const child = await newIssue(store, project.id, { createdAt: new Date("2026-01-02T00:00:00Z") });
    await store.triage.apply([child.id], { duplicateOf: parent.id }, null);
    const candidates = await store.issues.listSimilarityCandidates(project.id, { limit: 1 });
    expect(candidates.map((row) => row.id)).toEqual([parent.id]);
  });

  it("merges issues into another as duplicates, lists them, and forgets the merge on reopening", async () => {
    const store = get();
    const project = await newProject(store);
    const kept = await newIssue(store, project.id);
    const [a, b] = [await newIssue(store, project.id), await newIssue(store, project.id)];
    const merged = await store.triage.apply([a.id, b.id], { duplicateOf: kept.id }, null);
    expect(merged.map((r) => [r.status, r.closeReason, r.duplicateOf])).toEqual([
      ["closed", "duplicate", kept.id],
      ["closed", "duplicate", kept.id],
    ]);
    expect((await store.triage.listEvents(a.id)).map((e) => [e.kind, e.from, e.to])).toEqual([
      ["status", "new", "closed"],
      ["close_reason", null, "duplicate"],
      ["duplicate_of", null, kept.id],
    ]);
    const into = async () =>
      (await store.issues.listForProject(project.id, { duplicateOf: kept.id })).map((r) => r.id).sort();
    expect(await into()).toEqual([a.id, b.id].sort());
    expect(await store.issues.countForProject(project.id, { duplicateOf: kept.id })).toBe(2);
    expect(await store.issues.mergedCounts(project.id, [kept.id, a.id])).toEqual(new Map([[kept.id, 2]]));
    expect(await store.issues.mergedCounts(project.id, [])).toEqual(new Map());
    expect(
      await store.issues.mergedCounts(
        project.id,
        [kept.id],
        Math.max(a.createdAt.getTime(), b.createdAt.getTime()) + 1,
      ),
    ).toEqual(new Map());

    const [reopened] = await store.triage.apply([a.id], { status: "open" }, null);
    expect(reopened).toMatchObject({ status: "open", closeReason: null, duplicateOf: null });
    expect(await into()).toEqual([b.id]);
    expect(await store.issues.mergedCounts(project.id, [kept.id, a.id])).toEqual(new Map([[kept.id, 1]]));
  });

  it("refuses to merge an issue into itself, changing nothing", async () => {
    const store = get();
    const project = await newProject(store);
    const [a, b] = [await newIssue(store, project.id), await newIssue(store, project.id)];
    await expect(store.triage.apply([a.id, b.id], { duplicateOf: b.id }, null)).rejects.toThrow();
    expect(await store.issues.get(a.id)).toMatchObject({ status: "new", duplicateOf: null });
  });

  it("keeps an issue's embedding, writing no event", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);
    await store.triage.setEmbedding(issue.id, [0.25, -0.5, 1]);
    expect((await store.issues.get(issue.id))?.embedding).toEqual([0.25, -0.5, 1]);
    expect((await store.issues.listForProject(project.id))[0]?.embedding).toEqual([0.25, -0.5, 1]);
    expect(await store.triage.listEvents(issue.id)).toEqual([]);
    await store.triage.setEmbedding(crypto.randomUUID(), [1]);
  });

  it("permanently deletes issues and cascades events, ingest keys, comments, and duplicate links", async () => {
    const store = get();
    const project = await newProject(store);
    const doomedId = await store.issues.create(issueInput(project.id), {
      key: "triage-del-idem",
      since: new Date(0),
    });
    const doomed = must(await store.issues.get(doomedId));
    const dup = await newIssue(store, project.id);
    await store.triage.apply([doomed.id], { status: "open" }, null);
    await store.triage.apply([dup.id], { duplicateOf: doomed.id }, null);
    if (store.collaboration) {
      await store.collaboration.createComment({
        issueId: doomed.id,
        authorId: null,
        parentCommentId: null,
        body: "Internal note",
        mentionedUserIds: [],
      });
    }

    expect(await store.triage.deleteIssues([])).toBe(0);
    expect(await store.triage.deleteIssues([doomed.id, crypto.randomUUID()])).toBe(1);
    expect(await store.issues.get(doomed.id)).toBeNull();
    expect(await store.triage.listEvents(doomed.id)).toEqual([]);
    expect(
      await store.issues.findByIdempotencyKey(project.id, { key: "triage-del-idem", since: new Date(0) }),
    ).toBeNull();
    if (store.collaboration) {
      expect(await store.collaboration.listComments(doomed.id)).toEqual([]);
    }
    expect((await store.issues.get(dup.id))?.duplicateOf).toBeNull();
  });
}

function featureTests(get: () => StoreWith<"features">) {
  it("creates a feature under review, and counts the requests attached", async () => {
    const store = get();
    const project = await newProject(store);
    const feature = await store.features.create({ projectId: project.id, title: "Dark mode", description: null });
    expect(feature).toMatchObject({
      projectId: project.id,
      title: "Dark mode",
      description: null,
      status: "under_review",
    });
    expect(await store.features.get(feature.id)).toEqual(feature);
    const request = await newIssue(store, project.id, { kind: "feature", screenshotKey: null });
    await store.features.attach(request.id, feature.id);
    expect((await store.issues.get(request.id))?.featureId).toBe(feature.id);
    const [listed] = await store.features.listForProject(project.id);
    expect(listed).toMatchObject({ id: feature.id, requestCount: 1 });
    expect(await store.features.listForProject(project.id, request.createdAt.getTime() + 1)).toMatchObject([
      { id: feature.id, requestCount: 0 },
    ]);
    await store.features.attach(request.id, null);
    expect((await store.issues.get(request.id))?.featureId).toBeNull();
  });

  it("updates what it is given", async () => {
    const store = get();
    const project = await newProject(store);
    const feature = await store.features.create({
      projectId: project.id,
      title: "A",
      description: "x",
      status: "planned",
    });
    const updated = await store.features.update(feature.id, { status: "shipped", description: null });
    expect(updated).toMatchObject({ title: "A", description: null, status: "shipped" });
    expect(await store.features.update(crypto.randomUUID(), { title: "x" })).toBeNull();
  });

  it("merges one feature into another, requests and all", async () => {
    const store = get();
    const project = await newProject(store);
    const from = await store.features.create({ projectId: project.id, title: "Dark", description: null });
    const into = await store.features.create({ projectId: project.id, title: "Dark mode", description: null });
    const request = await newIssue(store, project.id, { kind: "feature", screenshotKey: null });
    await store.features.attach(request.id, from.id);
    await store.features.merge(from.id, into.id);
    expect(await store.features.get(from.id)).toBeNull();
    expect((await store.issues.get(request.id))?.featureId).toBe(into.id);
  });

  it("keeps the target's words and whether it is public when merging", async () => {
    const store = get();
    const project = await newProject(store);
    for (const isPublic of [true, false]) {
      const from = await store.features.create({
        projectId: project.id,
        title: "Internal name",
        description: "Not for the public",
        isPublic: !isPublic,
      });
      const target = { title: "Dark mode", description: isPublic ? null : "Ours", isPublic };
      const into = await store.features.create({ projectId: project.id, ...target });
      await store.features.merge(from.id, into.id);
      expect(await store.features.get(into.id)).toMatchObject(target);
    }
  });

  it("refuses to attach a request to a feature that is gone", async () => {
    const store = get();
    const project = await newProject(store);
    const feature = await store.features.create({ projectId: project.id, title: "Dark mode", description: null });
    const request = await newIssue(store, project.id, { kind: "feature", screenshotKey: null });
    await store.features.delete(feature.id);
    await expect(store.features.attach(request.id, feature.id)).rejects.toThrow();
    expect((await store.issues.get(request.id))?.featureId).toBeNull();
  });

  it("sends a deleted feature's requests back to waiting", async () => {
    const store = get();
    const project = await newProject(store);
    const feature = await store.features.create({ projectId: project.id, title: "Dark mode", description: null });
    const request = await newIssue(store, project.id, { kind: "feature", screenshotKey: null });
    await store.features.attach(request.id, feature.id);
    await store.features.delete(feature.id);
    expect(await store.features.get(feature.id)).toBeNull();
    expect((await store.issues.get(request.id))?.featureId).toBeNull();
  });

  it("filters and counts a project's issues by featureId", async () => {
    const store = get();
    const project = await newProject(store);
    const first = await store.features.create({ projectId: project.id, title: "Dark mode", description: null });
    const second = await store.features.create({ projectId: project.id, title: "CSV export", description: null });
    const older = await newIssue(store, project.id, {
      kind: "feature",
      screenshotKey: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    });
    const newer = await newIssue(store, project.id, {
      kind: "feature",
      screenshotKey: null,
      createdAt: new Date("2026-01-02T00:00:00.000Z"),
    });
    const elsewhere = await newIssue(store, project.id, { kind: "feature", screenshotKey: null });
    await newIssue(store, project.id, { kind: "feature", screenshotKey: null });
    await newIssue(store, project.id);

    await store.features.attach(older.id, first.id);
    await store.features.attach(newer.id, first.id);
    await store.features.attach(elsewhere.id, second.id);

    const listed = await store.issues.listForProject(project.id, { featureId: first.id });
    expect(listed.map((r) => r.id)).toEqual([newer.id, older.id]);
    expect(await store.issues.countForProject(project.id, { featureId: first.id })).toBe(2);

    const page1 = await store.issues.listForProject(project.id, { featureId: first.id, limit: 1 });
    expect(page1.map((r) => r.id)).toEqual([newer.id]);
    const page2 = await store.issues.listForProject(project.id, {
      featureId: first.id,
      limit: 1,
      after: page1[0],
    });
    expect(page2.map((r) => r.id)).toEqual([older.id]);

    expect(await store.issues.listForProject(project.id, { featureId: crypto.randomUUID() })).toEqual([]);
    expect(await store.issues.countForProject(project.id, { featureId: crypto.randomUUID() })).toBe(0);

    // Unattached filtering (featureId: null) across list, summaries, count, and countByStatus
    const unattachedList = await store.issues.listForProject(project.id, { kind: "feature", featureId: null });
    expect(unattachedList).toHaveLength(1);
    expect(unattachedList[0]?.featureId).toBeNull();
    const unattachedSummaries = await store.issues.listSummariesForProject(project.id, {
      kind: "feature",
      featureId: null,
    });
    expect(unattachedSummaries.map((r) => r.id)).toEqual(unattachedList.map((r) => r.id));
    expect(await store.issues.countForProject(project.id, { kind: "feature", featureId: null })).toBe(1);
    const unattachedCounts = await store.issues.countByStatus(project.id, { kind: "feature", featureId: null });
    expect(unattachedCounts.new).toBe(1);

    // Detaching a request returns it to the unattached pool
    await store.features.attach(older.id, null);
    expect(await store.issues.countForProject(project.id, { kind: "feature", featureId: null })).toBe(2);
    expect(
      (await store.issues.listSummariesForProject(project.id, { kind: "feature", featureId: null })).map((r) => r.id),
    ).toContain(older.id);
  });

  it("attaches and detaches many requests in one call, skipping an empty list", async () => {
    const store = get();
    const project = await newProject(store);
    const feature = await store.features.create({ projectId: project.id, title: "Batch attach", description: null });
    const a = await newIssue(store, project.id, { kind: "feature", screenshotKey: null });
    const b = await newIssue(store, project.id, { kind: "feature", screenshotKey: null });
    const untouched = await newIssue(store, project.id, { kind: "feature", screenshotKey: null });

    await store.features.attachMany([], feature.id);
    expect(await store.issues.countForProject(project.id, { featureId: feature.id })).toBe(0);

    await store.features.attachMany([a.id, b.id, a.id, crypto.randomUUID()], feature.id);
    expect((await store.issues.get(a.id))?.featureId).toBe(feature.id);
    expect((await store.issues.get(b.id))?.featureId).toBe(feature.id);
    expect((await store.issues.get(untouched.id))?.featureId).toBeNull();
    expect(await store.issues.countForProject(project.id, { featureId: feature.id })).toBe(2);

    await store.features.attachMany([a.id, b.id], null);
    expect((await store.issues.get(a.id))?.featureId).toBeNull();
    expect((await store.issues.get(b.id))?.featureId).toBeNull();
    expect(await store.issues.countForProject(project.id, { featureId: feature.id })).toBe(0);

    await store.features.attachMany([], null);
  });

  it("manages project portal settings and enforces unique portal slugs", async () => {
    const store = get();
    const first = await newProject(store);
    const second = await newProject(store);
    const slug = `acme-${unique()}`;

    expect(first).toMatchObject({
      portalEnabled: false,
      portalSlug: null,
      portalShowDeclined: false,
      portalAllowSubmissions: false,
      portalAllowComments: false,
    });
    expect(await store.projects.getByPortalSlug(slug)).toBeNull();

    const updated = await store.projects.update(first.id, {
      portalEnabled: true,
      portalSlug: slug,
      portalShowDeclined: true,
      portalAllowSubmissions: true,
      portalAllowComments: true,
    });
    expect(updated).toMatchObject({
      portalEnabled: true,
      portalSlug: slug,
      portalShowDeclined: true,
      portalAllowSubmissions: true,
      portalAllowComments: true,
    });
    expect((await store.projects.getByPortalSlug(slug))?.id).toBe(first.id);

    // Updating the same project with its own slug succeeds
    expect((await store.projects.update(first.id, { portalSlug: slug }))?.portalSlug).toBe(slug);

    // Claiming the same slug on another project throws PortalSlugConflictError
    await expect(store.projects.update(second.id, { portalSlug: slug })).rejects.toMatchObject({
      name: "PortalSlugConflictError",
    });
  });

  it("stores, counts, migrates on merge, and deletes public feature comments", async () => {
    const store = get();
    const project = await newProject(store);
    const source = await store.features.create({
      projectId: project.id,
      title: "Source feature",
      description: null,
      isPublic: true,
    });
    const target = await store.features.create({
      projectId: project.id,
      title: "Target feature",
      description: null,
      isPublic: true,
    });

    const guest = await store.features.createComment({
      featureId: source.id,
      projectId: project.id,
      authorId: null,
      guestName: "Maya",
      guestEmail: "maya@example.com",
      parentCommentId: null,
      body: "Would love this!",
    });
    await new Promise((r) => setTimeout(r, 5));
    const reply = await store.features.createComment({
      featureId: source.id,
      projectId: project.id,
      authorId: null,
      guestName: null,
      guestEmail: null,
      parentCommentId: guest.id,
      body: "Planned for Q2!",
    });

    expect((await store.features.getComment(guest.id))?.body).toBe("Would love this!");
    expect((await store.features.listComments(source.id)).map((c) => c.id)).toEqual([guest.id, reply.id]);
    const listedBefore = await store.features.listPublicForProject(project.id);
    expect(listedBefore.find((f) => f.id === source.id)?.commentCount).toBe(2);
    expect(listedBefore.find((f) => f.id === target.id)?.commentCount).toBe(0);

    // Merging migrates comments to the target feature
    await store.features.merge(source.id, target.id);
    expect((await store.features.listComments(target.id)).map((c) => c.id)).toEqual([guest.id, reply.id]);
    const listedAfter = await store.features.listPublicForProject(project.id);
    expect(listedAfter.find((f) => f.id === target.id)?.commentCount).toBe(2);

    // Deleting a parent comment cascades to its replies
    await store.features.deleteComment(guest.id);
    expect(await store.features.listComments(target.id)).toEqual([]);
    const listedLast = await store.features.listPublicForProject(project.id);
    expect(listedLast.find((f) => f.id === target.id)?.commentCount).toBe(0);
    expect(await store.features.deleteComment(guest.id)).toBe(false);
  });

  it("lists only published features to the public, and starts every feature private", async () => {
    const store = get();
    const project = await newProject(store);
    const shown = await store.features.create({ projectId: project.id, title: "A", description: null, isPublic: true });
    const hidden = await store.features.create({ projectId: project.id, title: "B", description: null });
    expect([shown.isPublic, hidden.isPublic]).toEqual([true, false]);
    expect((await store.features.listPublicForProject(project.id)).map((f) => f.id)).toEqual([shown.id]);
    await store.features.update(shown.id, { isPublic: false });
    expect(await store.features.listPublicForProject(project.id)).toEqual([]);
  });

  it("counts requests and votes apart, in the Team's list and the public one", async () => {
    const store = get();
    const project = await newProject(store);
    const add = (title: string) =>
      store.features.create({ projectId: project.id, title, description: null, isPublic: true });
    const both = await add("requests and votes");
    const votesOnly = await add("votes only");
    const neither = await add("neither");
    const requests = [];
    for (const day of [1, 2, 3]) {
      requests.push(
        await newIssue(store, project.id, { kind: "feature", createdAt: new Date(`2026-01-0${day}T00:00:00Z`) }),
      );
    }
    await store.features.attachMany(
      requests.map((r) => r.id),
      both.id,
    );
    const vote = (featureId: string, voterHash: string) =>
      store.features.toggleVote({ projectId: project.id, featureId, voterHash, voterEmail: null, action: "vote" });
    for (const voter of ["a", "b", "c", "d"]) await vote(both.id, voter);
    for (const voter of ["a", "b"]) await vote(votesOnly.id, voter);

    const counts = (rows: Array<{ id: string; requestCount: number; voteCount: number }>) =>
      Object.fromEntries(rows.map((r) => [r.id, [r.requestCount, r.voteCount]]));
    const all = { [both.id]: [3, 4], [votesOnly.id]: [0, 2], [neither.id]: [0, 0] };
    expect(counts(await store.features.listForProject(project.id))).toEqual(all);
    expect(counts(await store.features.listPublicForProject(project.id))).toEqual(all);

    // only requests have an age limit
    const since = new Date("2026-01-02T00:00:00Z").getTime();
    const recent = { ...all, [both.id]: [2, 4] };
    expect(counts(await store.features.listForProject(project.id, since))).toEqual(recent);
    expect(counts(await store.features.listPublicForProject(project.id, null, since))).toEqual(recent);

    const voted = async (voter: string | null) =>
      (await store.features.listPublicForProject(project.id, voter)).filter((f) => f.voted).map((f) => f.id);
    expect((await voted("a")).sort()).toEqual([both.id, votesOnly.id].sort());
    expect(await voted("d")).toEqual([both.id]);
    expect(await voted(null)).toEqual([]);
  });

  it("counts one vote per voter, whatever email comes with it", async () => {
    const store = get();
    const project = await newProject(store);
    const feature = await store.features.create({ projectId: project.id, title: "Dark mode", description: null });
    const vote = (voterHash: string, action: FeatureVoteAction, voterEmail: string | null = null) =>
      store.features.toggleVote({ projectId: project.id, featureId: feature.id, voterHash, voterEmail, action });

    expect(await store.features.hasVoted(feature.id, "a")).toBe(false);
    expect(await vote("a", "toggle", "alice@example.com")).toEqual({ voted: true, voteCount: 1 });
    expect(await store.features.hasVoted(feature.id, "a")).toBe(true);
    expect(await vote("a", "vote", "alice@example.com")).toEqual({ voted: true, voteCount: 1 });
    // the same address from another browser is another voter, and tells nobody about the first
    expect(await vote("b", "vote", "Alice@Example.com ")).toEqual({ voted: true, voteCount: 2 });
    expect(await vote("c", "unvote")).toEqual({ voted: false, voteCount: 2 });
    expect(await vote("b", "toggle", "alice@example.com")).toEqual({ voted: false, voteCount: 1 });
    expect(await vote("a", "unvote")).toEqual({ voted: false, voteCount: 0 });
    expect(await store.features.countVotes(feature.id)).toBe(0);

    // the same vote arriving many times at once is one
    await Promise.all(Array.from({ length: 5 }, () => vote("d", "vote")));
    expect(await store.features.countVotes(feature.id)).toBe(1);

    // a feature gone since it was read
    await store.features.delete(feature.id);
    expect(await vote("a", "vote")).toBeNull();
  });

  it("keeps the emails voters leave, oldest vote first", async () => {
    const store = get();
    const project = await newProject(store);
    const feature = await store.features.create({ projectId: project.id, title: "Dark mode", description: null });
    const vote = async (voterHash: string, voterEmail: string | null) => {
      await store.features.toggleVote({
        projectId: project.id,
        featureId: feature.id,
        voterHash,
        voterEmail,
        action: "vote",
      });
      // so no two votes share a createdAt
      await new Promise((r) => setTimeout(r, 3));
    };
    await vote("a", null);
    await vote("b", "bob@example.com");
    await vote("c", null);
    await vote("d", "Bob@Example.com");
    // added to a vote that had none, and not over one that did
    await vote("a", "Ann@Example.com");
    await vote("b", "other@example.com");
    expect((await store.features.listEmailVotes(feature.id)).map((v) => [v.voterHash, v.voterEmail])).toEqual([
      ["a", "ann@example.com"],
      ["b", "bob@example.com"],
      ["d", "bob@example.com"],
    ]);
  });

  it("moves a merged feature's votes over once each, with their emails and marks", async () => {
    const store = get();
    const project = await newProject(store);
    const [from, into] = [
      await store.features.create({ projectId: project.id, title: "Dark", description: null }),
      await store.features.create({ projectId: project.id, title: "Dark mode", description: null }),
    ];
    const vote = (featureId: string, voterHash: string, voterEmail: string | null = null) =>
      store.features.toggleVote({ projectId: project.id, featureId, voterHash, voterEmail, action: "vote" });
    await vote(into.id, "both");
    await vote(from.id, "both");
    await vote(from.id, "bob", "bob@example.com");
    const [bob] = await store.features.listEmailVotes(from.id);
    const sentAt = new Date("2026-01-01T00:00:00Z");
    expect(await store.features.claimVoteShippedEmail([bob?.id ?? ""], sentAt)).toBe(true);

    await store.features.merge(from.id, into.id);
    expect(await store.features.countVotes(into.id)).toBe(2);
    expect(await store.features.countVotes(from.id)).toBe(0);
    expect(await store.features.listEmailVotes(into.id)).toMatchObject([
      { featureId: into.id, voterHash: "bob", voterEmail: "bob@example.com", shippedEmailSentAt: sentAt },
    ]);
  });

  it("merges while people vote on both features, losing no vote it counted", async () => {
    const store = get();
    const project = await newProject(store);
    for (let round = 0; round < 5; round++) {
      const [from, into] = [
        await store.features.create({ projectId: project.id, title: "Dark", description: null }),
        await store.features.create({ projectId: project.id, title: "Dark mode", description: null }),
      ];
      const vote = (featureId: string, voterHash: string) =>
        store.features.toggleVote({ projectId: project.id, featureId, voterHash, voterEmail: null, action: "vote" });
      const voters = Array.from({ length: 8 }, (_, i) => `v${i}`);
      for (const voter of voters) await vote(from.id, voter);
      const late = ["x", "y"];
      const [, ...cast] = await Promise.all([
        store.features.merge(from.id, into.id),
        ...late.map((voter) => vote(from.id, voter)),
        ...voters.slice(5).map((voter) => vote(into.id, voter)),
      ]);
      // a vote on the merged feature either counted, and moved, or was refused
      const counted = cast.slice(0, late.length).filter((r) => r !== null).length;
      expect(await store.features.countVotes(into.id)).toBe(voters.length + counted);
    }
  });

  it("claims a voter's shipped email once, all of their votes or none", async () => {
    const store = get();
    const project = await newProject(store);
    const feature = await store.features.create({ projectId: project.id, title: "Dark mode", description: null });
    for (const voterHash of ["a", "b"]) {
      await store.features.toggleVote({
        projectId: project.id,
        featureId: feature.id,
        voterHash,
        voterEmail: "bob@example.com",
        action: "vote",
      });
    }
    const [a, b] = (await store.features.listEmailVotes(feature.id)).map((v) => v.id);
    if (!a || !b) throw new Error("expected two votes");
    const at = new Date("2026-01-01T00:00:00Z");
    expect(await store.features.claimVoteShippedEmail([], at)).toBe(false);
    expect(await store.features.claimVoteShippedEmail([a, crypto.randomUUID()], at)).toBe(false);
    expect(await store.features.claimVoteShippedEmail([a], at)).toBe(true);
    expect(await store.features.claimVoteShippedEmail([a, b], new Date())).toBe(false);
    // only the attempt that made a mark takes it back
    await store.features.releaseVoteShippedEmail([a], new Date());
    expect(await store.features.claimVoteShippedEmail([a], new Date())).toBe(false);
    await store.features.releaseVoteShippedEmail([a, b], at);
    expect(await store.features.claimVoteShippedEmail([a, b], at)).toBe(true);
  });

  it("counts a feature's requests by featureId as its listing does", async () => {
    const store = get();
    const project = await newProject(store);
    const busy = await store.features.create({ projectId: project.id, title: "Busy", description: null });
    const quiet = await store.features.create({ projectId: project.id, title: "Quiet", description: null });
    const empty = await store.features.create({ projectId: project.id, title: "Empty", description: null });
    const busyRequests = await Promise.all(
      [0, 1, 2].map(() => newIssue(store, project.id, { kind: "feature", screenshotKey: null })),
    );
    const quietRequest = await newIssue(store, project.id, { kind: "feature", screenshotKey: null });
    await newIssue(store, project.id, { kind: "feature", screenshotKey: null });
    await newIssue(store, project.id);
    await store.features.attachMany(
      busyRequests.map((r) => r.id),
      busy.id,
    );
    await store.features.attach(quietRequest.id, quiet.id);

    const listed = await store.features.listForProject(project.id);
    expect(Object.fromEntries(listed.map((f) => [f.id, f.requestCount]))).toEqual({
      [busy.id]: 3,
      [quiet.id]: 1,
      [empty.id]: 0,
    });
    for (const feature of listed) {
      expect(await store.issues.countForProject(project.id, { featureId: feature.id })).toBe(feature.requestCount);
    }
  });

  it("refuses to attach many requests to a feature that is gone", async () => {
    const store = get();
    const project = await newProject(store);
    const feature = await store.features.create({ projectId: project.id, title: "Gone", description: null });
    const a = await newIssue(store, project.id, { kind: "feature", screenshotKey: null });
    const b = await newIssue(store, project.id, { kind: "feature", screenshotKey: null });
    await store.features.delete(feature.id);

    await expect(store.features.attachMany([a.id, b.id], feature.id)).rejects.toThrow();
    expect((await store.issues.get(a.id))?.featureId).toBeNull();
    expect((await store.issues.get(b.id))?.featureId).toBeNull();
  });
}

function integrationTests(get: () => StoreWith<"integrations">) {
  async function connected(store: StoreWith<"integrations">) {
    const teamId = await newTeamId(store);
    const conn = await store.integrations.saveConnection({
      teamId,
      provider: "github",
      externalId: `inst-${unique()}`,
      label: "acme",
      auth: "app",
      credentials: null,
    });
    const project = await newProject(store, teamId);
    return { teamId, conn, project };
  }

  it("saves a connection active, and saving again reconnects it", async () => {
    const store = get();
    const { teamId, conn } = await connected(store);
    expect(conn).toMatchObject({ teamId, provider: "github", status: "active", credentials: null });
    await store.integrations.setConnectionStatus(conn.id, "needs_reauth");
    expect((await store.integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    const { teamId: team, provider, externalId, auth, credentials } = conn;
    const again = await store.integrations.saveConnection({
      teamId: team,
      provider,
      externalId,
      auth,
      credentials,
      label: "acme-inc",
    });
    expect(again).toMatchObject({ id: conn.id, label: "acme-inc", status: "active" });
    expect((await store.integrations.listConnections(teamId)).map((c) => c.id)).toEqual([conn.id]);
  });

  it("keeps one destination per project and provider, paused ones only on request", async () => {
    const store = get();
    const { conn, project } = await connected(store);
    const config = { owner: "acme", repo: "web", labels: [] };
    await store.integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "github",
      config,
      enabled: true,
    });
    const paused = await store.integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "github",
      config: { ...config, repo: "app" },
      enabled: false,
    });
    expect(await store.integrations.listDestinations(project.id)).toEqual([paused]);
    expect(await store.integrations.deliveryTargets(project.id, { includePaused: false })).toEqual([]);
    const [target] = await store.integrations.deliveryTargets(project.id, { includePaused: true });
    expect(target?.destination).toEqual(paused);
    expect(target?.connection.id).toBe(conn.id);
    await store.integrations.deleteDestination(project.id, "github");
    expect(await store.integrations.listDestinations(project.id)).toEqual([]);
  });

  it("lists which projects use each connection in listConnections", async () => {
    const store = get();
    const { teamId, conn, project } = await connected(store);
    const second = await store.projects.create({
      teamId,
      name: "Alpha App",
      key: `pk_${crypto.randomUUID().slice(0, 8)}` as never,
      allowedOrigins: [],
    });

    expect((await store.integrations.listConnections(teamId))[0]?.usedByProjects).toEqual([]);

    const config = { owner: "acme", repo: "web", labels: [] };
    await store.integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "github",
      config,
      enabled: true,
    });
    await store.integrations.saveDestination({
      projectId: second.id,
      connectionId: conn.id,
      provider: "github",
      config,
      enabled: false,
    });

    const expected = [
      { id: project.id, name: project.name },
      { id: second.id, name: second.name },
    ].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    expect((await store.integrations.listConnections(teamId))[0]?.usedByProjects).toEqual(expected);

    await store.integrations.deleteDestination(second.id, "github");
    expect((await store.integrations.listConnections(teamId))[0]?.usedByProjects).toEqual([
      { id: project.id, name: project.name },
    ]);
  });

  it("keeps a webhook per endpoint, several to a project, each replaced and removed on its own", async () => {
    const store = get();
    const { teamId, project } = await connected(store);
    const endpoint = (n: number) =>
      store.integrations.saveConnection({
        teamId,
        provider: "webhook",
        externalId: `wh_${n}`,
        label: `hooks.example.com/…000${n}`,
        auth: "secret",
        credentials: null,
      });
    const [a, b] = [await endpoint(1), await endpoint(2)];
    const save = (connectionId: string, config: { events?: Array<"issue.created" | "issue.status_changed"> }) =>
      store.integrations.saveDestination({
        projectId: project.id,
        connectionId,
        provider: "webhook",
        config,
        enabled: true,
      });

    const first = await save(a.id, {});
    const second = await save(b.id, { events: ["issue.status_changed"] });
    expect(first.id).not.toBe(second.id);
    // Saving one again replaces it, not the other.
    const again = await save(a.id, { events: ["issue.created", "issue.status_changed"] });
    expect(again.id).toBe(first.id);
    const listed = await store.integrations.listDestinations(project.id);
    expect(listed.map((d) => d.connectionId).sort()).toEqual([a.id, b.id].sort());
    expect(listed.find((d) => d.id === first.id)?.config).toEqual({
      events: ["issue.created", "issue.status_changed"],
    });
    expect(listed.find((d) => d.id === second.id)?.config).toEqual({ events: ["issue.status_changed"] });

    await store.integrations.deleteDestination(project.id, "webhook", second.id);
    expect((await store.integrations.listDestinations(project.id)).map((d) => d.id)).toEqual([first.id]);
    await save(b.id, {});
    await store.integrations.deleteDestination(project.id, "webhook");
    expect(await store.integrations.listDestinations(project.id)).toEqual([]);
  });

  it("still keeps one tracker per project beside several webhooks", async () => {
    const store = get();
    const { teamId, conn, project } = await connected(store);
    const hook = await store.integrations.saveConnection({
      teamId,
      provider: "webhook",
      externalId: "wh_1",
      label: "hooks.example.com",
      auth: "secret",
      credentials: null,
    });
    await store.integrations.saveDestination({
      projectId: project.id,
      connectionId: hook.id,
      provider: "webhook",
      config: {},
      enabled: true,
    });
    const config = { owner: "acme", repo: "web", labels: [] };
    await store.integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "github",
      config,
      enabled: true,
    });
    const replaced = await store.integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "github",
      config: { ...config, repo: "app" },
      enabled: true,
    });
    const listed = await store.integrations.listDestinations(project.id);
    expect(listed.filter((d) => d.provider === "github")).toEqual([replaced]);
    expect(listed.filter((d) => d.provider === "webhook")).toHaveLength(1);
  });

  it("counts a webhook's reports that failed for good, pauses it at the limit, and Resume starts over", async () => {
    const store = get();
    const { teamId, project } = await connected(store);
    const hook = await store.integrations.saveConnection({
      teamId,
      provider: "webhook",
      externalId: "wh_health",
      label: "hooks.example.com",
      auth: "secret",
      credentials: null,
    });
    const save = (enabled: boolean) =>
      store.integrations.saveDestination({
        projectId: project.id,
        connectionId: hook.id,
        provider: "webhook",
        config: {},
        enabled,
      });
    const dest = await save(true);
    expect(dest).toMatchObject({ failureStreak: 0, autoPaused: null, failureAlertAt: null });

    const now = new Date("2026-12-16T10:00:00.000Z");
    const fail = (error: string) =>
      store.integrations.recordWebhookOutcome(dest.id, { ok: false, error }, { pauseAfter: 3, now });
    expect(await fail("HTTP 500")).toMatchObject({ enabled: true, failureStreak: 1, paused: false });
    // Any report sent starts the count over.
    expect(await store.integrations.recordWebhookOutcome(dest.id, { ok: true }, { pauseAfter: 3, now })).toMatchObject({
      failureStreak: 0,
      paused: false,
    });
    await fail("HTTP 500");
    await fail("HTTP 502");
    const paused = await fail("HTTP 503");
    expect(paused).toMatchObject({
      enabled: false,
      failureStreak: 3,
      autoPaused: { at: now, failures: 3, lastError: "HTTP 503" },
      paused: true,
    });
    expect(await store.integrations.deliveryTargets(project.id, { includePaused: false })).toEqual([]);
    // Paused already: counted, not paused again.
    expect(await fail("HTTP 504")).toMatchObject({ failureStreak: 4, paused: false, autoPaused: { failures: 3 } });

    // Saved still paused (a change of events), the reason stays; Resume clears it.
    expect(await save(false)).toMatchObject({
      enabled: false,
      failureStreak: 4,
      autoPaused: { lastError: "HTTP 503" },
    });
    expect(await save(true)).toMatchObject({ enabled: true, failureStreak: 0, autoPaused: null });
    expect(await store.integrations.recordWebhookOutcome("missing", { ok: true }, { pauseAfter: 3, now })).toBeNull();
  });

  it("lets one failure email a day through per webhook", async () => {
    const store = get();
    const { teamId, project } = await connected(store);
    const endpoint = (n: number) =>
      store.integrations.saveConnection({
        teamId,
        provider: "webhook",
        externalId: `wh_alert_${n}`,
        label: "hooks.example.com",
        auth: "secret",
        credentials: null,
      });
    const save = async (n: number) =>
      store.integrations.saveDestination({
        projectId: project.id,
        connectionId: (await endpoint(n)).id,
        provider: "webhook",
        config: {},
        enabled: true,
      });
    const [a, b] = [await save(1), await save(2)];
    const t0 = new Date("2026-12-16T10:00:00.000Z");
    const later = (hours: number) => new Date(t0.getTime() + hours * 3_600_000);
    expect(await store.integrations.claimFailureAlert(a.id, t0)).toBe(true);
    expect(await store.integrations.claimFailureAlert(a.id, later(1))).toBe(false);
    expect(await store.integrations.claimFailureAlert(a.id, later(23.9))).toBe(false);
    // Each endpoint has its own day.
    expect(await store.integrations.claimFailureAlert(b.id, later(1))).toBe(true);
    expect(await store.integrations.claimFailureAlert(a.id, later(24))).toBe(true);
    expect((await store.integrations.listDestinations(project.id)).find((d) => d.id === a.id)?.failureAlertAt).toEqual(
      later(24),
    );
    expect(await store.integrations.claimFailureAlert("missing", t0)).toBe(false);
  });

  async function delivering(store: StoreWith<"integrations">) {
    const { conn, project } = await connected(store);
    const dest = await store.integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "github",
      config: { owner: "acme", repo: "web", labels: [] },
      enabled: true,
    });
    const issue = await newIssue(store, project.id);
    return { issue, claim: { issueId: issue.id, destinationId: dest.id, provider: "github" as const } };
  }

  it("claims a delivery once, unless retrying one that failed, and records its outcome", async () => {
    const store = get();
    const { issue, claim } = await delivering(store);
    const now = new Date();
    const row = must(await store.integrations.claimDelivery({ ...claim, retry: false, now }));
    expect(row).toMatchObject({ status: "pending", attempts: 1 });
    expect(await store.integrations.claimDelivery({ ...claim, retry: false, now })).toBeNull();

    const failed = await store.integrations.finishDelivery(row, { ok: false, error: "down" });
    expect(failed).toMatchObject({ status: "failed", error: "down", attempts: 1 });
    // Without retry a failure stays failed: only a retry sends again.
    expect(await store.integrations.claimDelivery({ ...claim, retry: false, now })).toBeNull();

    const again = must(await store.integrations.claimDelivery({ ...claim, retry: true, now }));
    expect(again).toMatchObject({ id: row.id, status: "pending", error: null, attempts: 2 });
    const sent = await store.integrations.finishDelivery(again, { ok: true, externalId: "42", url: "https://gh/42" });
    expect(sent).toMatchObject({ status: "sent", externalId: "42", externalUrl: "https://gh/42", attempts: 2 });
    expect(await store.integrations.listDeliveries(issue.id)).toEqual([sent]);
    // A retry never files the same report twice.
    expect(await store.integrations.claimDelivery({ ...claim, retry: true, now })).toBeNull();
  });

  it("batch-loads deliveries for multiple issues", async () => {
    const store = get();
    const { issue: first, claim: firstClaim } = await delivering(store);
    const second = await newIssue(store, first.projectId);
    const third = await newIssue(store, first.projectId);
    const now = new Date();

    expect(await store.integrations.listDeliveriesForIssues([])).toEqual([]);
    expect(await store.integrations.listDeliveriesForIssues([first.id, second.id])).toEqual([]);

    const d1 = must(await store.integrations.claimDelivery({ ...firstClaim, retry: false, now }));
    const d1Sent = must(
      await store.integrations.finishDelivery(d1, { ok: true, externalId: "1", url: "https://gh/1" }),
    );
    const d2 = must(
      await store.integrations.claimDelivery({
        ...firstClaim,
        issueId: second.id,
        retry: false,
        now,
      }),
    );
    const d2Failed = must(await store.integrations.finishDelivery(d2, { ok: false, error: "boom" }));

    const batch = await store.integrations.listDeliveriesForIssues([first.id, second.id, third.id, first.id]);
    expect(batch).toHaveLength(2);
    expect(batch).toEqual(expect.arrayContaining([d1Sent, d2Failed]));
  });

  it("filters issues by failed_delivery and excludes sent or disconnected destination failures", async () => {
    const store = get();
    const { issue: sentIssue, claim: baseClaim } = await delivering(store);
    const failedIssue = await newIssue(store, sentIssue.projectId);
    const plainIssue = await newIssue(store, sentIssue.projectId);
    const now = new Date();

    const dSent = must(await store.integrations.claimDelivery({ ...baseClaim, retry: false, now }));
    await store.integrations.finishDelivery(dSent, { ok: true, externalId: "1", url: "https://gh/1" });

    const dFailed = must(
      await store.integrations.claimDelivery({ ...baseClaim, issueId: failedIssue.id, retry: false, now }),
    );
    await store.integrations.finishDelivery(dFailed, { ok: false, error: "502 Bad Gateway" });

    expect(
      (await store.issues.listForProject(sentIssue.projectId, { filter: "failed_delivery" })).map((r) => r.id),
    ).toEqual([failedIssue.id]);
    expect(
      (await store.issues.listSummariesForProject(sentIssue.projectId, { filter: "failed_delivery" })).map((r) => r.id),
    ).toEqual([failedIssue.id]);
    expect(await store.issues.countForProject(sentIssue.projectId, { filter: "failed_delivery" })).toBe(1);
    expect(plainIssue.id).not.toBe(failedIssue.id);

    // Deleting the destination clears destinationId on the delivery; disconnected failures are excluded.
    await store.integrations.deleteDestination(sentIssue.projectId, "github");
    expect(await store.issues.listForProject(sentIssue.projectId, { filter: "failed_delivery" })).toEqual([]);
    expect(await store.issues.listSummariesForProject(sentIssue.projectId, { filter: "failed_delivery" })).toEqual([]);
    expect(await store.issues.countForProject(sentIssue.projectId, { filter: "failed_delivery" })).toBe(0);
  });

  it("refuses a retry while the delivery is in flight, until its lease runs out", async () => {
    const store = get();
    const { claim } = await delivering(store);
    const t0 = new Date();
    const first = must(await store.integrations.claimDelivery({ ...claim, retry: true, now: t0 }));
    // Two retries at once (a double click, two people): only one sends.
    expect(await store.integrations.claimDelivery({ ...claim, retry: true, now: t0 })).toBeNull();
    const soon = new Date(t0.getTime() + DELIVERY_LEASE_MS - 1000);
    expect(await store.integrations.claimDelivery({ ...claim, retry: true, now: soon })).toBeNull();

    // The attempt that claimed it never finished (a crash): past the lease, a
    // retry may claim it again.
    const late = new Date(t0.getTime() + DELIVERY_LEASE_MS + 1000);
    const second = must(await store.integrations.claimDelivery({ ...claim, retry: true, now: late }));
    expect(second).toMatchObject({ id: first.id, status: "pending", attempts: 2 });
    // The first attempt, should it finish after all, no longer owns it.
    expect(await store.integrations.finishDelivery(first, { ok: false, error: "slow" })).toBeNull();
    expect(
      await store.integrations.finishDelivery(second, { ok: true, externalId: "7", url: "https://gh/7" }),
    ).toMatchObject({
      status: "sent",
      externalId: "7",
    });
  });

  it("puts a failed delivery on the retry schedule, which only the retry job follows", async () => {
    const store = get();
    const { issue, claim } = await delivering(store);
    const t0 = new Date(Date.now() - 60 * 60_000);
    const at = (ms: number) => new Date(t0.getTime() + ms);
    const mine = async (now: Date) =>
      (await store.integrations.dueDeliveries(now, 100)).filter((d) => d.issueId === issue.id);

    // The job never starts a delivery: one that doesn't exist stays so.
    expect(await store.integrations.claimDelivery({ ...claim, retry: true, scheduled: true, now: t0 })).toBeNull();
    expect(await store.integrations.listDeliveries(issue.id)).toEqual([]);

    const first = must(await store.integrations.claimDelivery({ ...claim, retry: false, now: t0 }));
    expect(first).toMatchObject({ nextAttemptAt: null, autoAttempts: 0 });
    const failed = must(
      await store.integrations.finishDelivery(first, { ok: false, error: "502", retryAt: at(60_000) }),
    );
    expect(failed).toMatchObject({ status: "failed", nextAttemptAt: at(60_000), autoAttempts: 0 });

    // Not due yet.
    expect(await mine(at(59_000))).toEqual([]);
    expect(
      await store.integrations.claimDelivery({ ...claim, retry: true, scheduled: true, now: at(59_000) }),
    ).toBeNull();
    // Due.
    expect(await mine(at(60_000))).toEqual([{ issueId: issue.id, destinationId: claim.destinationId }]);
    const second = must(
      await store.integrations.claimDelivery({ ...claim, retry: true, scheduled: true, now: at(61_000) }),
    );
    expect(second).toMatchObject({ status: "pending", attempts: 2, autoAttempts: 1, nextAttemptAt: null });
    expect(await mine(at(62_000))).toEqual([]);

    // Failed for good: no retryAt. The job leaves it; a Retry by hand takes it
    // and starts the schedule over.
    const final = must(await store.integrations.finishDelivery(second, { ok: false, error: "404" }));
    expect(final).toMatchObject({ status: "failed", nextAttemptAt: null, autoAttempts: 1 });
    expect(await mine(at(365 * 24 * 3_600_000))).toEqual([]);
    expect(
      await store.integrations.claimDelivery({ ...claim, retry: true, scheduled: true, now: at(120_000) }),
    ).toBeNull();
    const manual = must(await store.integrations.claimDelivery({ ...claim, retry: true, now: at(120_000) }));
    expect(manual).toMatchObject({ attempts: 3, autoAttempts: 0 });
    const sent = must(
      await store.integrations.finishDelivery(manual, { ok: true, externalId: "9", url: "https://gh/9" }),
    );
    expect(sent).toMatchObject({ status: "sent", nextAttemptAt: null });
    expect(await mine(at(365 * 24 * 3_600_000))).toEqual([]);
  });

  it("has the retry job pick up a delivery whose attempt died, but nothing for a paused destination", async () => {
    const store = get();
    const { issue, claim } = await delivering(store);
    const t0 = new Date(Date.now() - 2 * DELIVERY_LEASE_MS);
    const mine = async (now: Date) =>
      (await store.integrations.dueDeliveries(now, 100)).filter((d) => d.issueId === issue.id);
    must(await store.integrations.claimDelivery({ ...claim, retry: false, now: t0 }));

    // Still in flight.
    expect(await mine(new Date(t0.getTime() + DELIVERY_LEASE_MS - 1000))).toEqual([]);
    const late = new Date(t0.getTime() + DELIVERY_LEASE_MS + 1000);
    expect(await mine(late)).toEqual([{ issueId: issue.id, destinationId: claim.destinationId }]);

    const [target] = await store.integrations.deliveryTargets(issue.projectId, { includePaused: true });
    // what saveDestination takes: the Convex store's validators refuse the rest
    const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...dest } = must(target).destination;
    await store.integrations.saveDestination({ ...dest, enabled: false });
    expect(await mine(late)).toEqual([]);
  });

  it("never lets a late outcome overwrite a sent delivery", async () => {
    const store = get();
    const { issue, claim } = await delivering(store);
    const row = must(await store.integrations.claimDelivery({ ...claim, retry: false, now: new Date() }));
    const sent = await store.integrations.finishDelivery(row, { ok: true, externalId: "42", url: "https://gh/42" });
    expect(sent).toMatchObject({ status: "sent", attempts: 1 });
    // The same attempt reporting twice, or reporting a failure late.
    expect(await store.integrations.finishDelivery(row, { ok: false, error: "timeout" })).toBeNull();
    expect(
      await store.integrations.finishDelivery({ id: crypto.randomUUID(), attempts: 1 }, { ok: false, error: "x" }),
    ).toBeNull();
    expect(await store.integrations.listDeliveries(issue.id)).toEqual([sent]);
  });

  it("finds a sent delivery by where its ticket lives", async () => {
    const store = get();
    const { issue, claim } = await delivering(store);
    const url = `https://github.com/acme/web/issues/${unique()}`;
    const row = must(await store.integrations.claimDelivery({ ...claim, retry: false, now: new Date() }));
    // Not until it is sent.
    expect(await store.integrations.findSentDelivery("github", url)).toBeNull();
    const sent = must(await store.integrations.finishDelivery(row, { ok: true, externalId: "1", url }));
    expect(await store.integrations.findSentDelivery("github", url)).toEqual(sent);
    expect(sent.issueId).toBe(issue.id);
    expect(await store.integrations.findSentDelivery("azure-devops", url)).toBeNull();
    expect(await store.integrations.findSentDelivery("github", `${url}0`)).toBeNull();
  });

  it("finds a sent delivery by the id the tool gave its ticket", async () => {
    const store = get();
    const { issue, claim } = await delivering(store);
    const externalId = `linear-issue-${unique()}`;
    const row = must(await store.integrations.claimDelivery({ ...claim, retry: false, now: new Date() }));
    expect(await store.integrations.findSentDeliveryByExternalId("github", externalId)).toBeNull();
    const sent = must(
      await store.integrations.finishDelivery(row, { ok: true, externalId, url: "https://linear.app/a/issue/A-1/x" }),
    );
    expect(await store.integrations.findSentDeliveryByExternalId("github", externalId)).toEqual(sent);
    expect(sent.issueId).toBe(issue.id);
    expect(await store.integrations.findSentDeliveryByExternalId("azure-devops", externalId)).toBeNull();
    expect(await store.integrations.findSentDeliveryByExternalId("github", `${externalId}0`)).toBeNull();
    // Kept to one destination's when asked: the same id from another is not it.
    expect(await store.integrations.findSentDeliveryByExternalId("github", externalId, claim.destinationId)).toEqual(
      sent,
    );
    expect(await store.integrations.findSentDeliveryByExternalId("github", externalId, crypto.randomUUID())).toBeNull();
  });

  it("finds sent deliveries in batches by external URLs with empty, partial, and provider isolation", async () => {
    const store = get();
    expect(await store.integrations.findSentDeliveries("github", [])).toEqual([]);

    const first = await delivering(store);
    const second = await delivering(store);
    const pending = await delivering(store);
    const urlA = `https://github.com/acme/web/issues/${unique()}`;
    const urlB = `https://github.com/acme/web/issues/${unique()}`;
    const urlPending = `https://github.com/acme/web/issues/${unique()}`;
    const urlMissing = `https://github.com/acme/web/issues/${unique()}`;

    const rowA = must(await store.integrations.claimDelivery({ ...first.claim, retry: false, now: new Date() }));
    const sentA = must(await store.integrations.finishDelivery(rowA, { ok: true, externalId: "1", url: urlA }));
    const rowB = must(await store.integrations.claimDelivery({ ...second.claim, retry: false, now: new Date() }));
    const sentB = must(await store.integrations.finishDelivery(rowB, { ok: true, externalId: "2", url: urlB }));
    const rowPending = must(
      await store.integrations.claimDelivery({ ...pending.claim, retry: false, now: new Date() }),
    );
    await store.integrations.finishDelivery(rowPending, { ok: false, error: "boom" });

    // Partial match with duplicates and missing/failed URLs.
    const found = await store.integrations.findSentDeliveries("github", [urlA, urlMissing, urlB, urlPending, urlA]);
    expect(found).toHaveLength(2);
    expect(found).toEqual(expect.arrayContaining([sentA, sentB]));

    // Provider isolation: another provider returns nothing for these URLs.
    expect(await store.integrations.findSentDeliveries("azure-devops", [urlA, urlB])).toEqual([]);
    expect(await store.integrations.findSentDeliveries("github", [urlMissing])).toEqual([]);
  });

  it("finds sent deliveries in batches by external IDs with destinationId filtering and provider isolation", async () => {
    const store = get();
    expect(await store.integrations.findSentDeliveriesByExternalIds("github", [])).toEqual([]);

    const first = await delivering(store);
    const second = await delivering(store);
    const idA = `wrike-task-${unique()}`;
    const idB = `wrike-task-${unique()}`;
    const idMissing = `wrike-task-${unique()}`;

    const rowA = must(await store.integrations.claimDelivery({ ...first.claim, retry: false, now: new Date() }));
    const sentA = must(
      await store.integrations.finishDelivery(rowA, { ok: true, externalId: idA, url: `https://wrike.com/${idA}` }),
    );
    const rowB = must(await store.integrations.claimDelivery({ ...second.claim, retry: false, now: new Date() }));
    const sentB = must(
      await store.integrations.finishDelivery(rowB, { ok: true, externalId: idB, url: `https://wrike.com/${idB}` }),
    );

    // Without destinationId: returns both matching deliveries, ignoring missing and duplicates.
    const all = await store.integrations.findSentDeliveriesByExternalIds("github", [idA, idMissing, idB, idA]);
    expect(all).toHaveLength(2);
    expect(all).toEqual(expect.arrayContaining([sentA, sentB]));

    // With destinationId: returns only deliveries belonging to that destination.
    expect(
      await store.integrations.findSentDeliveriesByExternalIds("github", [idA, idB], first.claim.destinationId),
    ).toEqual([sentA]);
    expect(await store.integrations.findSentDeliveriesByExternalIds("github", [idA, idB], crypto.randomUUID())).toEqual(
      [],
    );

    // Provider isolation.
    expect(await store.integrations.findSentDeliveriesByExternalIds("azure-devops", [idA, idB])).toEqual([]);
  });

  it("swaps refreshed credentials in only over the ones they replace", async () => {
    const store = get();
    const teamId = await newTeamId(store);
    const identity = {
      teamId,
      provider: "linear" as const,
      externalId: `org-${unique()}`,
      label: "Acme",
      auth: "oauth" as const,
    };
    const first = asSealedCredentials("v1.first.pair");
    const conn = await store.integrations.saveConnection({ ...identity, credentials: first });
    await store.integrations.setConnectionStatus(conn.id, "needs_reauth");

    const refreshed = asSealedCredentials("v1.refreshed.pair");
    expect(await store.integrations.replaceCredentials(conn.id, first, refreshed)).toBe(true);
    // Status stays as it was: a refresh isn't a reconnect.
    expect(await store.integrations.getConnection(conn.id)).toMatchObject({
      credentials: refreshed,
      status: "needs_reauth",
    });
    // A second refresh of the same pair, landing after: the first one's stays.
    expect(await store.integrations.replaceCredentials(conn.id, first, asSealedCredentials("v1.late.pair"))).toBe(
      false,
    );
    expect((await store.integrations.getConnection(conn.id))?.credentials).toBe(refreshed);
    expect(await store.integrations.replaceCredentials(crypto.randomUUID(), null, refreshed)).toBe(false);
  });

  it("marks a connection only while it holds the credentials that were rejected", async () => {
    const store = get();
    const teamId = await newTeamId(store);
    const identity = {
      teamId,
      provider: "azure-devops" as const,
      externalId: `pat:org-${unique()}`,
      label: "org",
      auth: "pat" as const,
    };
    const old = asSealedCredentials("v1.old.token");
    const conn = await store.integrations.saveConnection({ ...identity, credentials: old });
    // Someone connects again while a call with the old token is in flight...
    await store.integrations.saveConnection({ ...identity, credentials: asSealedCredentials("v1.new.token") });
    // ...and that call's 401 lands after: the new token stays active.
    expect(await store.integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials: old })).toBe(false);
    expect((await store.integrations.getConnection(conn.id))?.status).toBe("active");

    const fresh = must(await store.integrations.getConnection(conn.id));
    expect(
      await store.integrations.setConnectionStatus(conn.id, "needs_reauth", { credentials: fresh.credentials }),
    ).toBe(true);
    expect((await store.integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(await store.integrations.setConnectionStatus(crypto.randomUUID(), "active")).toBe(false);
  });

  it("swaps a connection's credentials only while it holds the ones expected", async () => {
    const store = get();
    const teamId = await newTeamId(store);
    const old = asSealedCredentials("v1.old.pair");
    const conn = await store.integrations.saveConnection({
      teamId,
      provider: "jira",
      externalId: `cloud-${unique()}`,
      label: "acme",
      auth: "oauth",
      credentials: old,
    });
    const first = asSealedCredentials("v1.first.pair");
    expect(await store.integrations.replaceCredentials(conn.id, old, first)).toBe(true);
    // A second refresh of the same old pair, landing after the first, is not kept.
    expect(await store.integrations.replaceCredentials(conn.id, old, asSealedCredentials("v1.second.pair"))).toBe(
      false,
    );
    expect(await store.integrations.getConnection(conn.id)).toMatchObject({ credentials: first, status: "active" });
    // The status is left as it is.
    await store.integrations.setConnectionStatus(conn.id, "needs_reauth");
    expect(await store.integrations.replaceCredentials(conn.id, first, asSealedCredentials("v1.third.pair"))).toBe(
      true,
    );
    expect((await store.integrations.getConnection(conn.id))?.status).toBe("needs_reauth");
    expect(await store.integrations.replaceCredentials(crypto.randomUUID(), null, first)).toBe(false);
  });

  it("lists one tool's connections across Teams, and a connection's destinations across projects", async () => {
    const store = get();
    const { conn, project } = await connected(store);
    const other = await connected(store);
    const before = (await store.integrations.listConnectionsByProvider("github")).map((c) => c.id);
    expect(before).toEqual(expect.arrayContaining([conn.id, other.conn.id]));
    expect(before.indexOf(conn.id)).toBeLessThan(before.indexOf(other.conn.id));
    expect((await store.integrations.listConnectionsByProvider("jira")).map((c) => c.id)).not.toContain(conn.id);

    const second = await newProject(store, conn.teamId);
    const config = { owner: "acme", repo: "web", labels: [] };
    const a = await store.integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "github",
      config,
      enabled: true,
    });
    const b = await store.integrations.saveDestination({
      projectId: second.id,
      connectionId: conn.id,
      provider: "github",
      config,
      enabled: false,
    });
    await store.integrations.saveDestination({
      projectId: other.project.id,
      connectionId: other.conn.id,
      provider: "github",
      config,
      enabled: true,
    });
    const mine = await store.integrations.listDestinationsByConnection(conn.id);
    expect(mine.map((d) => d.id).sort()).toEqual([a.id, b.id].sort());
    expect(await store.integrations.listDestinationsByConnection(crypto.randomUUID())).toEqual([]);
  });

  it("removes a connection with its destinations, keeping their deliveries' links", async () => {
    const store = get();
    const { conn, project } = await connected(store);
    const dest = await store.integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "github",
      config: { owner: "acme", repo: "web", labels: [] },
      enabled: true,
    });
    const issue = await newIssue(store, project.id);
    const row = await store.integrations.claimDelivery({
      issueId: issue.id,
      destinationId: dest.id,
      provider: "github",
      retry: false,
      now: new Date(),
    });
    await store.integrations.finishDelivery(must(row), { ok: true, externalId: "1", url: "https://gh/1" });
    await store.integrations.deleteConnection(conn.id);
    expect(await store.integrations.getConnection(conn.id)).toBeNull();
    expect(await store.integrations.listDestinations(project.id)).toEqual([]);
    expect(await store.integrations.listDeliveries(issue.id)).toMatchObject([
      { destinationId: null, externalUrl: "https://gh/1" },
    ]);
  });

  it("applies a GitHub uninstall once", async () => {
    const store = get();
    const { conn } = await connected(store);
    const event = {
      eventId: `gh-${unique()}`,
      eventType: "installation.deleted",
      provider: "github" as const,
      removedExternalId: conn.externalId,
    };
    expect(await store.integrations.applyConnectionEvent(event)).toBe("applied");
    expect(await store.integrations.getConnection(conn.id)).toBeNull();
    expect(await store.integrations.applyConnectionEvent(event)).toBe("duplicate");
  });

  it("removes a tool's connection from every Team that had it, and no other tool's", async () => {
    const store = get();
    const workspace = `T${unique()}`;
    const slack = {
      provider: "slack" as const,
      externalId: workspace,
      label: "Acme",
      auth: "oauth" as const,
      credentials: null,
    };
    const [one, two] = [await newTeamId(store), await newTeamId(store)];
    const first = await store.integrations.saveConnection({ ...slack, teamId: one });
    const second = await store.integrations.saveConnection({ ...slack, teamId: two });
    const otherWorkspace = await store.integrations.saveConnection({
      ...slack,
      teamId: one,
      externalId: `T${unique()}`,
    });
    // Another tool that happens to use the same id.
    const github = await store.integrations.saveConnection({ ...slack, teamId: one, provider: "github", auth: "app" });

    const event = {
      eventId: `slack:${unique()}`,
      eventType: "app_uninstalled",
      provider: "slack" as const,
      removedExternalId: workspace,
    };
    expect(await store.integrations.applyConnectionEvent(event)).toBe("applied");
    expect(await store.integrations.getConnection(first.id)).toBeNull();
    expect(await store.integrations.getConnection(second.id)).toBeNull();
    expect(await store.integrations.getConnection(otherWorkspace.id)).not.toBeNull();
    expect(await store.integrations.getConnection(github.id)).not.toBeNull();
  });

  it("records an event that removes nothing, so it isn't applied twice", async () => {
    const store = get();
    const event = {
      eventId: `slack:${unique()}`,
      eventType: "tokens_revoked",
      provider: "slack" as const,
      removedExternalId: null,
    };
    expect(await store.integrations.applyConnectionEvent(event)).toBe("applied");
    expect(await store.integrations.applyConnectionEvent(event)).toBe("duplicate");
  });
}

function billingTests(get: () => StoreWith<"auth" | "billing">) {
  it("records a subscription from its first event, once", async () => {
    const store = get();
    const user = await newUser(store);
    const event = {
      eventId: `evt-${unique()}`,
      eventType: "subscription.active",
      change: {
        dodoSubscriptionId: `sub-${unique()}`,
        status: "active" as const,
        currentPeriodEnd: null,
        sentAt: new Date(),
        create: {
          userId: user.id,
          dodoCustomerId: "cus",
          dodoProductId: "pdt",
          plan: "pro" as const,
          period: "monthly" as const,
        },
      },
    };
    expect(await store.billing.subscriptionFor(user.id)).toBeNull();
    expect(await store.billing.applySubscriptionEvent(event)).toBe("applied");
    expect(await store.billing.subscriptionFor(user.id)).toMatchObject({
      userId: user.id,
      status: "active",
      plan: "pro",
    });
    expect(await store.billing.applySubscriptionEvent(event)).toBe("duplicate");
  });

  it("batches subscription lookups across users and omits unsubscribed accounts", async () => {
    const store = get();
    const paid = await newUser(store);
    const unpaid = await newUser(store);
    const lapsed = await newUser(store);

    await store.billing.applySubscriptionEvent({
      eventId: `evt-${unique()}`,
      eventType: "subscription.active",
      change: {
        dodoSubscriptionId: `sub-${unique()}`,
        status: "active",
        currentPeriodEnd: null,
        sentAt: new Date(),
        create: {
          userId: paid.id,
          dodoCustomerId: "cus_paid",
          dodoProductId: "pdt_pro",
          plan: "pro",
          period: "monthly",
        },
      },
    });
    await store.billing.applySubscriptionEvent({
      eventId: `evt-${unique()}`,
      eventType: "subscription.on_hold",
      change: {
        dodoSubscriptionId: `sub-${unique()}`,
        status: "on_hold",
        currentPeriodEnd: null,
        sentAt: new Date(),
        create: {
          userId: lapsed.id,
          dodoCustomerId: "cus_lapsed",
          dodoProductId: "pdt_biz",
          plan: "business",
          period: "annual",
        },
      },
    });

    expect(await store.billing.subscriptionsForUsers([])).toEqual([]);
    expect(await store.billing.subscriptionsForUsers([unpaid.id])).toEqual([]);

    const rows = await store.billing.subscriptionsForUsers([paid.id, unpaid.id, lapsed.id, paid.id]);
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => ({ userId: r.userId, status: r.status, plan: r.plan }))).toEqual(
      expect.arrayContaining([
        { userId: paid.id, status: "active", plan: "pro" },
        { userId: lapsed.id, status: "on_hold", plan: "business" },
      ]),
    );
  });

  it("ignores an event older than the state it has", async () => {
    const store = get();
    const user = await newUser(store);
    const dodoSubscriptionId = `sub-${unique()}`;
    const create = {
      userId: user.id,
      dodoCustomerId: "cus",
      dodoProductId: "pdt",
      plan: "pro" as const,
      period: "monthly" as const,
    };
    const at = (s: number) => new Date(Date.now() + s * 1000);
    const change = (status: "active" | "on_hold", sentAt: Date) => ({
      eventId: `evt-${unique()}`,
      eventType: `subscription.${status}`,
      change: { dodoSubscriptionId, status, currentPeriodEnd: null, sentAt, create },
    });
    await store.billing.applySubscriptionEvent(change("active", at(10)));
    await store.billing.applySubscriptionEvent(change("on_hold", at(0)));
    expect((await store.billing.subscriptionFor(user.id))?.status).toBe("active");
  });

  it("keeps a re-subscribed Account's new subscription when the old one's ending arrives late", async () => {
    const store = get();
    const user = await newUser(store);
    const create = {
      userId: user.id,
      dodoCustomerId: "cus",
      dodoProductId: "pdt",
      plan: "pro" as const,
      period: "monthly" as const,
    };
    const at = (s: number) => new Date(Date.now() + s * 1000);
    const event = (dodoSubscriptionId: string, status: "active" | "cancelled" | "expired", sentAt: Date) => ({
      eventId: `evt-${unique()}`,
      eventType: `subscription.${status}`,
      change: { dodoSubscriptionId, status, currentPeriodEnd: null, sentAt, create },
    });
    const [a, b] = [`sub-a-${unique()}`, `sub-b-${unique()}`];
    await store.billing.applySubscriptionEvent(event(a, "active", at(0)));
    await store.billing.applySubscriptionEvent(event(a, "cancelled", at(10)));
    await store.billing.applySubscriptionEvent(event(b, "active", at(20)));
    // Subscription A's row is now B's. A retry of A's cancellation, and A's
    // expiry sent after B started, must not lock the paying Account out.
    await store.billing.applySubscriptionEvent(event(a, "cancelled", at(10)));
    await store.billing.applySubscriptionEvent(event(a, "expired", at(30)));
    expect(await store.billing.subscriptionFor(user.id)).toMatchObject({ dodoSubscriptionId: b, status: "active" });
  });

  it("orders a new subscription's first events however they race", async () => {
    const store = get();
    const at = (s: number) => new Date(Date.now() + s * 1000);
    // Several at once: the race is where neither event finds a row yet.
    const users = await Promise.all([1, 2, 3, 4, 5].map(() => newUser(store)));
    await Promise.all(
      users.flatMap((user) => {
        const dodoSubscriptionId = `sub-${unique()}`;
        const create = {
          userId: user.id,
          dodoCustomerId: "cus",
          dodoProductId: "pdt",
          plan: "pro" as const,
          period: "monthly" as const,
        };
        return (["on_hold", "active"] as const).map((status, i) =>
          store.billing.applySubscriptionEvent({
            eventId: `evt-${unique()}`,
            eventType: `subscription.${status}`,
            change: { dodoSubscriptionId, status, currentPeriodEnd: null, sentAt: at(i * 10), create },
          }),
        );
      }),
    );
    for (const user of users) {
      expect((await store.billing.subscriptionFor(user.id))?.status).toBe("active");
    }
  });

  it("applies a plan change, and keeps the period end an event leaves out", async () => {
    const store = get();
    const user = await newUser(store);
    const dodoSubscriptionId = `sub-${unique()}`;
    const create = {
      userId: user.id,
      dodoCustomerId: "cus",
      dodoProductId: "pdt_pro",
      plan: "pro" as const,
      period: "monthly" as const,
    };
    const periodEnd = new Date("2026-12-01T00:00:00Z");
    await store.billing.applySubscriptionEvent({
      eventId: `evt-${unique()}`,
      eventType: "subscription.active",
      change: {
        dodoSubscriptionId,
        status: "active",
        currentPeriodEnd: periodEnd,
        sentAt: new Date(Date.now() - 1000),
        create,
      },
    });
    await store.billing.applySubscriptionEvent({
      eventId: `evt-${unique()}`,
      eventType: "subscription.plan_changed",
      change: {
        dodoSubscriptionId,
        status: "active",
        currentPeriodEnd: null,
        sentAt: new Date(),
        product: { dodoProductId: "pdt_business_annual", plan: "business", period: "annual" },
        create,
      },
    });
    expect(await store.billing.subscriptionFor(user.id)).toMatchObject({
      dodoProductId: "pdt_business_annual",
      plan: "business",
      period: "annual",
      currentPeriodEnd: periodEnd,
    });
  });

  it("creates a trial once per email address, never resets it, and caps transcriptions", async () => {
    const store = get();
    const user = await newUser(store);
    const email = user.email.toUpperCase();
    expect(await store.billing.trialsForEmails([email])).toEqual([]);

    const start1 = new Date("2026-12-01T00:00:00Z");
    const end1 = new Date("2026-12-15T00:00:00Z");
    const start2 = new Date("2026-12-10T00:00:00Z");
    const end2 = new Date("2026-12-24T00:00:00Z");

    const [a, b] = await Promise.all([
      store.billing.ensureTrial(user.id, email, start1, end1),
      store.billing.ensureTrial(user.id, email, start1, end1),
    ]);
    expect(a.id).toBe(b.id);
    expect(a.email).toBe(user.email.toLowerCase());
    expect(a.userId).toBe(user.id);
    expect(a.startedAt).toEqual(start1);
    expect(a.endsAt).toEqual(end1);
    expect(a.transcriptionsUsed).toBe(0);

    // Calling again with later timestamps must keep the original window, and
    // so must another Account with the same address (one signed up again).
    const again = await store.billing.ensureTrial(user.id, email, start2, end2);
    expect(again.startedAt).toEqual(start1);
    expect(again.endsAt).toEqual(end1);
    const other = await newUser(store);
    const reused = await store.billing.ensureTrial(other.id, user.email.toLowerCase(), start2, end2);
    expect(reused.id).toBe(a.id);
    expect(reused.endsAt).toEqual(end1);

    // Batched read, any casing, and nothing for an address without a trial.
    const found = await store.billing.trialsForEmails([user.email, email, other.email]);
    expect(found.map((t) => t.id)).toEqual([a.id]);

    // Claiming transcription slots enforces the cap atomically.
    const results = await Promise.all([
      store.billing.claimTrialTranscription(email, 2),
      store.billing.claimTrialTranscription(email, 2),
      store.billing.claimTrialTranscription(email, 2),
    ]);
    expect(results.filter(Boolean)).toHaveLength(2);
    expect(results.filter((ok) => !ok)).toHaveLength(1);
    const [capped] = await store.billing.trialsForEmails([email]);
    expect(capped?.transcriptionsUsed).toBe(2);

    // A released slot can be claimed again; releasing never goes below zero.
    await store.billing.releaseTrialTranscription(email);
    expect(await store.billing.claimTrialTranscription(email, 2)).toBe(true);
    await store.billing.releaseTrialTranscription(email);
    await store.billing.releaseTrialTranscription(email);
    await store.billing.releaseTrialTranscription(email);
    const [released] = await store.billing.trialsForEmails([email]);
    expect(released?.transcriptionsUsed).toBe(0);
    expect(await store.billing.claimTrialTranscription(other.email, 2)).toBe(false);
  });

  it("counts tickets in the active period across owned team projects only", async () => {
    const store = get();
    if (!store.teams) return;
    const owner = await newUser(store);
    const other = await newUser(store);
    const ownedTeamA = await store.teams.create({ name: "Owned A", ownerId: owner.id });
    const ownedTeamB = await store.teams.create({ name: "Owned B", ownerId: owner.id });
    const otherTeam = await store.teams.create({ name: "Other", ownerId: other.id });
    const invite = await store.teams.createInvite({
      teamId: otherTeam.id,
      email: owner.email,
      role: "member",
      invitedBy: other.id,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await store.teams.acceptInvite(invite.id, owner.id, new Date());

    const projA = await store.projects.create({
      teamId: ownedTeamA.id,
      name: "Proj A",
      key: `pk_${unique()}`,
      allowedOrigins: [],
    });
    const projB = await store.projects.create({
      teamId: ownedTeamB.id,
      name: "Proj B",
      key: `pk_${unique()}`,
      allowedOrigins: [],
    });
    const projOther = await store.projects.create({
      teamId: otherTeam.id,
      name: "Proj Other",
      key: `pk_${unique()}`,
      allowedOrigins: [],
    });

    const since = new Date("2026-12-15T00:00:00.000Z");
    const until = new Date("2027-01-15T00:00:00.000Z");
    const metadata = {
      url: "https://example.com",
      title: "Example",
      viewport: { width: 1280, height: 720 },
      devicePixelRatio: 1,
      userAgent: "test",
      language: "en-US",
      timezone: "UTC",
      consoleErrors: [],
    };
    const addIssue = (projectId: string, createdAt: Date, extra: { importSource?: string; importId?: string } = {}) =>
      store.issues.create({
        id: crypto.randomUUID(),
        projectId,
        kind: "bug",
        importance: null,
        text: "bug",
        screenshotKey: null,
        cropKey: null,
        videoKey: null,
        videoMime: null,
        videoTranscriptStatus: null,
        sessionKey: null,
        audioKey: null,
        audioMime: null,
        audioTranscriptStatus: null,
        region: null,
        metadata,
        createdAt,
        ...extra,
      });

    // Before period (excluded)
    await addIssue(projA.id, new Date("2026-12-14T23:59:59.000Z"));
    // Inside period across two owned teams (included)
    await addIssue(projA.id, new Date("2026-12-15T00:00:00.000Z"));
    await addIssue(projB.id, new Date("2027-01-01T12:00:00.000Z"));
    // Imported issue inside period (excluded)
    await addIssue(projA.id, new Date("2026-12-20T00:00:00.000Z"), {
      importSource: "bugherd",
      importId: "bh-1",
    });
    // At period end (excluded)
    await addIssue(projA.id, new Date("2027-01-15T00:00:00.000Z"));
    // Non-owned team where user is only a member (excluded)
    await addIssue(projOther.id, new Date("2026-12-20T00:00:00.000Z"));

    expect(await store.billing.countUsageForUser(owner.id, since, until)).toBe(2);
    expect(await store.billing.countUsageForUser(owner.id, since)).toBe(3);
  });

  it("counts projects across the teams an Account owns, not those it only belongs to", async () => {
    const store = get();
    if (!store.teams) return;
    const owner = await newUser(store);
    const other = await newUser(store);
    const teamA = await store.teams.create({ name: "A", ownerId: owner.id });
    const teamB = await store.teams.create({ name: "B", ownerId: owner.id });
    const otherTeam = await store.teams.create({ name: "Other", ownerId: other.id });
    const invite = await store.teams.createInvite({
      teamId: otherTeam.id,
      email: owner.email,
      role: "member",
      invitedBy: other.id,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await store.teams.acceptInvite(invite.id, owner.id, new Date());
    const project = (teamId: string) =>
      store.projects.create({ teamId, name: "P", key: `pk_${unique()}`, allowedOrigins: [] });
    await project(teamA.id);
    await project(teamA.id);
    await project(teamB.id);
    await project(otherTeam.id);

    expect(await store.billing.countProjectsForUser(owner.id)).toBe(3);
    expect(await store.billing.countProjectsForUser(other.id)).toBe(1);
  });

  it("keeps an Account's spend cap, and clears it", async () => {
    const store = get();
    const user = await newUser(store);
    expect(await store.billing.spendCapFor(user.id)).toBeNull();
    await store.billing.setSpendCap(user.id, 2_500);
    expect(await store.billing.spendCapFor(user.id)).toBe(2_500);
    await store.billing.setSpendCap(user.id, 0);
    expect(await store.billing.spendCapFor(user.id)).toBe(0);
    await store.billing.setSpendCap(user.id, null);
    expect(await store.billing.spendCapFor(user.id)).toBeNull();
  });

  it("claims each usage alert once per period and threshold, even when raced", async () => {
    const store = get();
    const user = await newUser(store);
    const period = new Date("2026-12-15T00:00:00.000Z");
    const next = new Date("2027-01-15T00:00:00.000Z");
    const raced = await Promise.all([
      store.billing.claimUsageAlert(user.id, period, 80),
      store.billing.claimUsageAlert(user.id, period, 80),
      store.billing.claimUsageAlert(user.id, period, 80),
    ]);
    expect(raced.filter(Boolean)).toHaveLength(1);
    expect(await store.billing.claimUsageAlert(user.id, period, 100)).toBe(true);
    expect(await store.billing.claimUsageAlert(user.id, next, 80)).toBe(true);
    expect(await store.billing.claimUsageAlert(user.id, period, 100)).toBe(false);
  });
}

function waitlistTests(get: () => StoreWith<"waitlist">) {
  it("adds an address once", async () => {
    const store = get();
    const email = `wait-${unique()}@conformance.test`;
    const row = await store.waitlist.add(email, "conformance");
    expect(row).toMatchObject({ email, source: "conformance", emailStatus: "pending", emailError: null });
    expect(await store.waitlist.add(email, "conformance")).toBeNull();
    await store.waitlist.setEmailStatus(must(row).id, { status: "failed", error: "bounced" });
  });
}

function rateLimitTests(get: () => StoreWith<"rateLimits">) {
  const at = (ms: number) => new Date(Date.UTC(2026, 11, 15) + ms);

  it("counts hits per key within a window, and starts over when it ends", async () => {
    const { rateLimits } = get();
    const [a, b] = [`a-${unique()}`, `b-${unique()}`];
    expect(await rateLimits.hit(a, 60_000, at(0))).toEqual({ count: 1, resetAt: at(60_000) });
    expect(await rateLimits.hit(a, 60_000, at(10_000))).toEqual({ count: 2, resetAt: at(60_000) });
    expect(await rateLimits.hit(b, 60_000, at(10_000))).toEqual({ count: 1, resetAt: at(70_000) });
    // The window ends at resetAt exactly.
    expect(await rateLimits.hit(a, 60_000, at(60_000))).toEqual({ count: 1, resetAt: at(120_000) });
    expect(await rateLimits.hit(a, 60_000, at(61_000))).toEqual({ count: 2, resetAt: at(120_000) });
  });

  it("counts every one of many hits arriving together", async () => {
    const { rateLimits } = get();
    const key = `burst-${unique()}`;
    const hits = await Promise.all(Array.from({ length: 10 }, () => rateLimits.hit(key, 60_000, at(0))));
    expect(hits.map((h) => h.count).sort((x, y) => x - y)).toEqual(Array.from({ length: 10 }, (_, i) => i + 1));
  });

  it("increments by a batched amount atomically and resets when the window ends", async () => {
    const { rateLimits } = get();
    const key = `batch-${unique()}`;
    expect(await rateLimits.hit(key, 60_000, at(0), 3)).toEqual({ count: 3, resetAt: at(60_000) });
    expect(await rateLimits.hit(key, 60_000, at(10_000), 4)).toEqual({ count: 7, resetAt: at(60_000) });
    expect(await rateLimits.hit(key, 60_000, at(60_000), 2)).toEqual({ count: 2, resetAt: at(120_000) });
  });
}

function tokenTests(get: () => StoreWith<"auth" | "tokens">) {
  const grantInput = (over: { userCode?: string; expiresAt?: Date } = {}) => ({
    deviceCodeHash: `device-${unique()}`,
    userCode: over.userCode ?? `CODE${unique()}`,
    clientName: "laptop",
    ip: "203.0.113.7",
    expiresAt: over.expiresAt ?? new Date(Date.now() + 600_000),
  });

  it("keeps a token and finds it, with its owner, by hash", async () => {
    const store = get();
    const email = `cli-${unique()}@conformance.test`;
    const user = await newUser(store, email);
    const tokenHash = `hash-${unique()}`;
    const expiresAt = new Date(Date.now() + 86_400_000);
    const made = await store.tokens.create({ userId: user.id, kind: "personal", name: "ci", tokenHash, expiresAt });
    expect(made).toMatchObject({ userId: user.id, kind: "personal", name: "ci", tokenHash, lastUsedAt: null });
    expect(made.expiresAt?.getTime()).toBe(expiresAt.getTime());

    expect(await store.tokens.find(tokenHash)).toMatchObject({ id: made.id, email, userName: "Conformance" });
    expect(await store.tokens.find(`hash-${unique()}`)).toBeNull();
  });

  it("records a use", async () => {
    const store = get();
    const user = await newUser(store);
    const tokenHash = `hash-${unique()}`;
    const made = await store.tokens.create({
      userId: user.id,
      kind: "cli",
      name: "laptop",
      tokenHash,
      expiresAt: null,
    });
    const lastUsedAt = new Date("2026-01-02T03:04:05Z");
    const expiresAt = new Date("2026-04-02T03:04:05Z");
    await store.tokens.touch(made.id, { lastUsedAt, expiresAt });
    const found = must(await store.tokens.find(tokenHash));
    expect(found.lastUsedAt?.getTime()).toBe(lastUsedAt.getTime());
    expect(found.expiresAt?.getTime()).toBe(expiresAt.getTime());
  });

  it("lists a user's own tokens, newest first", async () => {
    const store = get();
    const [mine, theirs] = [await newUser(store), await newUser(store)];
    const token = (userId: string, name: string) =>
      store.tokens.create({ userId, kind: "personal", name, tokenHash: `hash-${unique()}`, expiresAt: null });
    await token(mine.id, "first");
    await tick();
    await token(mine.id, "second");
    await token(theirs.id, "other");
    expect((await store.tokens.listForUser(mine.id)).map((t) => t.name)).toEqual(["second", "first"]);
  });

  it("revokes a token only for its owner, and by hash for whoever holds it", async () => {
    const store = get();
    const [mine, theirs] = [await newUser(store), await newUser(store)];
    const tokenHash = `hash-${unique()}`;
    const made = await store.tokens.create({
      userId: mine.id,
      kind: "cli",
      name: "laptop",
      tokenHash,
      expiresAt: null,
    });

    expect(await store.tokens.revoke(theirs.id, made.id)).toBe(false);
    expect(await store.tokens.find(tokenHash)).not.toBeNull();
    expect(await store.tokens.revoke(mine.id, made.id)).toBe(true);
    expect(await store.tokens.find(tokenHash)).toBeNull();
    expect(await store.tokens.revoke(mine.id, made.id)).toBe(false);

    const again = `hash-${unique()}`;
    await store.tokens.create({ userId: mine.id, kind: "cli", name: "laptop", tokenHash: again, expiresAt: null });
    expect(await store.tokens.revokeByHash(again)).toBe(true);
    expect(await store.tokens.revokeByHash(again)).toBe(false);
    expect(await store.tokens.find(again)).toBeNull();
  });

  it("starts a login as pending, and refuses a user code still in use", async () => {
    const { tokens } = get();
    const input = grantInput();
    const grant = must(await tokens.createGrant(input, new Date()));
    expect(grant).toMatchObject({ ...input, status: "pending", userId: null, lastPolledAt: null });
    expect(await tokens.grantByUserCode(input.userCode)).toMatchObject({ id: grant.id });
    expect(await tokens.createGrant(grantInput({ userCode: input.userCode }), new Date())).toBeNull();
    expect(await tokens.grantByUserCode(`NONE${unique()}`)).toBeNull();
  });

  it("deletes expired logins when the next one starts", async () => {
    const { tokens } = get();
    const now = new Date();
    const stale = grantInput({ expiresAt: new Date(now.getTime() - 1000) });
    await tokens.createGrant(stale, new Date(now.getTime() - 60_000));
    expect(await tokens.grantByUserCode(stale.userCode)).not.toBeNull();

    // Its user code is free again, too.
    expect(await tokens.createGrant(grantInput({ userCode: stale.userCode }), now)).toMatchObject({
      status: "pending",
    });
    expect((await tokens.grantByUserCode(stale.userCode))?.deviceCodeHash).not.toBe(stale.deviceCodeHash);
  });

  it("answers a pending login once, and not an expired one", async () => {
    const store = get();
    const user = await newUser(store);
    const now = new Date();
    const input = grantInput();
    await store.tokens.createGrant(input, now);

    expect(await store.tokens.decideGrant(input.userCode, { status: "approved", userId: user.id }, now)).toMatchObject({
      status: "approved",
      userId: user.id,
    });
    expect(await store.tokens.decideGrant(input.userCode, { status: "denied" }, now)).toBeNull();
    expect(await store.tokens.grantByUserCode(input.userCode)).toMatchObject({ status: "approved" });

    const late = grantInput({ expiresAt: new Date(now.getTime() + 1000) });
    await store.tokens.createGrant(late, now);
    const afterExpiry = new Date(now.getTime() + 2000);
    expect(
      await store.tokens.decideGrant(late.userCode, { status: "approved", userId: user.id }, afterExpiry),
    ).toBeNull();
    expect(await store.tokens.decideGrant(late.userCode, { status: "denied" }, now)).toMatchObject({
      status: "denied",
    });
  });

  it("hands each poll the time of the one before", async () => {
    const { tokens } = get();
    const input = grantInput();
    await tokens.createGrant(input, new Date());
    const first = new Date("2026-01-01T00:00:00Z");
    const second = new Date("2026-01-01T00:00:05Z");

    expect(must(await tokens.pollGrant(input.deviceCodeHash, first)).lastPolledAt).toBeNull();
    expect(must(await tokens.pollGrant(input.deviceCodeHash, second)).lastPolledAt?.getTime()).toBe(first.getTime());
    expect(await tokens.pollGrant(`device-${unique()}`, second)).toBeNull();
  });

  it("trades an approved login for one token, and nothing else for any", async () => {
    const store = get();
    const user = await newUser(store);
    const now = new Date();
    const input = grantInput();
    await store.tokens.createGrant(input, now);
    const token = () => ({
      tokenHash: `hash-${unique()}`,
      name: "laptop",
      expiresAt: new Date(now.getTime() + 60_000),
    });

    // Not while it is pending.
    expect(await store.tokens.redeemGrant(input.deviceCodeHash, token())).toBeNull();
    await store.tokens.decideGrant(input.userCode, { status: "approved", userId: user.id }, now);

    const mine = token();
    const [a, b] = await Promise.all([
      store.tokens.redeemGrant(input.deviceCodeHash, mine),
      store.tokens.redeemGrant(input.deviceCodeHash, token()),
    ]);
    const made = must(a ?? b);
    expect([a, b].filter(Boolean)).toHaveLength(1);
    expect(made).toMatchObject({ userId: user.id, kind: "cli", name: "laptop", lastUsedAt: null });
    expect(await store.tokens.find(made.tokenHash)).toMatchObject({ id: made.id });
    // The grant went with it.
    expect(await store.tokens.grantByUserCode(input.userCode)).toBeNull();
    expect(await store.tokens.listForUser(user.id)).toHaveLength(1);

    // Nor one that was denied.
    const denied = grantInput();
    await store.tokens.createGrant(denied, now);
    await store.tokens.decideGrant(denied.userCode, { status: "denied" }, now);
    expect(await store.tokens.redeemGrant(denied.deviceCodeHash, token())).toBeNull();
  });
}

// --- review links ---

function reviewLinkTests(get: () => StoreWith<"reviewLinks">) {
  const linkInput = (projectId: string, over: { name?: string; createdBy?: string | null } = {}) => ({
    projectId,
    name: over.name ?? "Dana",
    email: "dana@client.test",
    tokenHash: `hash-${unique()}`,
    // A store with auth may insist on a real Account; none is always allowed.
    createdBy: over.createdBy ?? null,
    expiresAt: new Date(Date.now() + 86_400_000),
  });

  it("keeps a link and finds it by hash", async () => {
    const store = get();
    const project = await newProject(store);
    const input = linkInput(project.id);
    const made = await store.reviewLinks.create(input);
    expect(made).toMatchObject({ ...input, revokedAt: null, lastUsedAt: null });
    expect(made.createdAt).toBeInstanceOf(Date);
    expect(made.expiresAt?.getTime()).toBe(input.expiresAt.getTime());
    expect(await store.reviewLinks.find(input.tokenHash)).toEqual(made);
    expect(await store.reviewLinks.find(`hash-${unique()}`)).toBeNull();
  });

  it("keeps who made a link", async () => {
    const store = get();
    if (!store.auth) return;
    const user = await newUser({ ...store, auth: store.auth });
    const project = await newProject(store);
    const made = await store.reviewLinks.create(linkInput(project.id, { createdBy: user.id }));
    expect(made.createdBy).toBe(user.id);
  });

  it("lists a project's own links, newest first", async () => {
    const store = get();
    const project = await newProject(store);
    const other = await newProject(store);
    await store.reviewLinks.create(linkInput(project.id, { name: "first" }));
    await tick();
    await store.reviewLinks.create(linkInput(project.id, { name: "second" }));
    await store.reviewLinks.create(linkInput(other.id, { name: "theirs" }));
    expect((await store.reviewLinks.listForProject(project.id)).map((l) => l.name)).toEqual(["second", "first"]);
  });

  it("revokes a project's own link once, and keeps it", async () => {
    const store = get();
    const project = await newProject(store);
    const other = await newProject(store);
    const made = await store.reviewLinks.create(linkInput(project.id));
    const at = new Date(Date.now() - 60_000);

    expect(await store.reviewLinks.revoke(other.id, made.id, at)).toBeNull();
    expect(await store.reviewLinks.revoke(project.id, `link-${unique()}`, at)).toBeNull();
    expect((await store.reviewLinks.find(made.tokenHash))?.revokedAt).toBeNull();

    expect((await store.reviewLinks.revoke(project.id, made.id, at))?.revokedAt?.getTime()).toBe(at.getTime());
    // A second revocation leaves the first one's time.
    const again = await store.reviewLinks.revoke(project.id, made.id, new Date());
    expect(again?.revokedAt?.getTime()).toBe(at.getTime());
    expect((await store.reviewLinks.find(made.tokenHash))?.revokedAt?.getTime()).toBe(at.getTime());
    expect(await store.reviewLinks.listForProject(project.id)).toHaveLength(1);
  });

  it("records a use", async () => {
    const store = get();
    const project = await newProject(store);
    const made = await store.reviewLinks.create(linkInput(project.id));
    const at = new Date(Date.now() - 1000);
    await store.reviewLinks.touch(made.id, at);
    expect((await store.reviewLinks.find(made.tokenHash))?.lastUsedAt?.getTime()).toBe(at.getTime());
  });

  it("keeps whether a project is for review links only, off until set", async () => {
    const store = get();
    const project = await newProject(store);
    const other = await newProject(store);
    expect(await store.reviewLinks.required(project.id)).toBe(false);
    await store.reviewLinks.setRequired(project.id, true);
    expect(await store.reviewLinks.required(project.id)).toBe(true);
    expect(await store.reviewLinks.required(other.id)).toBe(false);
    await store.reviewLinks.setRequired(project.id, false);
    expect(await store.reviewLinks.required(project.id)).toBe(false);
    expect(await store.reviewLinks.required(`project-${unique()}`)).toBe(false);
  });

  it("deletes a project's links with it", async () => {
    const store = get();
    const project = await newProject(store);
    const made = await store.reviewLinks.create(linkInput(project.id));
    await store.projects.delete(project.id);
    expect(await store.reviewLinks.find(made.tokenHash)).toBeNull();
  });
}

// --- shares ---

function shareTests(get: () => StoreWith<"shares">) {
  const shareInput = (issueId: string, over: Partial<Parameters<StoreWith<"shares">["shares"]["create"]>[0]> = {}) => ({
    issueId,
    tokenHash: `share-hash-${unique()}`,
    includeReporter: false,
    createdBy: null,
    expiresAt: new Date(Date.now() + 7 * 86_400_000),
    ...over,
  });

  it("creates a share link and finds it by issue and token hash", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);
    const input = shareInput(issue.id);
    const made = await store.shares.create(input, new Date());

    expect(made).toMatchObject({ ...input, revokedAt: null });
    expect(await store.shares.getForIssue(issue.id)).toEqual(made);
    expect(await store.shares.findByTokenHash(input.tokenHash)).toEqual(made);
    expect(await store.shares.findByTokenHash(`share-hash-${unique()}`)).toBeNull();
    expect(await store.shares.getForIssue(`issue-${unique()}`)).toBeNull();
  });

  it("revokes an existing active share when creating a new one for the same issue", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);
    const first = await store.shares.create(shareInput(issue.id), new Date());
    const replacedAt = new Date();
    const second = await store.shares.create(shareInput(issue.id, { includeReporter: true }), replacedAt);

    expect(second.id).not.toBe(first.id);
    expect(await store.shares.getForIssue(issue.id)).toEqual(second);
    expect((await store.shares.findByTokenHash(first.tokenHash))?.revokedAt?.getTime()).toBe(replacedAt.getTime());
    expect((await store.shares.findByTokenHash(second.tokenHash))?.revokedAt).toBeNull();
  });

  it("updates includeReporter and expiresAt on the active share", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);
    expect(await store.shares.updateForIssue(issue.id, { includeReporter: true })).toBeNull();

    const made = await store.shares.create(shareInput(issue.id, { includeReporter: false }), new Date());
    expect(made.allowGuestComments).toBe(false);
    const updated = await store.shares.updateForIssue(issue.id, {
      includeReporter: true,
      allowGuestComments: true,
      expiresAt: null,
    });
    expect(updated?.id).toBe(made.id);
    expect(updated?.includeReporter).toBe(true);
    expect(updated?.allowGuestComments).toBe(true);
    expect(updated?.expiresAt).toBeNull();

    const newExpiry = new Date(Date.now() + 30 * 86_400_000);
    const updatedExpiry = await store.shares.updateForIssue(issue.id, { expiresAt: newExpiry });
    expect(updatedExpiry?.includeReporter).toBe(true);
    expect(updatedExpiry?.allowGuestComments).toBe(true);
    expect(updatedExpiry?.expiresAt?.getTime()).toBe(newExpiry.getTime());
  });

  it("revokes the active share and leaves it unfindable as active", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);
    const made = await store.shares.create(shareInput(issue.id), new Date());
    const at = new Date();

    const revoked = await store.shares.revokeForIssue(issue.id, at);
    expect(revoked?.id).toBe(made.id);
    expect(revoked?.revokedAt?.getTime()).toBe(at.getTime());
    expect(await store.shares.getForIssue(issue.id)).toBeNull();
    expect(await store.shares.revokeForIssue(issue.id, new Date())).toBeNull();
    expect(await store.shares.updateForIssue(issue.id, { includeReporter: true })).toBeNull();
    expect((await store.shares.findByTokenHash(made.tokenHash))?.revokedAt?.getTime()).toBe(at.getTime());
  });

  it("deletes an issue's shares when its project is deleted", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);
    const made = await store.shares.create(shareInput(issue.id), new Date());
    await store.projects.delete(project.id);
    expect(await store.shares.findByTokenHash(made.tokenHash)).toBeNull();
  });

  it("resolves a share with its issue, project, and team owners' billing rows", async () => {
    const store = get();
    if (!store.shares.resolveByTokenHash) return;

    expect(await store.shares.resolveByTokenHash(`share-hash-${unique()}`)).toBeNull();

    if (!store.auth || !store.teams || !store.billing) {
      const project = await newProject(store);
      const issue = await newIssue(store, project.id);
      const input = shareInput(issue.id);
      const made = await store.shares.create(input, new Date());
      const resolved = await store.shares.resolveByTokenHash(input.tokenHash);
      expect(resolved).toEqual({ share: made, issue, project, owners: [] });
      return;
    }

    const authStore = { ...store, auth: store.auth };
    const ownerOne = await newUser(authStore, `OwnerOne-${unique()}@Conformance.Test`);
    const ownerTwo = await newUser(authStore, `owner-two-${unique()}@conformance.test`);
    const member = await newUser(authStore, `member-${unique()}@conformance.test`);
    const team = await store.teams.create({ name: "Share Owners", ownerId: ownerOne.id });
    const inviteTwo = await store.teams.createInvite({
      teamId: team.id,
      email: ownerTwo.email.toLowerCase(),
      role: "admin",
      invitedBy: ownerOne.id,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    expect(await store.teams.acceptInvite(inviteTwo.id, ownerTwo.id, new Date())).toEqual({
      status: "accepted",
      teamId: team.id,
    });
    expect(await store.teams.setRole(team.id, ownerTwo.id, "owner", ownerOne.id)).toBe("done");
    const inviteMember = await store.teams.createInvite({
      teamId: team.id,
      email: member.email.toLowerCase(),
      role: "member",
      invitedBy: ownerOne.id,
      expiresAt: new Date(Date.now() + 86_400_000),
    });
    expect(await store.teams.acceptInvite(inviteMember.id, member.id, new Date())).toEqual({
      status: "accepted",
      teamId: team.id,
    });

    const startedAt = new Date("2026-12-01T00:00:00.000Z");
    const endsAt = new Date("2026-12-15T00:00:00.000Z");
    const trial = await store.billing.ensureTrial(ownerOne.id, ownerOne.email, startedAt, endsAt);
    const periodEnd = new Date("2027-01-15T00:00:00.000Z");
    const sentAt = new Date("2026-12-10T12:00:00.000Z");
    await store.billing.applySubscriptionEvent({
      eventId: `evt-${unique()}`,
      eventType: "subscription.active",
      change: {
        dodoSubscriptionId: `sub-${unique()}`,
        status: "active",
        currentPeriodEnd: periodEnd,
        sentAt,
        create: {
          userId: ownerTwo.id,
          dodoCustomerId: "cus_share",
          dodoProductId: "pdt_share",
          plan: "pro",
          period: "monthly",
        },
      },
    });
    const sub = must(await store.billing.subscriptionFor(ownerTwo.id));

    const project = await newProject(store, team.id);
    const issue = await newIssue(store, project.id);
    const input = shareInput(issue.id);
    const made = await store.shares.create(input, new Date());

    const resolved = must(await store.shares.resolveByTokenHash(input.tokenHash));
    expect(resolved.share).toEqual(made);
    expect(resolved.issue).toEqual(issue);
    expect(resolved.project).toEqual(project);
    expect(resolved.owners).toHaveLength(2);
    expect(resolved.owners).toEqual(
      expect.arrayContaining([
        { userId: ownerOne.id, email: ownerOne.email, subscription: null, trial },
        { userId: ownerTwo.id, email: ownerTwo.email, subscription: sub, trial: null },
      ]),
    );
  });
}

// --- retention ---

function retentionTests(get: () => StoreWith<"retention">) {
  // Older than anything another test writes, so counts are this test's own.
  const before = new Date("2001-01-01T00:00:00Z");
  const old = (day: number) => ({ createdAt: new Date(`2000-06-${String(day).padStart(2, "0")}T00:00:00Z`) });

  it("counts and lists the issues created before a date, from every project", async () => {
    const store = get();
    const counted = await store.retention.countExpired(before);
    const [a, b] = [await newProject(store), await newProject(store)];
    const oldA = await newIssue(store, a.id, old(1));
    const oldB = await newIssue(store, b.id, old(2));
    const kept = await newIssue(store, a.id, { createdAt: before });

    expect(await store.retention.countExpired(before)).toBe(counted + 2);
    const listed = await store.retention.listExpired(before, 1000);
    const ids = listed.map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining([oldA.id, oldB.id]));
    expect(ids).not.toContain(kept.id);
    expect(listed.every((i) => i.createdAt < before)).toBe(true);
    expect(listed.find((i) => i.id === oldA.id)).toEqual(oldA);
    expect(await store.retention.listExpired(before, 1)).toHaveLength(1);
  });

  it("deletes issues with what is kept for them, and leaves the rest", async () => {
    const store = get();
    const project = await newProject(store);
    const doomed = await newIssue(store, project.id, old(3));
    const request = await newIssue(store, project.id, { ...old(4), kind: "feature", importance: null });
    const kept = await newIssue(store, project.id, old(5));
    if (store.triage) await store.triage.apply([doomed.id], { status: "in_progress" }, null);

    expect(await store.retention.deleteIssues([doomed.id, request.id, crypto.randomUUID()])).toBe(2);
    expect(await store.retention.deleteIssues([])).toBe(0);
    expect(await store.issues.get(doomed.id)).toBeNull();
    expect(await store.issues.get(request.id)).toBeNull();
    expect(await store.issues.get(kept.id)).toEqual(kept);
    if (store.triage) expect(await store.triage.listEvents(doomed.id)).toEqual([]);
    const [listed] = await store.projects.listForTeams([project.teamId]);
    expect(listed).toMatchObject({ id: project.id, issueCount: 1, featureRequestCount: 0 });
    expect(await store.projects.get(project.id)).toEqual(project);
  });

  it.skipIf(!get().triage)("leaves the reports merged into a deleted one, no longer pointing at it", async () => {
    const store = get();
    const project = await newProject(store);
    const kept = await newIssue(store, project.id, old(7));
    const merged = await newIssue(store, project.id, { createdAt: before });
    await must(store.triage).apply([merged.id], { duplicateOf: kept.id }, null);

    expect(await store.retention.deleteIssues([kept.id])).toBe(1);
    expect(await store.issues.get(merged.id)).toMatchObject({
      status: "closed",
      closeReason: "duplicate",
      duplicateOf: null,
    });
  });

  it.skipIf(!get().integrations)("deletes an issue's deliveries with it", async () => {
    const store = get();
    const integrations = must(store.integrations);
    const teamId = await newTeamId(store);
    const conn = await integrations.saveConnection({
      teamId,
      provider: "github",
      externalId: `inst-${unique()}`,
      label: "acme",
      auth: "app",
      credentials: null,
    });
    const project = await newProject(store, teamId);
    const dest = await integrations.saveDestination({
      projectId: project.id,
      connectionId: conn.id,
      provider: "github",
      config: { owner: "acme", repo: "web", labels: [] },
      enabled: true,
    });
    const issue = await newIssue(store, project.id, old(6));
    const claim = { issueId: issue.id, destinationId: dest.id, provider: "github" as const };
    must(await integrations.claimDelivery({ ...claim, retry: false, now: new Date() }));

    await store.retention.deleteIssues([issue.id]);
    expect(await integrations.listDeliveries(issue.id)).toEqual([]);
    expect(await integrations.listDestinations(project.id)).toEqual([dest]);
  });

  it.skipIf(!get().integrations)(
    "deletes the webhook event ids received before a date, and keeps the newer ones",
    async () => {
      const store = get();
      const integrations = must(store.integrations);
      const hour = 60 * 60 * 1000;
      // Stores stamp ids with their own clock; an hour either side allows for skew.
      const anHourAgo = new Date(Date.now() - hour);
      const event = {
        eventId: `ret-${unique()}`,
        eventType: "tokens_revoked",
        provider: "slack" as const,
        removedExternalId: null,
      };
      const counted = await store.retention.countWebhookEvents(anHourAgo);
      expect(await integrations.applyConnectionEvent(event)).toBe("applied");

      // Recent: neither counted nor deleted, so a resend is still a duplicate.
      expect(await store.retention.countWebhookEvents(anHourAgo)).toBe(counted);
      while ((await store.retention.deleteWebhookEvents(anHourAgo, 100)) === 100);
      expect(await integrations.applyConnectionEvent(event)).toBe("duplicate");

      // Old enough: counted, then deleted in batches, so the id is free again.
      const inAnHour = new Date(Date.now() + hour);
      expect(await store.retention.countWebhookEvents(inAnHour)).toBeGreaterThanOrEqual(1);
      expect(await store.retention.deleteWebhookEvents(inAnHour, 1)).toBe(1);
      while ((await store.retention.deleteWebhookEvents(inAnHour, 100)) === 100);
      expect(await store.retention.countWebhookEvents(inAnHour)).toBe(0);
      expect(await integrations.applyConnectionEvent(event)).toBe("applied");
    },
  );
}

function collaborationTests(get: () => StoreWith<"collaboration">) {
  it("manages governed project tags, enforces slug uniqueness, and cascades tag deletes", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);

    const t1 = await store.collaboration.createTag({
      projectId: project.id,
      name: "Checkout Flow",
      slug: "checkout-flow",
      description: "Cart and payments",
    });
    expect(t1.name).toBe("Checkout Flow");
    expect(t1.slug).toBe("checkout-flow");
    expect(t1.description).toBe("Cart and payments");

    // Duplicate slug within the same project fails
    await expect(
      store.collaboration.createTag({
        projectId: project.id,
        name: "Checkout Flow 2",
        slug: "checkout-flow",
        description: null,
      }),
    ).rejects.toBeInstanceOf(TagConflictError);
    // and so does renaming another tag onto it (the route answers 409 for both)
    const other = await store.collaboration.createTag({
      projectId: project.id,
      name: "Other",
      slug: "other",
      description: null,
    });
    await expect(
      store.collaboration.updateTag(project.id, other.id, { name: "Checkout flow", slug: "checkout-flow" }),
    ).rejects.toBeInstanceOf(TagConflictError);
    await store.collaboration.deleteTag(project.id, other.id);
    // the same slug in another project is fine
    const elsewhere = await newProject(store);
    await store.collaboration.createTag({
      projectId: elsewhere.id,
      name: "Checkout Flow",
      slug: "checkout-flow",
      description: null,
    });

    // Attach tag to issue and verify batched read
    await store.collaboration.setIssueTags(issue.id, [t1.id], null);
    const map1 = await store.collaboration.tagsForIssues([issue.id]);
    expect(map1.get(issue.id)?.map((t) => t.name)).toEqual(["Checkout Flow"]);

    // Rename propagates immediately via normalized FK
    const renamed = must(
      await store.collaboration.updateTag(project.id, t1.id, {
        name: "Payments",
        slug: "payments",
        description: "Updated",
      }),
    );
    expect(renamed.name).toBe("Payments");
    const map2 = await store.collaboration.tagsForIssues([issue.id]);
    expect(map2.get(issue.id)?.map((t) => t.name)).toEqual(["Payments"]);

    // Filtering issues by tagId
    const byTag = await store.issues.listForProject(project.id, { tagId: t1.id });
    expect(byTag.map((i) => i.id)).toEqual([issue.id]);
    expect(await store.issues.countForProject(project.id, { tagId: t1.id })).toBe(1);

    // Deleting tag cascades issue_tags links
    await store.collaboration.deleteTag(project.id, t1.id);
    expect(await store.collaboration.listTags(project.id)).toEqual([]);
    const map3 = await store.collaboration.tagsForIssues([issue.id]);
    expect(map3.get(issue.id) ?? []).toEqual([]);
  });

  it("replaces one issue's tags, skipping repeats and ids that are not tags", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);
    const newTag = (name: string) =>
      store.collaboration.createTag({ projectId: project.id, name, slug: name.toLowerCase(), description: null });
    const zebra = await newTag("Zebra");
    const ios = await newTag("iOS");
    const names = (tags: { name: string }[] | undefined) => (tags ?? []).map((t) => t.name).sort();
    const attached = async () => names((await store.collaboration.tagsForIssues([issue.id])).get(issue.id));

    const set = await store.collaboration.setIssueTags(issue.id, [zebra.id, ios.id, zebra.id], null);
    expect(set.map((t) => t.name)).toEqual(["iOS", "Zebra"]);
    expect(await attached()).toEqual(["Zebra", "iOS"]);

    // the same tags in another order change nothing
    const again = await store.collaboration.setIssueTags(issue.id, [ios.id, zebra.id], null);
    expect(again.map((t) => t.name)).toEqual(["iOS", "Zebra"]);

    // a tag deleted since the caller read it is left out
    const kept = await store.collaboration.setIssueTags(issue.id, [ios.id, crypto.randomUUID()], null);
    expect(kept.map((t) => t.name)).toEqual(["iOS"]);
    expect(await attached()).toEqual(["iOS"]);

    expect(await store.collaboration.setIssueTags(issue.id, [], null)).toEqual([]);
    expect(await attached()).toEqual([]);

    if (store.triage) {
      const events = (await store.triage.listEvents(issue.id)).filter((e) => e.kind === "tags");
      expect(events.map((e) => [e.from, e.to])).toEqual([
        [null, "iOS, Zebra"],
        ["iOS, Zebra", "iOS"],
        ["iOS", null],
      ]);
    }
  });

  it("supports bulk attach/detach of tags and filters issues by assigneeId and unresolved threads", async () => {
    const store = get();
    const project = await newProject(store);
    const i1 = await newIssue(store, project.id);
    const i2 = await newIssue(store, project.id);
    const t1 = await store.collaboration.createTag({
      projectId: project.id,
      name: "iOS",
      slug: "ios",
      description: null,
    });
    const t2 = await store.collaboration.createTag({
      projectId: project.id,
      name: "Auth",
      slug: "auth",
      description: null,
    });

    await store.collaboration.bulkUpdateIssueTags([i1.id, i2.id], { addTagIds: [t1.id, t2.id] }, null);
    let tags = await store.collaboration.tagsForIssues([i1.id, i2.id]);
    expect(
      tags
        .get(i1.id)
        ?.map((t) => t.id)
        .sort(),
    ).toEqual([t1.id, t2.id].sort());
    expect(
      tags
        .get(i2.id)
        ?.map((t) => t.id)
        .sort(),
    ).toEqual([t1.id, t2.id].sort());

    await store.collaboration.bulkUpdateIssueTags([i1.id], { removeTagIds: [t1.id] }, null);
    tags = await store.collaboration.tagsForIssues([i1.id, i2.id]);
    expect(tags.get(i1.id)?.map((t) => t.id)).toEqual([t2.id]);
    expect(
      tags
        .get(i2.id)
        ?.map((t) => t.id)
        .sort(),
    ).toEqual([t1.id, t2.id].sort());

    // Overlapping addTagIds and removeTagIds keeps delete-before-insert ordering
    const t3 = await store.collaboration.createTag({
      projectId: project.id,
      name: "Billing",
      slug: "billing",
      description: null,
    });
    await store.collaboration.bulkUpdateIssueTags(
      [i1.id, i2.id],
      { addTagIds: [t2.id, t3.id], removeTagIds: [t1.id, t2.id] },
      null,
    );
    tags = await store.collaboration.tagsForIssues([i1.id, i2.id]);
    expect(tags.get(i1.id)?.map((t) => t.name)).toEqual(["Auth", "Billing"]);
    expect(tags.get(i2.id)?.map((t) => t.name)).toEqual(["Auth", "Billing"]);

    // bulkSetIssueTags replaces tags across issues, deduplicates inputs, and skips unchanged issues
    const i3 = await newIssue(store, project.id);
    await store.collaboration.bulkSetIssueTags([], [t1.id], null);
    const eventsBeforeSet = store.triage
      ? {
          i1: (await store.triage.listEvents(i1.id)).filter((e) => e.kind === "tags").length,
          i3: (await store.triage.listEvents(i3.id)).filter((e) => e.kind === "tags").length,
        }
      : null;

    await store.collaboration.bulkSetIssueTags([i1.id, i1.id, i3.id], [t3.id, t2.id, t2.id], null);
    tags = await store.collaboration.tagsForIssues([i1.id, i3.id]);
    expect(tags.get(i1.id)?.map((t) => t.name)).toEqual(["Auth", "Billing"]);
    expect(tags.get(i3.id)?.map((t) => t.name)).toEqual(["Auth", "Billing"]);

    if (store.triage && eventsBeforeSet) {
      // i1 was unchanged so no new event was written; i3 gained Auth, Billing
      const i1Events = (await store.triage.listEvents(i1.id)).filter((e) => e.kind === "tags");
      const i3Events = (await store.triage.listEvents(i3.id)).filter((e) => e.kind === "tags");
      expect(i1Events.length).toBe(eventsBeforeSet.i1);
      expect(i3Events.length).toBe(eventsBeforeSet.i3 + 1);
      expect(i3Events.at(-1)).toMatchObject({ kind: "tags", from: null, to: "Auth, Billing" });
    }

    // bulkSetIssueTags with [] clears tags and logs null `to` only for issues that had tags
    const i4 = await newIssue(store, project.id);
    await store.collaboration.bulkSetIssueTags([i3.id, i4.id], [], null);
    tags = await store.collaboration.tagsForIssues([i3.id, i4.id]);
    expect(tags.get(i3.id) ?? []).toEqual([]);
    expect(tags.get(i4.id) ?? []).toEqual([]);
    if (store.triage) {
      const i3Events = (await store.triage.listEvents(i3.id)).filter((e) => e.kind === "tags");
      const i4Events = (await store.triage.listEvents(i4.id)).filter((e) => e.kind === "tags");
      expect(i3Events.at(-1)).toMatchObject({ kind: "tags", from: "Auth, Billing", to: null });
      expect(i4Events).toEqual([]);
    }

    // Unresolved thread counts & filtering
    const root = await store.collaboration.createComment({
      issueId: i1.id,
      authorId: null,
      parentCommentId: null,
      body: "Can reproduce on Safari",
      mentionedUserIds: [],
    });
    const reply = await store.collaboration.createComment({
      issueId: i1.id,
      authorId: null,
      parentCommentId: root.id,
      body: "Same here",
      mentionedUserIds: [],
    });
    expect(reply.parentCommentId).toBe(root.id);

    // Second-level reply is rejected
    await expect(
      store.collaboration.createComment({
        issueId: i1.id,
        authorId: null,
        parentCommentId: reply.id,
        body: "Too deep",
        mentionedUserIds: [],
      }),
    ).rejects.toThrow();

    const countsBefore = await store.collaboration.unresolvedThreadCounts([i1.id, i2.id]);
    expect(countsBefore.get(i1.id)).toBe(1);
    expect(countsBefore.get(i2.id) ?? 0).toBe(0);

    // an open thread in another project doesn't count here
    const otherProject = await newProject(store);
    const otherIssue = await newIssue(store, otherProject.id);
    const otherRoot = await store.collaboration.createComment({
      issueId: otherIssue.id,
      authorId: null,
      parentCommentId: null,
      body: "Elsewhere",
      mentionedUserIds: [],
    });
    expect(Object.keys(otherRoot).sort()).toEqual(
      [
        "authorId",
        "body",
        "createdAt",
        "externalAuthorName",
        "externalCommentId",
        "externalDestinationId",
        "externalProvider",
        "guestEmail",
        "guestName",
        "id",
        "issueId",
        "mentionedUserIds",
        "parentCommentId",
        "resolvedAt",
        "resolvedBy",
        "updatedAt",
        "visibility",
      ].sort(),
    );

    // Public comments, guest author fields, visibility filtering, and reply inheritance
    const publicRoot = await store.collaboration.createComment({
      issueId: otherIssue.id,
      authorId: null,
      guestName: "Dana Guest",
      guestEmail: "dana@client.test",
      parentCommentId: null,
      visibility: "public",
      body: "Visible to guests",
      mentionedUserIds: [],
    });
    expect(publicRoot.visibility).toBe("public");
    expect(publicRoot.guestName).toBe("Dana Guest");
    expect(publicRoot.guestEmail).toBe("dana@client.test");

    const publicReply = await store.collaboration.createComment({
      issueId: otherIssue.id,
      authorId: null,
      parentCommentId: publicRoot.id,
      visibility: "internal",
      body: "Inherits public from parent",
      mentionedUserIds: [],
    });
    expect(publicReply.visibility).toBe("public");

    const internalReply = await store.collaboration.createComment({
      issueId: otherIssue.id,
      authorId: null,
      parentCommentId: otherRoot.id,
      visibility: "public",
      body: "Inherits internal from parent",
      mentionedUserIds: [],
    });
    expect(internalReply.visibility).toBe("internal");

    const publicOnly = await store.collaboration.listComments(otherIssue.id, { visibility: "public" });
    expect(publicOnly.map((c) => c.id).sort()).toEqual([publicRoot.id, publicReply.id].sort());
    const internalOnly = await store.collaboration.listComments(otherIssue.id, { visibility: "internal" });
    expect(internalOnly.map((c) => c.id).sort()).toEqual([otherRoot.id, internalReply.id].sort());

    const unresolvedOnly = await store.issues.listForProject(project.id, { unresolved: true });
    expect(unresolvedOnly.map((i) => i.id)).toEqual([i1.id]);
    expect(await store.issues.countForProject(project.id, { unresolved: true })).toBe(1);

    // Resolve thread
    const resolved = must(await store.collaboration.setCommentResolved(root.id, true, null));
    expect(resolved.resolvedAt).not.toBeNull();
    const countsAfter = await store.collaboration.unresolvedThreadCounts([i1.id, i2.id]);
    expect(countsAfter.get(i1.id) ?? 0).toBe(0);
    expect(await store.issues.listForProject(project.id, { unresolved: true })).toEqual([]);

    // Reopen & delete root cascades reply
    const reopened = must(await store.collaboration.setCommentResolved(root.id, false, null));
    expect(reopened.resolvedAt).toBeNull();
    await store.collaboration.deleteComment(root.id);
    expect(await store.collaboration.listComments(i1.id)).toEqual([]);
  });

  it("cascades project tags and comments when deleting a project", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);
    const tag = await store.collaboration.createTag({
      projectId: project.id,
      name: "Legacy",
      slug: "legacy",
      description: null,
    });
    await store.collaboration.setIssueTags(issue.id, [tag.id], null);
    await store.collaboration.createComment({
      issueId: issue.id,
      authorId: null,
      parentCommentId: null,
      body: "Will be deleted with project",
      mentionedUserIds: [],
    });

    await store.projects.delete(project.id);
    expect(await store.collaboration.listTags(project.id)).toEqual([]);
    expect(await store.collaboration.listComments(issue.id)).toEqual([]);
  });

  it("shows saved views to who may see them, in a project and across All projects, and drops a project's with it", async () => {
    const store = get();
    const userId = async () => (store.auth ? (await newUser({ ...store, auth: store.auth })).id : `user-${unique()}`);
    const [ada, ben] = [await userId(), await userId()];
    const [team, otherTeam] = [await newTeamId(store), await newTeamId(store)];
    const project = await newProject(store, team);
    const { createSavedView, listSavedViews, countSavedViews } = store.collaboration;
    const view = (name: string, over: Partial<Parameters<typeof createSavedView>[0]> = {}) =>
      createSavedView({
        projectId: null,
        teamId: null,
        createdBy: ada,
        name,
        visibility: "personal",
        pinned: false,
        filters: { filter: "errors", priorities: ["urgent"] },
        ...over,
      });
    const names = async (scope: Parameters<typeof listSavedViews>[0]) =>
      (await listSavedViews(scope)).map((row) => row.name).toSorted();

    const own = await view("project own", { projectId: project.id, teamId: team });
    const shared = await view("project team", { projectId: project.id, teamId: team, visibility: "team" });
    await view("all own");
    await view("all team", { teamId: team, visibility: "team" });
    await view("all other team", { teamId: otherTeam, visibility: "team" });

    const inProject = { projectId: project.id };
    expect(await names({ ...inProject, userId: ada })).toEqual(["project own", "project team"]);
    expect(await names({ ...inProject, userId: ben })).toEqual(["project team"]);
    expect(await countSavedViews({ ...inProject, userId: ben, teamId: team })).toBe(1);

    const across = { projectId: null };
    expect(await names({ ...across, userId: ada, teamIds: [team, team] })).toEqual(["all own", "all team"]);
    expect(await names({ ...across, userId: ben, teamIds: [team] })).toEqual(["all team"]);
    expect(await names({ ...across, userId: ben, teamIds: [] })).toEqual([]);
    expect(await countSavedViews({ ...across, userId: ada, teamId: team })).toBe(2);
    expect(await countSavedViews({ ...across, userId: ada, teamId: null })).toBe(1);

    const renamed = await store.collaboration.updateSavedView(own.id, { name: "renamed", pinned: true, filters: {} });
    expect(renamed).toMatchObject({ name: "renamed", pinned: true, filters: {}, visibility: "personal" });
    expect(await store.collaboration.deleteSavedView(own.id)).toBe(true);
    expect(await store.collaboration.deleteSavedView(own.id)).toBe(false);

    await store.projects.delete(project.id);
    expect(await store.collaboration.getSavedView(shared.id)).toBeNull();
    expect(await names({ ...across, userId: ada, teamIds: [team] })).toEqual(["all own", "all team"]);
  });

  it("syncs external comments, deduplicates by provider and destinationId, and preserves tombstones on comment delete", async () => {
    const store = get();
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);
    let ghDestId = "dest-gh";
    let jiraDest1Id = "dest-jira-1";
    let jiraDest2Id = "dest-jira-2";
    if (store.integrations) {
      const ghConn = await store.integrations.saveConnection({
        teamId: project.teamId,
        provider: "github",
        externalId: `inst-${unique()}`,
        label: "acme",
        auth: "app",
        credentials: null,
      });
      const ghDest = await store.integrations.saveDestination({
        projectId: project.id,
        connectionId: ghConn.id,
        provider: "github",
        config: { owner: "acme", repo: "web", labels: [], syncComments: true },
        enabled: true,
      });
      ghDestId = ghDest.id;

      const jiraConn1 = await store.integrations.saveConnection({
        teamId: project.teamId,
        provider: "jira",
        externalId: `cloud-1-${unique()}`,
        label: "site1.atlassian.net",
        auth: "oauth",
        credentials: null,
      });
      const jiraDest1 = await store.integrations.saveDestination({
        projectId: project.id,
        connectionId: jiraConn1.id,
        provider: "jira",
        config: {
          siteUrl: "https://site1.atlassian.net",
          project: { id: "10000", key: "WEB", name: "Web" },
          bug: { issueType: { id: "10001", name: "Bug" }, labels: [], fields: [], environment: false },
          feature: { issueType: { id: "10002", name: "Story" }, labels: [], fields: [], environment: false },
          syncComments: true,
        },
        enabled: true,
      });
      jiraDest1Id = jiraDest1.id;

      const project2 = await newProject(store);
      const jiraConn2 = await store.integrations.saveConnection({
        teamId: project2.teamId,
        provider: "jira",
        externalId: `cloud-2-${unique()}`,
        label: "site2.atlassian.net",
        auth: "oauth",
        credentials: null,
      });
      const jiraDest2 = await store.integrations.saveDestination({
        projectId: project2.id,
        connectionId: jiraConn2.id,
        provider: "jira",
        config: {
          siteUrl: "https://site2.atlassian.net",
          project: { id: "20000", key: "APP", name: "App" },
          bug: { issueType: { id: "20001", name: "Bug" }, labels: [], fields: [], environment: false },
          feature: { issueType: { id: "20002", name: "Story" }, labels: [], fields: [], environment: false },
          syncComments: true,
        },
        enabled: true,
      });
      jiraDest2Id = jiraDest2.id;
    }

    // Outbound comment linked to an external tracker
    const local = await store.collaboration.createComment({
      issueId: issue.id,
      authorId: null,
      parentCommentId: null,
      body: "From Tellfix",
      mentionedUserIds: [],
    });
    expect(await store.collaboration.hasExternalComment("github", ghDestId, "gh-100")).toBe(false);
    await store.collaboration.recordExternalCommentLink({
      commentId: local.id,
      provider: "github",
      destinationId: ghDestId,
      externalCommentId: "gh-100",
    });
    // Recording the same link again is idempotent
    await store.collaboration.recordExternalCommentLink({
      commentId: local.id,
      provider: "github",
      destinationId: ghDestId,
      externalCommentId: "gh-100",
    });
    expect(await store.collaboration.hasExternalComment("github", ghDestId, "gh-100")).toBe(true);
    expect(await store.collaboration.hasExternalComment("jira", jiraDest1Id, "gh-100")).toBe(false);

    // Inbound synced comment with the same (provider, destinationId, externalCommentId) is deduplicated
    const echoed = await store.collaboration.createSyncedComment({
      issueId: issue.id,
      body: "Echoed back",
      provider: "github",
      destinationId: ghDestId,
      externalCommentId: "gh-100",
      externalAuthorName: "Alice",
    });
    expect(echoed).toBeNull();

    // Two different Jira sites sharing the same site-local comment ID ("10001") do not collide
    const jira1 = await store.collaboration.createSyncedComment({
      issueId: issue.id,
      body: "From Jira site 1",
      provider: "jira",
      destinationId: jiraDest1Id,
      externalCommentId: "10001",
      externalAuthorName: "Alice",
    });
    const jira2 = await store.collaboration.createSyncedComment({
      issueId: issue.id,
      body: "From Jira site 2",
      provider: "jira",
      destinationId: jiraDest2Id,
      externalCommentId: "10001",
      externalAuthorName: "Bob",
    });
    expect(jira1).not.toBeNull();
    expect(jira2).not.toBeNull();
    expect(await store.collaboration.hasExternalComment("jira", jiraDest1Id, "10001")).toBe(true);
    expect(await store.collaboration.hasExternalComment("jira", jiraDest2Id, "10001")).toBe(true);

    // Fresh inbound synced comment creates a root comment with external attribution
    const inbound = await store.collaboration.createSyncedComment({
      issueId: issue.id,
      body: "From GitHub",
      provider: "github",
      destinationId: ghDestId,
      externalCommentId: "gh-101",
      externalAuthorName: "octocat",
    });
    expect(inbound).not.toBeNull();
    expect(inbound?.parentCommentId).toBeNull();
    expect(inbound?.authorId).toBeNull();
    expect(inbound?.externalProvider).toBe("github");
    expect(inbound?.externalDestinationId).toBe(ghDestId);
    expect(inbound?.externalCommentId).toBe("gh-101");
    expect(inbound?.externalAuthorName).toBe("octocat");
    expect(await store.collaboration.hasExternalComment("github", ghDestId, "gh-101")).toBe(true);

    // Replayed inbound webhook returns null and does not insert a duplicate row
    const replay = await store.collaboration.createSyncedComment({
      issueId: issue.id,
      body: "From GitHub",
      provider: "github",
      destinationId: ghDestId,
      externalCommentId: "gh-101",
      externalAuthorName: "octocat",
    });
    expect(replay).toBeNull();
    expect(await store.collaboration.listComments(issue.id)).toHaveLength(4);

    // Deleting a synced comment preserves its link tombstone so redeliveries never resurrect it
    if (!inbound) throw new Error("expected inbound comment");
    await store.collaboration.deleteComment(inbound.id);
    expect(await store.collaboration.hasExternalComment("github", ghDestId, "gh-101")).toBe(true);
    const resurrected = await store.collaboration.createSyncedComment({
      issueId: issue.id,
      body: "From GitHub",
      provider: "github",
      destinationId: ghDestId,
      externalCommentId: "gh-101",
      externalAuthorName: "octocat",
    });
    expect(resurrected).toBeNull();

    // Deleting the project cascades its destinations and comment links
    await store.projects.delete(project.id);
    expect(await store.collaboration.hasExternalComment("github", ghDestId, "gh-100")).toBe(false);
    expect(await store.collaboration.hasExternalComment("github", ghDestId, "gh-101")).toBe(false);
    expect(await store.collaboration.hasExternalComment("jira", jiraDest1Id, "10001")).toBe(false);
  });

  it("tracks per-comment outbound sync state and cascades on comment or destination delete", async () => {
    const store = get();
    if (!store.collaboration || !store.integrations) return;
    const project = await newProject(store);
    const issue = await newIssue(store, project.id);

    const ghConn = await store.integrations.saveConnection({
      teamId: project.teamId,
      provider: "github",
      auth: "app",
      externalId: `inst-sync-state-${unique()}`,
      label: "acme",
      credentials: null,
    });
    const ghDest = await store.integrations.saveDestination({
      projectId: project.id,
      connectionId: ghConn.id,
      provider: "github",
      enabled: true,
      config: { owner: "acme", repo: "web", labels: [], syncComments: true },
    });
    const linConn = await store.integrations.saveConnection({
      teamId: project.teamId,
      provider: "linear",
      auth: "oauth",
      externalId: `org-sync-state-${unique()}`,
      label: "Acme",
      credentials: null,
    });
    const linDest = await store.integrations.saveDestination({
      projectId: project.id,
      connectionId: linConn.id,
      provider: "linear",
      enabled: true,
      config: {
        team: { id: "t1", name: "Eng", key: "ENG" },
        bug: { labels: [] },
        feature: { labels: [] },
        syncComments: true,
      },
    });

    const c1 = await store.collaboration.createComment({
      issueId: issue.id,
      authorId: null,
      parentCommentId: null,
      visibility: "public",
      body: "Checking on this",
      mentionedUserIds: [],
    });
    const c2 = await store.collaboration.createComment({
      issueId: issue.id,
      authorId: null,
      parentCommentId: null,
      visibility: "public",
      body: "Follow-up",
      mentionedUserIds: [],
    });

    // Empty input returns empty map
    expect((await store.collaboration.listCommentSyncs([])).size).toBe(0);

    const toLinear = { commentId: c1.id, destinationId: linDest.id };
    const toGithub = { commentId: c1.id, destinationId: ghDest.id };
    const longAgo = new Date(Date.now() - 60_000);
    const claimLinear = (staleBefore = longAgo) =>
      store.collaboration.claimCommentSync({ ...toLinear, provider: "linear", staleBefore });
    const linearSync = async () =>
      (await store.collaboration.listCommentSyncs([c1.id])).get(c1.id)?.find((s) => s.destinationId === linDest.id);

    // Of two pushes at once, one gets it, and nobody else until it ends.
    expect((await Promise.all([claimLinear(), claimLinear()])).filter(Boolean)).toHaveLength(1);
    expect(await linearSync()).toMatchObject({
      ...toLinear,
      provider: "linear",
      status: "pending",
      attempts: 1,
      error: null,
      errorCode: null,
    });
    expect(await claimLinear()).toBe(false);

    // A failed one can be tried again, and so can one left pending too long.
    await store.collaboration.finishCommentSync({
      ...toLinear,
      status: "failed",
      error: "Reconnect Linear to grant comment access",
      errorCode: "needs_reauth",
    });
    expect(await linearSync()).toMatchObject({
      status: "failed",
      attempts: 1,
      error: "Reconnect Linear to grant comment access",
      errorCode: "needs_reauth",
    });
    expect(await claimLinear()).toBe(true);
    expect(await linearSync()).toMatchObject({ status: "pending", attempts: 2, error: null, errorCode: null });
    expect(await claimLinear(new Date(Date.now() + 60_000))).toBe(true);
    expect(await linearSync()).toMatchObject({ status: "pending", attempts: 3 });

    // A synced one never is, however old.
    await store.collaboration.finishCommentSync({ ...toLinear, status: "synced", error: null });
    expect(await claimLinear(new Date(Date.now() + 60_000))).toBe(false);
    expect(await linearSync()).toMatchObject({ status: "synced", attempts: 3, error: null, errorCode: null });

    // Nor is one already linked to a comment there: it is marked synced instead.
    const claimGithub = () =>
      store.collaboration.claimCommentSync({ ...toGithub, provider: "github", staleBefore: longAgo });
    expect(await claimGithub()).toBe(true);
    await store.collaboration.finishCommentSync({ ...toGithub, status: "failed", error: "GitHub returned 504" });
    await store.collaboration.recordExternalCommentLink({
      ...toGithub,
      provider: "github",
      externalCommentId: `gh-${unique()}`,
    });
    expect(await claimGithub()).toBe(false);
    expect((await store.collaboration.listCommentSyncs([c1.id])).get(c1.id)).toContainEqual(
      expect.objectContaining({ ...toGithub, status: "synced", attempts: 1, error: null }),
    );
    // One from before sync states were kept has a link and no state.
    await store.collaboration.recordExternalCommentLink({
      commentId: c2.id,
      destinationId: ghDest.id,
      provider: "github",
      externalCommentId: `gh-${unique()}`,
    });
    expect(
      await store.collaboration.claimCommentSync({
        commentId: c2.id,
        destinationId: ghDest.id,
        provider: "github",
        staleBefore: longAgo,
      }),
    ).toBe(false);

    const listed = await store.collaboration.listCommentSyncs([c1.id, c2.id]);
    expect(listed.get(c1.id)).toHaveLength(2);
    expect(listed.get(c2.id)).toHaveLength(1);

    // Deleting a destination cascades its sync rows
    await store.integrations.deleteDestination(project.id, "github", ghDest.id);
    const afterDestDelete = await store.collaboration.listCommentSyncs([c1.id, c2.id]);
    expect(afterDestDelete.get(c1.id)).toHaveLength(1);
    expect(afterDestDelete.get(c1.id)?.[0]?.destinationId).toBe(linDest.id);
    expect(afterDestDelete.get(c2.id) ?? []).toHaveLength(0);

    // Deleting a comment cascades its sync rows
    await store.collaboration.deleteComment(c1.id);
    expect((await store.collaboration.listCommentSyncs([c1.id])).size).toBe(0);
    // A push that ends after the delete leaves nothing behind.
    await store.collaboration.finishCommentSync({ ...toLinear, status: "synced", error: null });
    expect((await store.collaboration.listCommentSyncs([c1.id])).size).toBe(0);
  });
}
