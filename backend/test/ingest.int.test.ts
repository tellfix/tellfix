import type { Issue, SharedIssue } from "@tellfix/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { stored } from "./harness.ts";
import { getStorage } from "../src/storage/index.ts";
import { LocalStorage } from "../src/storage/local.ts";
import { getStore } from "../src/store/index.ts";
import { authCookie, makeIssue, makeProject, makeUser, seedTrial, subscribeUser } from "./helpers.ts";
import { usageEvents } from "./usage-events.ts";

const transcribeMock = vi.fn<(media: Uint8Array) => Promise<string>>();
// The env-built app has no transcriber in tests; this one has a fake.
const transcribing = createApp({ ...fromEnv(), transcriber: { transcribe: (media) => transcribeMock(media) } });

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function pngFile() {
  return new File([PNG], "s.png", { type: "image/png" });
}

function payload(projectKey: string) {
  return {
    projectKey,
    region: { x: 1, y: 2, width: 3, height: 4 },
    text: "broken",
    metadata: {
      url: "http://host/app",
      title: "App",
      viewport: { width: 800, height: 600 },
      devicePixelRatio: 1,
      userAgent: "UA",
      language: "en",
      timezone: "UTC",
      consoleErrors: ["e1"],
    },
  };
}

/** The same report from the iOS SDK: no page, an app and a device. */
function appPayload(projectKey: string, app: Partial<{ id: string; version: string }> = {}) {
  const web = payload(projectKey);
  return {
    ...web,
    metadata: {
      ...web.metadata,
      url: "",
      title: "CheckoutViewController",
      userAgent: "Tellfix-iOS/0.1.0 (iPhone16,2; iOS 18.1) com.acme.app/2.3.0 (45)",
      platform: "ios",
      app: { id: "com.acme.app", name: "Acme", version: "2.3.0", build: "45", ...app },
      device: { model: "iPhone16,2", osName: "iOS", osVersion: "18.1", orientation: "portrait", network: "wifi" },
      sdk: { name: "tellfix-ios", version: "0.1.0" },
    },
  };
}

function post(fd: FormData, headers: Record<string, string> = {}, target = app) {
  return target.request("/ingest", { method: "POST", body: fd, headers });
}

function form(json: object, screenshot: File | null = pngFile()) {
  const fd = new FormData();
  fd.append("json", JSON.stringify(json));
  if (screenshot) fd.append("screenshot", screenshot);
  return fd;
}

describe("POST /ingest", () => {
  it("stores a screenshot and persists an issue (201)", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);

    const res = await post(form(payload(project.key)));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string };
    expect(body.id).toBeTruthy();

    const row = (await stored.issues(body.id))[0]!;
    expect(row.projectId).toBe(project.id);
    expect(row.text).toBe("broken");
    expect(row.region).toEqual({ x: 1, y: 2, width: 3, height: 4 });

    const storage = getStorage();
    expect(storage).toBeInstanceOf(LocalStorage);
    const bytes = await (storage as LocalStorage).read(row.screenshotKey ?? "");
    expect(Array.from(bytes.subarray(0, 4))).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("keeps the reporter and the app's own fields exactly as sent", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const identity = { id: "u1", email: "priya@acme.vet", name: "Priya Shah", phone: "+1 555 0100" };
    const fields = [
      { label: "Clinic", value: "Acme Vet", highlight: true },
      { label: "Tenant ID", value: "t-1", type: "id" },
    ];
    const json = payload(project.key);

    const res = await post(form({ ...json, metadata: { ...json.metadata, identity, fields } }));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    const row = (await stored.issues(id))[0]!;
    expect(row.metadata.identity).toEqual(identity);
    expect(row.metadata.fields).toEqual(fields);
  });

  it("stores a feature request with no capture, its kind and its importance", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const { region: _region, ...rest } = payload(project.key);
    const feature = { ...rest, text: "Export invoices to CSV", kind: "feature", importance: "important" };

    const res = await post(form(feature, null));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    const row = (await stored.issues(id))[0]!;
    expect(row).toMatchObject({ kind: "feature", importance: "important", screenshotKey: null, region: null });

    const cookie = await authCookie(user.id);
    const issue = await (await app.request(`/api/issues/${id}`, { headers: { cookie } })).json();
    expect(issue).toMatchObject({ kind: "feature", importance: "important", text: "Export invoices to CSV" });
  });

  it("stores attached files, serves them to the team and a guest link only as safe downloads, and rejects others", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const har = '{"log":{"entries":[]}}';
    const fd = form(payload(project.key));
    fd.append("attachments", new File([har], "../checkout trace.har", { type: "" }));
    fd.append("attachments", new File([PNG], "error.png", { type: "image/png" }));

    const res = await post(fd);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const row = (await stored.issues(id))[0]!;
    expect(row.attachments).toEqual([
      expect.objectContaining({ filename: "checkout trace.har", mime: "application/json", sizeBytes: har.length }),
      expect.objectContaining({ filename: "error.png", mime: "image/png", sizeBytes: PNG.length }),
    ]);

    const cookie = await authCookie(user.id);
    const issue = (await (await app.request(`/api/issues/${id}`, { headers: { cookie } })).json()) as Issue;
    const [trace, image] = issue.attachments!;
    const download = await app.request(new URL(trace!.url!).pathname, { headers: { cookie } });
    expect(download.status).toBe(200);
    expect(await download.text()).toBe(har);
    expect(download.headers.get("content-disposition")).toBe("attachment");
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
    const inline = await app.request(new URL(image!.url!).pathname, { headers: { cookie } });
    expect(inline.headers.get("content-type")).toBe("image/png");
    expect(inline.headers.get("content-disposition")).toBeNull();
    // no session, no file
    expect((await app.request(new URL(trace!.url!).pathname)).status).toBe(401);

    // A guest gets them through the link alone, never by storage key, and not once it is revoked.
    const shared = await app.request(`/api/issues/${id}/share`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: "{}",
    });
    const token = new URL(((await shared.json()) as { share: { url: string } }).share.url).pathname.split("/").at(-1)!;
    const guest = (await (await app.request(`/api/shared/${token}`)).json()) as SharedIssue;
    expect(JSON.stringify(guest)).not.toContain(row.attachments![0]!.key);
    const guestPath = new URL(guest.attachments![0]!.url!).pathname;
    const guestFile = await app.request(guestPath);
    expect(await guestFile.text()).toBe(har);
    expect(guestFile.headers.get("content-disposition")).toBe("attachment");
    expect((await app.request(`/api/shared/${token}/files/attachments/${crypto.randomUUID()}`)).status).toBe(404);
    await app.request(`/api/issues/${id}/share`, { method: "DELETE", headers: { cookie } });
    expect((await app.request(guestPath)).status).toBe(404);

    const before = await stored.issueCount(project.id);
    const html = form(payload(project.key));
    html.append("attachments", new File(["<script>alert(1)</script>"], "page.html", { type: "text/html" }));
    expect((await post(html)).status).toBe(400);
    expect(await stored.issueCount(project.id)).toBe(before);
  });

  it("files a report with no kind as a bug, and drops importance on a bug", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);

    const res = await post(form({ ...payload(project.key), importance: "critical" }));
    const { id } = (await res.json()) as { id: string };
    expect((await stored.issues(id))[0]).toMatchObject({ kind: "bug", importance: null });
  });

  it("stores a text-only bug report with no capture (201)", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const { region: _region, ...rest } = payload(project.key);

    const res = await post(form({ ...rest, kind: "bug", text: "Checkout button freezes" }, null));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    const row = (await stored.issues(id))[0]!;
    expect(row).toMatchObject({
      kind: "bug",
      text: "Checkout button freezes",
      screenshotKey: null,
      videoKey: null,
      sessionKey: null,
      audioKey: null,
    });
  });

  it("stores an audio-only bug report with no capture or text (201)", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const { region: _region, text: _text, ...rest } = payload(project.key);

    const fd = form({ ...rest, kind: "bug" }, null);
    fd.append("audio", new File([new Uint8Array([9, 8, 7])], "a.webm", { type: "audio/webm" }));
    const res = await post(fd);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    const row = (await stored.issues(id))[0]!;
    expect(row).toMatchObject({
      kind: "bug",
      text: null,
      screenshotKey: null,
      videoKey: null,
      sessionKey: null,
    });
    expect(row.audioKey).toContain("audio.webm");
  });

  it("rejects a bug report with no capture, text or audio (400)", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const res = await post(form({ ...payload(project.key), text: "   ", kind: "bug" }, null));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Missing screenshot, video, session, text or audio" });
  });

  it("rejects a feature request with nothing said (400)", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const res = await post(form({ ...payload(project.key), text: "", kind: "feature" }, null));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Missing text or audio" });
  });

  it("rejects an unknown project key (401)", async () => {
    const res = await post(form(payload("pk_does_not_exist")));
    expect(res.status).toBe(401);
  });

  it("enforces the origin allowlist (403 mismatch, 201 match)", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id, ["https://allowed.example"]);

    const bad = await post(form(payload(project.key)), { origin: "https://evil.example" });
    expect(bad.status).toBe(403);

    const good = await post(form(payload(project.key)), { origin: "https://allowed.example" });
    expect(good.status).toBe(201);
  });

  it("enforces wildcard subdomains and rejects spoofing or bare apex", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id, ["https://*.example.com"]);

    expect((await post(form(payload(project.key)), { origin: "https://app.example.com" })).status).toBe(201);
    expect((await post(form(payload(project.key)), { origin: "https://pr-1.staging.example.com" })).status).toBe(201);
    expect((await post(form(payload(project.key)), { origin: "https://evil-example.com" })).status).toBe(403);
    expect((await post(form(payload(project.key)), { origin: "https://example.com" })).status).toBe(403);
  });

  it("allows localhost and 127.0.0.1 on any port when http://localhost:* is configured", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id, ["https://app.example.com", "http://localhost:*"]);

    expect((await post(form(payload(project.key)), { origin: "http://localhost:5173" })).status).toBe(201);
    expect((await post(form(payload(project.key)), { origin: "http://127.0.0.1:3000" })).status).toBe(201);
    expect((await post(form(payload(project.key)), { origin: "http://localhost.evil.com:3000" })).status).toBe(403);
  });

  it("stores a report from an app with its app and device, and serves them back", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const json = appPayload(project.key);

    const res = await post(form(json));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect((await stored.issues(id))[0]!.metadata).toEqual(json.metadata);

    const cookie = await authCookie(user.id);
    const served = (await (await app.request(`/api/issues/${id}`, { headers: { cookie } })).json()) as {
      metadata: unknown;
    };
    expect(served.metadata).toEqual(json.metadata);
  });

  it("stores a web report without the new keys exactly as before", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const json = payload(project.key);
    const res = await post(form(json));
    const row = (await stored.issues(((await res.json()) as { id: string }).id))[0]!;
    expect(row.metadata).toEqual(json.metadata);
    expect(row.metadata).not.toHaveProperty("platform");
  });

  it("stores an app's steps as sent, but never typed text, and serves a link to them", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const events = {
      v: 1,
      events: [
        { at: 5000, type: "input", field: "Card number" },
        { at: 4000, type: "tap", label: "Pay now", element: "button", x: 1, y: 2 },
      ],
    };
    const fd = form(appPayload(project.key));
    const typed = { ...events, events: [{ ...events.events[0], text: "4242 4242 4242 4242" }, events.events[1]] };
    fd.append("events", new File([JSON.stringify(typed)], "events.json", { type: "application/json" }));

    const res = await post(fd);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const row = (await stored.issues(id))[0]!;
    expect(row.eventsKey).toBe(`${project.id}/${id}/events.json`);
    const bytes = await (getStorage() as LocalStorage).read(row.eventsKey ?? "");
    expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual(events);

    const cookie = await authCookie(user.id);
    const served = (await (await app.request(`/api/issues/${id}`, { headers: { cookie } })).json()) as {
      events?: { key: string; url?: string };
      crash?: unknown;
    };
    expect(served.events?.key).toBe(row.eventsKey);
    expect(served.events?.url).toBeTruthy();
    expect(served.crash).toBeUndefined();
  });

  it("takes a crash as a bug's capture, with no screenshot, and keeps its stack's head on the issue", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const stack = Array.from({ length: 50 }, (_, i) => `frame ${i}`).join("\n");
    const crash = {
      kind: "crash",
      at: 5000,
      reason: "REASON_CRASH",
      signal: "SIGABRT",
      stack,
      appVersion: "2.3.0",
      build: "44",
    };
    const fd = form({ ...appPayload(project.key), text: undefined }, null);
    fd.append("crash", new File([JSON.stringify(crash)], "crash.json", { type: "application/json" }));

    const res = await post(fd);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const row = (await stored.issues(id))[0]!;
    expect(row.screenshotKey).toBeNull();
    expect(row.crashKey).toBe(`${project.id}/${id}/crash.json`);
    expect(row.crash).toMatchObject({
      kind: "crash",
      at: 5000,
      reason: "REASON_CRASH",
      signal: "SIGABRT",
      stackLines: 50,
    });
    expect(row.crash?.stackHead.split("\n")).toHaveLength(30);
    // the whole of it, stack and all, in the file
    const bytes = await (getStorage() as LocalStorage).read(row.crashKey ?? "");
    expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual(crash);

    const cookie = await authCookie(user.id);
    const served = (await (await app.request(`/api/issues/${id}`, { headers: { cookie } })).json()) as {
      crash?: { key: string; url?: string; reason: string; stackLines: number };
    };
    expect(served.crash).toMatchObject({ key: row.crashKey, reason: "REASON_CRASH", stackLines: 50 });
    expect(served.crash?.url).toBeTruthy();
  });

  it("rejects steps or a crash that aren't the format (400), and stores nothing", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const bad = form(appPayload(project.key));
    bad.append(
      "events",
      new File([JSON.stringify({ v: 1, events: [{ type: "tap" }] })], "e.json", { type: "application/json" }),
    );
    expect((await post(bad)).status).toBe(400);
    const badCrash = form(appPayload(project.key), null);
    badCrash.append("crash", new File([JSON.stringify({ kind: "crash" })], "c.json", { type: "application/json" }));
    expect((await post(badCrash)).status).toBe(400);
    expect(await getStore().issues.countForProject(project.id)).toBe(0);
  });

  it("takes reports only from the project's apps, when it lists any (403 otherwise)", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    await getStore().projects.update(project.id, { allowedApps: ["com.acme.app"] });

    expect((await post(form(appPayload(project.key)))).status).toBe(201);
    const debug = appPayload(project.key, { id: "com.acme.app.debug" });
    const refused = await post(form(debug));
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: "App not allowed" });
    // an app report that doesn't say which app is refused too
    const { app: _app, ...noApp } = appPayload(project.key).metadata;
    expect((await post(form({ ...payload(project.key), metadata: noApp }))).status).toBe(403);
    // the web widget is not an app, and still reaches it
    expect((await post(form(payload(project.key)))).status).toBe(201);
  });

  it("returns the first report for a retried upload with the same Idempotency-Key (200), storing nothing", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const headers = { "idempotency-key": "6f1c2a52-4d1b-4c8e-9a1e-0d2b3c4d5e6f" };

    const first = await post(form(appPayload(project.key)), headers);
    expect(first.status).toBe(201);
    const { id } = (await first.json()) as { id: string };

    const retry = await post(form(appPayload(project.key)), headers);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ id });
    expect(await getStore().issues.countForProject(project.id)).toBe(1);

    // a key of its own is a report of its own, and so is one with no key
    expect((await post(form(appPayload(project.key)), { "idempotency-key": "other" })).status).toBe(201);
    expect((await post(form(appPayload(project.key)))).status).toBe(201);
    expect(await getStore().issues.countForProject(project.id)).toBe(3);
  });

  it.each(["ios", "android"])(
    "deduplicates a lost %s response throughout the seven-day offline queue",
    async (platform) => {
      const user = await makeUser();
      const project = await makeProject(user.id);
      const headers = { "idempotency-key": "delayed-mobile" };
      const body = appPayload(project.key);
      body.metadata.platform = platform;
      const upload = () => post(form(body), headers);
      const first = await upload();
      const now = Date.now();
      const clock = vi.spyOn(Date, "now");
      try {
        clock.mockReturnValue(now + 6 * 86400000);
        const retry = await upload();
        expect(retry.status).toBe(200);
        expect(await retry.json()).toEqual(await first.json());
        clock.mockReturnValue(now + 8 * 86400000);
        expect((await upload()).status).toBe(201);
      } finally {
        clock.mockRestore();
      }
    },
  );

  it("stores one report for two uploads with one key at once", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const headers = { "idempotency-key": "same-time" };
    const [a, b] = await Promise.all([
      post(form(appPayload(project.key)), headers),
      post(form(appPayload(project.key)), headers),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    const [idA, idB] = [((await a.json()) as { id: string }).id, ((await b.json()) as { id: string }).id];
    expect(idA).toBe(idB);
    expect(await getStore().issues.countForProject(project.id)).toBe(1);
  });

  it("rejects an Idempotency-Key that is blank, too long or not ASCII (400)", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    for (const key of [" ", "k".repeat(256), "clé"]) {
      expect((await post(form(payload(project.key)), { "idempotency-key": key })).status).toBe(400);
    }
    expect(await getStore().issues.countForProject(project.id)).toBe(0);
  });

  it("rejects a non-image screenshot (400)", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const fd = form(payload(project.key), null);
    fd.append("screenshot", new File(["x"], "s.txt", { type: "text/plain" }));
    expect((await post(fd)).status).toBe(400);
  });

  it("stores a JPEG screenshot as a .jpg, whatever image type it was sent as", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const jpeg = new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0])], "shot.jpg", { type: "image/jpg" });

    const res = await post(form(payload(project.key), jpeg));
    expect(res.status).toBe(201);
    const row = (await stored.issues(((await res.json()) as { id: string }).id))[0]!;
    expect(row.screenshotKey).toMatch(/\/screenshot\.jpg$/);
    // The close-up is cut from PNGs only.
    expect(row.cropKey).toBeNull();
  });

  it("rejects SVG and spoofed PNG screenshots (400)", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>svg-upload-test</text></svg>';

    const svgForm = form(payload(project.key), null);
    svgForm.append("screenshot", new File([svg], "screenshot.svg", { type: "image/svg+xml" }));
    expect((await post(svgForm)).status).toBe(400);

    const spoofedForm = form(payload(project.key), null);
    spoofedForm.append("screenshot", new File([svg], "screenshot.png", { type: "image/png" }));
    expect((await post(spoofedForm)).status).toBe(400);

    expect(await getStore().issues.countForProject(project.id)).toBe(0);
  });

  it("rejects a missing json part (400)", async () => {
    const fd = new FormData();
    fd.append("screenshot", pngFile());
    expect((await post(fd)).status).toBe(400);
  });

  it("keeps a report whose audio file is 0 bytes, without the audio", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const fd = form(payload(project.key));
    fd.append("audio", new File([], "voice.m4a", { type: "audio/mp4" }));
    const res = await post(fd);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const row = (await stored.issues(id))[0];
    expect(row?.screenshotKey).toBeTruthy();
    expect(row?.audioKey).toBeNull();
    expect(row?.audioMime).toBeNull();
  });

  it("strips codec parameters from audio MIME type and stores under .m4a", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const fd = form(payload(project.key));
    fd.append("audio", new File([new Uint8Array([1, 2, 3, 4])], "voice.m4a", { type: "audio/mp4;codecs=mp4a.40.2" }));

    const res = await post(fd);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const row = (await stored.issues(id))[0];
    expect(row?.audioKey).toBe(`${project.id}/${id}/audio.m4a`);
    expect(row?.audioMime).toBe("audio/mp4");
  });

  it("sniffs MP4 container magic bytes even when uploaded as audio/webm", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    // ISO BMFF header: size (4 bytes) + "ftyp" + "M4A "
    const mp4Bytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
    const fd = form(payload(project.key));
    fd.append("audio", new File([mp4Bytes], "voice.webm", { type: "audio/webm" }));

    const res = await post(fd);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const row = (await stored.issues(id))[0];
    expect(row?.audioKey).toBe(`${project.id}/${id}/audio.m4a`);
    expect(row?.audioMime).toBe("audio/mp4");

    const cookie = await authCookie(user.id);
    const served = await app.request(`/api/files/${row?.audioKey}`, { headers: { cookie } });
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("audio/mp4");
  });

  it("names a codec-qualified video by its container", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const fd = form(payload(project.key), null);
    fd.append("video", new File([new Uint8Array([1, 2, 3])], "r.mp4", { type: "video/mp4;codecs=avc1" }));
    const res = await post(fd);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const row = (await stored.issues(id))[0];
    expect(row?.videoKey).toBe(`${project.id}/${id}/recording.mp4`);
  });

  it("sniffs WebM, Ogg, and WAV container magic bytes over mislabeled client MIME", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const cases = [
      { bytes: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x01]), ext: "webm", mime: "audio/webm" },
      { bytes: new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00]), ext: "ogg", mime: "audio/ogg" },
      {
        bytes: new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]),
        ext: "wav",
        mime: "audio/wav",
      },
    ];

    for (const c of cases) {
      const fd = form(payload(project.key));
      fd.append("audio", new File([c.bytes], "voice.bin", { type: "audio/mpeg" }));
      const res = await post(fd);
      expect(res.status).toBe(201);
      const { id } = (await res.json()) as { id: string };
      const row = (await stored.issues(id))[0];
      expect(row?.audioKey).toBe(`${project.id}/${id}/audio.${c.ext}`);
      expect(row?.audioMime).toBe(c.mime);
    }
  });
});

describe("POST /ingest — voice note transcription", () => {
  beforeEach(() => {
    transcribeMock.mockReset();
  });

  function audioForm(projectKey: string) {
    const fd = form(payload(projectKey));
    fd.append("audio", new File([new Uint8Array([9, 8, 7])], "a.webm", { type: "audio/webm" }));
    return fd;
  }

  async function issueRow(id: string) {
    return (await stored.issues(id))[0]!;
  }

  it("leaves transcript status null when transcription is disabled", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);

    const res = await post(audioForm(project.key));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    const row = await issueRow(id);
    expect(row.audioKey).toContain("audio.webm");
    expect(row.audioTranscriptStatus).toBeNull();
    expect(transcribeMock).not.toHaveBeenCalled();
  });

  it("transcribes the audio in the background and stores the text", async () => {
    transcribeMock.mockResolvedValue("the checkout page crashes");
    const user = await makeUser();
    const project = await makeProject(user.id);

    const res = await post(audioForm(project.key), {}, transcribing);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    await vi.waitFor(async () => {
      const row = await issueRow(id);
      expect(row.audioTranscriptStatus).toBe("done");
      expect(row.audioTranscript).toBe("the checkout page crashes");
    });
    expect(transcribeMock).toHaveBeenCalledWith(new Uint8Array([9, 8, 7]));
  });

  it("marks the transcription failed when the provider errors", async () => {
    transcribeMock.mockRejectedValue(new Error("provider down"));
    const user = await makeUser();
    const project = await makeProject(user.id);

    const res = await post(audioForm(project.key), {}, transcribing);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    await vi.waitFor(async () => {
      const row = await issueRow(id);
      expect(row.audioTranscriptStatus).toBe("failed");
      expect(row.audioTranscript).toBeNull();
    });
  });

  it("transcribes a screen recording's audio track and stores it on video", async () => {
    transcribeMock.mockResolvedValue("so I click save and nothing happens");
    const user = await makeUser();
    const project = await makeProject(user.id);

    const fd = form(payload(project.key), null);
    fd.append("video", new File([new Uint8Array([1, 2, 3])], "r.webm", { type: "video/webm" }));
    const res = await post(fd, {}, transcribing);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    await vi.waitFor(async () => {
      const row = await issueRow(id);
      expect(row.videoTranscriptStatus).toBe("done");
      expect(row.videoTranscript).toBe("so I click save and nothing happens");
    });
    expect(transcribeMock).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]));
    const row = await issueRow(id);
    expect(row.audioTranscriptStatus).toBeNull();
  });

  it("marks a failed recording transcription on the video fields", async () => {
    transcribeMock.mockRejectedValue(new Error("provider down"));
    const user = await makeUser();
    const project = await makeProject(user.id);

    const fd = form(payload(project.key), null);
    fd.append("video", new File([new Uint8Array([1, 2, 3])], "r.webm", { type: "video/webm" }));
    const res = await post(fd, {}, transcribing);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    await vi.waitFor(async () => {
      const row = await issueRow(id);
      expect(row.videoTranscriptStatus).toBe("failed");
      expect(row.videoTranscript).toBeNull();
    });
  });

  it("transcribes an audio-only bug report in the background", async () => {
    transcribeMock.mockResolvedValue("screenshot failed but save button is broken");
    const user = await makeUser();
    const project = await makeProject(user.id);
    const { region: _region, text: _text, ...rest } = payload(project.key);

    const fd = form({ ...rest, kind: "bug" }, null);
    fd.append("audio", new File([new Uint8Array([4, 5, 6])], "a.webm", { type: "audio/webm" }));
    const res = await post(fd, {}, transcribing);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    await vi.waitFor(async () => {
      const row = await issueRow(id);
      expect(row.screenshotKey).toBeNull();
      expect(row.audioTranscriptStatus).toBe("done");
      expect(row.audioTranscript).toBe("screenshot failed but save button is broken");
    });
    expect(transcribeMock).toHaveBeenCalledWith(new Uint8Array([4, 5, 6]));
  });

  it("does not transcribe issues without audio even when enabled", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);

    const res = await post(form(payload(project.key)), {}, transcribing);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    const row = await issueRow(id);
    expect(row.audioTranscriptStatus).toBeNull();
    expect(transcribeMock).not.toHaveBeenCalled();
  });

  it("applies the per-trial transcription soft cap while still storing reports", async () => {
    transcribeMock.mockResolvedValue("trial voice note");
    const deps = fromEnv();
    const capped = createApp({
      ...deps,
      billing: { ...deps.billing!, trialTranscriptionCap: 2 },
      transcriber: { transcribe: (media) => transcribeMock(media) },
    });

    const user = await makeUser(undefined, { subscribed: false });
    await seedTrial(user);
    const project = await makeProject(user.id);

    // First two recordings are within the soft cap and get transcribed.
    for (let i = 0; i < 2; i++) {
      const res = await post(audioForm(project.key), {}, capped);
      expect(res.status).toBe(201);
      const { id } = (await res.json()) as { id: string };
      await vi.waitFor(async () => {
        expect((await issueRow(id)).audioTranscriptStatus).toBe("done");
      });
    }
    expect(transcribeMock).toHaveBeenCalledTimes(2);

    // Third recording exceeds the trial cap: report is still saved (201), but Whisper is skipped.
    const thirdRes = await post(audioForm(project.key), {}, capped);
    expect(thirdRes.status).toBe(201);
    const { id: thirdId } = (await thirdRes.json()) as { id: string };
    const thirdRow = await issueRow(thirdId);
    expect(thirdRow.audioKey).toContain("audio.webm");
    expect(thirdRow.audioTranscriptStatus).toBeNull();
    expect(transcribeMock).toHaveBeenCalledTimes(2);

    // Upgrading to a paid subscription lifts the trial transcription cap immediately.
    await subscribeUser(user.id, "active");
    const fourthRes = await post(audioForm(project.key), {}, capped);
    expect(fourthRes.status).toBe(201);
    const { id: fourthId } = (await fourthRes.json()) as { id: string };
    await vi.waitFor(async () => {
      expect((await issueRow(fourthId)).audioTranscriptStatus).toBe("done");
    });
    expect(transcribeMock).toHaveBeenCalledTimes(3);
  });
});

describe("POST /ingest: the trial's transcription slots", () => {
  function audioForm(projectKey: string) {
    const fd = form(payload(projectKey));
    fd.append("audio", new File([new Uint8Array([9, 8, 7])], "a.webm", { type: "audio/webm" }));
    return fd;
  }

  function cappedApp(cap: number) {
    const deps = fromEnv();
    return createApp({
      ...deps,
      billing: { ...deps.billing!, trialTranscriptionCap: cap },
      transcriber: { transcribe: (media) => transcribeMock(media) },
    });
  }

  async function slotsUsed(email: string) {
    return (await stored.trial(email))?.transcriptionsUsed;
  }

  it("takes one slot for a report with both a voice note and a recording", async () => {
    transcribeMock.mockResolvedValue("both");
    const user = await makeUser(undefined, { subscribed: false });
    await seedTrial(user);
    const project = await makeProject(user.id);
    const fd = form(payload(project.key));
    fd.append("audio", new File([new Uint8Array([9, 8, 7])], "a.webm", { type: "audio/webm" }));
    fd.append("video", new File([new Uint8Array([1, 2, 3])], "r.webm", { type: "video/webm" }));

    const res = await post(fd, {}, cappedApp(5));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await vi.waitFor(async () => {
      const [row] = await stored.issues(id);
      expect(row?.audioTranscriptStatus).toBe("done");
      expect(row?.videoTranscriptStatus).toBe("done");
    });
    expect(await slotsUsed(user.email)).toBe(1);
  });

  it("gives the slot back when another upload with the same key got there first", async () => {
    const user = await makeUser(undefined, { subscribed: false });
    await seedTrial(user);
    const project = await makeProject(user.id);
    const winner = await makeIssue(project.id);
    // The report is written after the slot is taken; here another upload's
    // report wins that write, as when two arrive at once.
    const create = vi.spyOn(getStore().issues, "create").mockResolvedValueOnce(winner.id);
    try {
      const res = await post(audioForm(project.key), {}, cappedApp(5));
      expect(res.status).toBe(200);
      expect(((await res.json()) as { id: string }).id).toBe(winner.id);
    } finally {
      create.mockRestore();
    }
    expect(await slotsUsed(user.email)).toBe(0);
  });

  it("keeps transcribing for a former customer, and stores the report when the billing read fails", async () => {
    transcribeMock.mockResolvedValue("still here");
    const user = await makeUser(undefined, { subscribed: false });
    await subscribeUser(user.id, "cancelled");
    const project = await makeProject(user.id);
    const res = await post(audioForm(project.key), {}, cappedApp(5));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await vi.waitFor(async () => expect((await stored.issues(id))[0]?.audioTranscriptStatus).toBe("done"));

    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = vi.spyOn(getStore().billing, "subscriptionsForUsers").mockRejectedValueOnce(new Error("db down"));
    try {
      const second = await post(audioForm(project.key), {}, cappedApp(5));
      expect(second.status).toBe(201);
    } finally {
      failing.mockRestore();
      error.mockRestore();
    }
  });
});

describe("POST /ingest: usage for the paying Owner (#422)", () => {
  it("sends each subscriber's report to Dodo's meter under their customer, keyed by the report id", async () => {
    const user = await makeUser(undefined, { subscribed: false });
    await subscribeUser(user.id, "active", { plan: "starter" });
    const project = await makeProject(user.id);

    const res = await post(form(payload(project.key)));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };

    await vi.waitFor(() => expect(usageEvents).toHaveLength(1));
    expect(usageEvents[0]).toMatchObject({ eventId: id, customerId: "cus_test", projectId: project.id });
  });

  it("stores but stops billing reports once the Owner's spend cap is reached", async () => {
    const user = await makeUser(undefined, { subscribed: false });
    await subscribeUser(user.id, "active", { plan: "starter" });
    // A $0 cap: only the 1,000 included reports may be billed.
    await getStore().billing.setSpendCap(user.id, 0);
    const project = await makeProject(user.id);
    const countUsage = vi.spyOn(getStore().billing, "countUsageForUser").mockResolvedValue(1_001);

    const res = await post(form(payload(project.key)));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect(await stored.issues(id)).toHaveLength(1);

    await vi.waitFor(() => expect(countUsage).toHaveBeenCalled());
    // Let the background work finish.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(usageEvents).toHaveLength(0);
    countUsage.mockRestore();
  });

  it("bills nothing for Founding or legacy Business, which have no overage", async () => {
    for (const plan of ["pro", "business"] as const) {
      const user = await makeUser(undefined, { subscribed: false });
      await subscribeUser(user.id, "active", { plan });
      const project = await makeProject(user.id);
      // Past the whole allowance: a metered plan would be billed and emailed.
      const countUsage = vi.spyOn(getStore().billing, "countUsageForUser").mockResolvedValue(20_000);
      try {
        expect((await post(form(payload(project.key)))).status).toBe(201);
        await new Promise((resolve) => setTimeout(resolve, 50));
      } finally {
        countUsage.mockRestore();
      }
      expect(usageEvents, plan).toHaveLength(0);
    }
  });

  it("bills nothing for an Account on its free trial", async () => {
    const user = await makeUser(undefined, { subscribed: false });
    await seedTrial(user);
    const project = await makeProject(user.id);
    expect((await post(form(payload(project.key)))).status).toBe(201);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(usageEvents).toHaveLength(0);
  });
});

describe("POST /ingest body, JSON, and metadata limits", () => {
  /** Builds an app with tight custom limits so oversized body tests stay fast. */
  function limitedApp(limits: Parameters<typeof createApp>[0]["options"]["limits"]) {
    const base = fromEnv();
    return createApp({ ...base, options: { ...base.options, limits } });
  }

  /** Serializes a FormData body into a chunked ReadableStream without Content-Length. */
  async function chunkedRequest(path: string, fd: FormData, headers: Record<string, string> = {}): Promise<Request> {
    const raw = new Request(`http://localhost${path}`, { method: "POST", body: fd });
    const contentType = raw.headers.get("content-type")!;
    const bytes = new Uint8Array(await raw.arrayBuffer());
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const chunkSize = 1024;
        for (let offset = 0; offset < bytes.length; offset += chunkSize) {
          controller.enqueue(bytes.subarray(offset, offset + chunkSize));
        }
        controller.close();
      },
    });
    return new Request(`http://localhost${path}`, {
      method: "POST",
      headers: { "content-type": contentType, "transfer-encoding": "chunked", ...headers },
      body: stream,
      duplex: "half",
    } as RequestInit);
  }

  it("rejects oversized multipart bodies with Content-Length (413) before querying the store", async () => {
    const base = fromEnv();
    const getByKey = vi.spyOn(getStore().projects, "getByKey");
    const small = createApp({ ...base, options: { ...base.options, limits: { totalBytes: 2048 } } });
    const fd = form(payload("pk_unknown_key"));
    fd.append("extra", new Blob([new Uint8Array(4096)]), "extra.bin");
    const raw = new Request("http://localhost/ingest", { method: "POST", body: fd });
    const body = await raw.arrayBuffer();
    const res = await small.request("/ingest", {
      method: "POST",
      headers: {
        "content-type": raw.headers.get("content-type")!,
        "content-length": String(body.byteLength),
      },
      body,
    });
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "Body too large" });
    expect(getByKey).not.toHaveBeenCalled();
    getByKey.mockRestore();
  });

  it("rejects oversized chunked multipart bodies without Content-Length (413) before querying the store", async () => {
    const getByKey = vi.spyOn(getStore().projects, "getByKey");
    const small = limitedApp({ totalBytes: 2048 });
    const fd = form(payload("pk_unknown_key"));
    fd.append("extra", new Blob([new Uint8Array(4096)]), "extra.bin");

    const res = await small.request(await chunkedRequest("/ingest", fd));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "Body too large" });
    expect(getByKey).not.toHaveBeenCalled();
    getByKey.mockRestore();
  });

  it("accepts a valid chunked multipart body within the configured total limit", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const small = limitedApp({ totalBytes: 16 * 1024 });

    const res = await small.request(await chunkedRequest("/ingest", form(payload(project.key))));
    expect(res.status).toBe(201);
  });

  it("rejects oversized json parts with 413 before JSON.parse", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const small = limitedApp({ jsonBytes: 128 });
    const fd = form(payload(project.key));

    const res = await post(fd, {}, small);
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "json too large" });
  });

  it("refuses a json part over the cap with 413, and cuts long metadata rather than refusing it", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const base = payload(project.key);

    // 40,000 console errors and a 250,000-character title: ~4.2 MB of JSON.
    const hugeErrors = Array.from({ length: 40_000 }, (_, i) => `err_${i}_${"E".repeat(90)}`);
    const hugeJsonRes = await post(
      form({
        ...base,
        metadata: { ...base.metadata, title: "T".repeat(250_000), consoleErrors: hugeErrors },
      }),
    );
    expect(hugeJsonRes.status).toBe(413);
    expect(await hugeJsonRes.json()).toEqual({ error: "json too large" });

    // Under the json cap, a long address, title and console errors (a widget
    // that sends them whole) are kept, cut to their caps.
    const res = await post(
      form({
        ...base,
        metadata: {
          ...base.metadata,
          url: `https://grafana.test/d/x?${"q".repeat(10_000)}`,
          title: "T".repeat(1_001),
          consoleErrors: Array.from({ length: 101 }, (_, i) => `${i}:${"e".repeat(5_000)}`),
        },
      }),
    );
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const issue = await getStore().issues.get(id);
    expect(issue?.metadata.url).toHaveLength(4_000);
    expect(issue?.metadata.title).toHaveLength(1_000);
    expect(issue?.metadata.consoleErrors).toHaveLength(100);
    expect(issue?.metadata.consoleErrors[0]?.startsWith("1:")).toBe(true);
    expect(issue?.metadata.consoleErrors.every((e) => e.length === 4_000)).toBe(true);
  });

  it("rejects an 85 MB pre-auth multipart body with 413 instead of 401", async () => {
    const fd = form(payload("pk_unknown_key"), null);
    fd.append("extra", new Blob([new Uint8Array(85 * 1024 * 1024)]), "extra.bin");
    const res = await post(fd);
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ error: "Body too large" });
  });
});
