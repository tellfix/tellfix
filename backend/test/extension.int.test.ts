import { describe, expect, it } from "vitest";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv } from "../src/from-env.ts";
import { EXTENSION_REPORTS_PER_WINDOW } from "../src/routes/extension.ts";
import { stored } from "./harness.ts";
import { addMember, authCookie, makeProject, makeTeam, makeToken, makeUser, teamOf } from "./helpers.ts";

// POST /api/extension/reports: the browser extension's reports, sent with the
// signed-in person's API token instead of from the page.

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function report(projectKey: string, metadata: Record<string, unknown> = {}) {
  const fd = new FormData();
  fd.append(
    "json",
    JSON.stringify({
      projectKey,
      text: "Checkout button does nothing",
      metadata: {
        url: "https://staging.acme.test/checkout",
        title: "Checkout",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "UA",
        language: "en",
        timezone: "UTC",
        consoleErrors: [],
        ...metadata,
      },
    }),
  );
  fd.append("screenshot", new File([PNG], "screenshot.png", { type: "image/png" }));
  return fd;
}

function send(body: FormData, headers: Record<string, string>, target = app) {
  return target.request("/api/extension/reports", { method: "POST", body, headers });
}

describe("POST /api/extension/reports", () => {
  it("stores the report in the project, marked as the extension's and signed by the account", async () => {
    const user = await makeUser("ana@acme.test");
    const project = await makeProject(user.id);
    const { headers } = await makeToken(user.id);

    // whatever the page claims, the report says who really sent it
    const res = await send(report(project.key, { identity: { email: "someone@else.test", name: "Mallory" } }), headers);
    expect(res.status).toBe(201);
    const { id, url } = (await res.json()) as { id: string; url: string };
    expect(url).toBe(
      `${fromEnv().options.dashboardOrigin.replace(/\/+$/, "")}/projects/${encodeURIComponent(project.id)}/issues/${encodeURIComponent(id)}`,
    );

    const row = (await stored.issues(id))[0]!;
    expect(row.projectId).toBe(project.id);
    expect(row.text).toBe("Checkout button does nothing");
    expect(row.screenshotKey).toBe(`${project.id}/${id}/screenshot.png`);
    expect(row.metadata.source).toBe("extension");
    expect(row.metadata.identity).toEqual({ id: user.id, email: "ana@acme.test", name: "Test" });
  });

  it("takes reports from any site: the project's allowed origins are the widget's rule, not the token's", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id, ["https://app.acme.test"]);
    const { headers } = await makeToken(user.id);
    const elsewhere = { origin: "https://preview-123.acme.dev" };

    // the widget's way in still refuses that origin
    const widget = await app.request("/ingest", { method: "POST", body: report(project.key), headers: elsewhere });
    expect(widget.status).toBe(403);

    const res = await send(report(project.key), { ...headers, ...elsewhere });
    expect(res.status).toBe(201);
  });

  it("lets any member of the project's Team report, not only its owner", async () => {
    const owner = await makeUser();
    const member = await makeUser();
    const project = await makeProject(owner.id);
    await addMember(await teamOf(owner.id), member.id, "member");
    const { headers } = await makeToken(member.id);

    expect((await send(report(project.key), headers)).status).toBe(201);
  });

  it("answers 404 for a project outside the caller's Teams, as for a key that is no project's", async () => {
    const owner = await makeUser();
    const stranger = await makeUser();
    await makeTeam(stranger.id, "Stranger's own");
    const project = await makeProject(owner.id);
    const { headers } = await makeToken(stranger.id);

    const theirs = await send(report(project.key), headers);
    expect(theirs.status).toBe(404);
    const nobodys = await send(report("pk_nobody"), headers);
    expect(nobodys.status).toBe(404);
    expect(await theirs.json()).toEqual(await nobodys.json());
  });

  it("takes a report when the Team's plan has lapsed, as /ingest does", async () => {
    const user = await makeUser(undefined, { subscribed: false });
    const project = await makeProject(user.id);
    const { headers } = await makeToken(user.id);

    expect((await send(report(project.key), headers)).status).toBe(201);
  });

  it("needs a token: the dashboard's session is refused, and nothing at all is a 401", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);

    const withCookie = await send(report(project.key), { cookie: await authCookie(user.id) });
    expect(withCookie.status).toBe(403);
    expect(((await withCookie.json()) as { code?: string }).code).toBe("token_required");

    expect((await send(report(project.key), {})).status).toBe(401);
    expect((await send(report(project.key), { authorization: "Bearer tfx_not_a_token" })).status).toBe(401);
  });

  it("checks the upload as /ingest does", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const { headers } = await makeToken(user.id);
    const bare = new FormData();
    bare.append("json", JSON.stringify({ projectKey: project.key, metadata: {} }));

    expect((await send(bare, headers)).status).toBe(400);
  });

  it("limits how many reports one account sends a minute", async () => {
    // an app of its own, so its limit starts at zero
    const own = createApp(fromEnv());
    const user = await makeUser();
    const other = await makeUser();
    const project = await makeProject(user.id);
    const { headers } = await makeToken(user.id);

    // Every attempt counts, sent or not; empty ones keep this test quick.
    for (let i = 0; i < EXTENSION_REPORTS_PER_WINDOW; i++) {
      expect((await send(new FormData(), headers, own)).status).toBe(400);
    }
    const over = await send(report(project.key), headers, own);
    expect(over.status).toBe(429);
    expect(over.headers.get("retry-after")).toBe("60");

    // someone else's budget is their own
    const theirs = await makeToken(other.id);
    expect((await send(new FormData(), theirs.headers, own)).status).toBe(400);
  });

  it("rejects oversized multipart bodies (Content-Length and chunked) with 413", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const { headers } = await makeToken(user.id);
    const base = fromEnv();
    const small = createApp({ ...base, options: { ...base.options, limits: { totalBytes: 2048 } } });

    const fd = report(project.key);
    fd.append("extra", new Blob([new Uint8Array(4096)]), "extra.bin");

    // With explicit Content-Length
    const raw = new Request("http://localhost/api/extension/reports", { method: "POST", body: fd });
    const contentType = raw.headers.get("content-type")!;
    const bytes = new Uint8Array(await raw.arrayBuffer());
    const withLength = await small.request("/api/extension/reports", {
      method: "POST",
      headers: { ...headers, "content-type": contentType, "content-length": String(bytes.byteLength) },
      body: bytes,
    });
    expect(withLength.status).toBe(413);
    expect(await withLength.json()).toEqual({ error: "Body too large" });

    // Chunked stream without Content-Length
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 1024) {
          controller.enqueue(bytes.subarray(offset, offset + 1024));
        }
        controller.close();
      },
    });
    const chunkedReq = new Request("http://localhost/api/extension/reports", {
      method: "POST",
      headers: { ...headers, "content-type": contentType, "transfer-encoding": "chunked" },
      body: stream,
      duplex: "half",
    } as RequestInit);
    const chunkedRes = await small.request(chunkedReq);
    expect(chunkedRes.status).toBe(413);
    expect(await chunkedRes.json()).toEqual({ error: "Body too large" });
  });

  it("rejects oversized json parts (413) and cuts oversized metadata fields", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const { headers } = await makeToken(user.id);
    const base = fromEnv();
    const smallJson = createApp({ ...base, options: { ...base.options, limits: { jsonBytes: 128 } } });

    const overJson = await send(report(project.key), headers, smallJson);
    expect(overJson.status).toBe(413);
    expect(await overJson.json()).toEqual({ error: "json too large" });

    // Long page metadata is cut, not a reason to lose the report.
    const longMeta = await send(
      report(project.key, { consoleErrors: Array.from({ length: 101 }, () => "err"), title: "T".repeat(1_001) }),
      headers,
    );
    expect(longMeta.status).toBe(201);
  });

  it("normalizes a trailing slash on dashboardOrigin when building the report URL", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);
    const { headers } = await makeToken(user.id);
    const base = fromEnv();
    const trailing = createApp({
      ...base,
      options: { ...base.options, dashboardOrigin: "https://app.acme.test/" },
    });

    const res = await send(report(project.key), headers, trailing);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; url: string };
    expect(body.url).toBe(`https://app.acme.test/projects/${project.id}/issues/${body.id}`);
  });
});

describe("POST /ingest and the source field", () => {
  it("never takes `source` from the page: only the extension's route sets it", async () => {
    const user = await makeUser();
    const project = await makeProject(user.id);

    const res = await app.request("/ingest", { method: "POST", body: report(project.key, { source: "extension" }) });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; url?: string };
    expect(body.url).toBeUndefined();
    expect((await stored.issues(body.id))[0]!.metadata.source).toBeUndefined();
  });
});
