import { describe, expect, it, vi } from "vitest";

import { asanaTasks } from "./asana/tasks.ts";
import { azureDevopsWorkItems } from "./azure-devops/workitems.ts";
import { clickupTasks } from "./clickup/tasks.ts";
import type { FetchLike } from "./destination.ts";
import { gitlabIssues } from "./gitlab/issues.ts";
import { jiraIssues } from "./jira/issues.ts";
import { mondayItems } from "./monday/items.ts";
import type { Ticket, TicketFile, TicketFiles } from "./ticket.ts";
import { trelloCards } from "./trello/cards.ts";
import { DEFAULT_UPLOAD_CONCURRENCY, uploadTicketFiles } from "./uploads.ts";
import { zendeskTickets } from "./zendesk/tickets.ts";

const ALL_KEYS = ["crop", "screenshot", "video", "audio"] as const satisfies ReadonlyArray<keyof TicketFiles>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeFile(name: string, contentType = "image/png", load?: () => Promise<Uint8Array>): TicketFile {
  return {
    name,
    contentType,
    load: load ?? (async () => new TextEncoder().encode(name)),
  };
}

function makeTicket(files?: TicketFiles): Ticket {
  return {
    id: "iss_concurrent",
    createdAt: "2026-12-20T12:00:00.000Z",
    text: "Concurrent upload test report",
    metadata: {
      url: "https://app.example.com/checkout",
      title: "Checkout",
      viewport: { width: 1280, height: 720 },
      devicePixelRatio: 2,
      userAgent: "UA",
      language: "en",
      timezone: "UTC",
      consoleErrors: [],
    },
    links: {
      dashboard: "https://app.tellfix.app/i/1",
      crop: "https://api.tellfix.app/f/crop",
      screenshot: "https://api.tellfix.app/f/shot",
      video: "https://api.tellfix.app/f/video",
      audio: "https://api.tellfix.app/f/audio",
    },
    files: files ?? {
      crop: makeFile("crop.png", "image/png"),
      screenshot: makeFile("screenshot.png", "image/png"),
      video: makeFile("recording.webm", "video/webm"),
      audio: makeFile("voice.webm", "audio/webm"),
    },
  };
}

function createBarrier(expected: number, timeoutMs = 2_000) {
  let arrived = 0;
  let inFlight = 0;
  let maxInFlight = 0;
  let release: () => void = () => {};
  const allArrived = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Expected ${expected} concurrent uploads, but only ${maxInFlight} were in flight`));
    }, timeoutMs);
    release = () => {
      clearTimeout(timer);
      resolve();
    };
  });

  return {
    get maxInFlight() {
      return maxInFlight;
    },
    async enter(finishDelayMs = 0): Promise<void> {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      arrived += 1;
      if (arrived >= expected) release();
      try {
        await allArrived;
        if (finishDelayMs > 0) await sleep(finishDelayMs);
      } finally {
        inFlight -= 1;
      }
    },
  };
}

/** Reverse delay so later keys finish before earlier ones (audio -> video -> screenshot -> crop). */
function reverseDelayForName(name: string): number {
  if (name.includes("crop")) return 18;
  if (name.includes("screenshot")) return 12;
  if (name.includes("recording")) return 6;
  return 0;
}

describe("uploadTicketFiles", () => {
  it("returns an empty array when files are absent or no requested keys are present", async () => {
    expect(await uploadTicketFiles({ files: undefined, keys: ALL_KEYS, upload: async () => "x" })).toEqual([]);
    expect(
      await uploadTicketFiles({
        files: { screenshot: makeFile("shot.png") },
        keys: ["crop", "video"],
        upload: async () => "x",
      }),
    ).toEqual([]);
  });

  it("bounds concurrency for both file.load() and upload() calls", async () => {
    let activeLoads = 0;
    let maxActiveLoads = 0;
    let activeUploads = 0;
    let maxActiveUploads = 0;

    const trackedFile = (name: string): TicketFile => ({
      name,
      contentType: "application/octet-stream",
      load: async () => {
        activeLoads += 1;
        maxActiveLoads = Math.max(maxActiveLoads, activeLoads);
        await sleep(10);
        activeLoads -= 1;
        return new Uint8Array([1]);
      },
    });

    const files: TicketFiles = {
      crop: trackedFile("crop.png"),
      screenshot: trackedFile("screenshot.png"),
      video: trackedFile("recording.webm"),
      audio: trackedFile("voice.webm"),
    };

    const settled = await uploadTicketFiles({
      files,
      keys: ALL_KEYS,
      concurrency: 2,
      upload: async ({ key }) => {
        activeUploads += 1;
        maxActiveUploads = Math.max(maxActiveUploads, activeUploads);
        await sleep(15);
        activeUploads -= 1;
        return key;
      },
    });

    expect(DEFAULT_UPLOAD_CONCURRENCY).toBe(4);
    expect(maxActiveLoads).toBeLessThanOrEqual(2);
    expect(maxActiveUploads).toBe(2);
    expect(settled.map((s) => (s.ok ? s.value : null))).toEqual(["crop", "screenshot", "video", "audio"]);
  });

  it("preserves exact input key order when later uploads resolve first", async () => {
    const completionOrder: string[] = [];
    const delays: Record<keyof TicketFiles, number> = { crop: 25, screenshot: 15, video: 8, audio: 0 };

    const settled = await uploadTicketFiles({
      files: makeTicket().files,
      keys: ALL_KEYS,
      upload: async ({ key }) => {
        await sleep(delays[key]);
        completionOrder.push(key);
        return `uploaded:${key}`;
      },
    });

    expect(completionOrder[0]).toBe("audio");
    expect(settled.map((entry) => entry.key)).toEqual(["crop", "screenshot", "video", "audio"]);
    expect(settled.map((entry) => (entry.ok ? entry.value : null))).toEqual([
      "uploaded:crop",
      "uploaded:screenshot",
      "uploaded:video",
      "uploaded:audio",
    ]);
  });

  it("loads and uploads a recording with no other file in flight, and still answers in key order", async () => {
    const held = new Set<string>();
    let withVideo: string[] | undefined;
    let maxHeld = 0;
    const tracked = (key: keyof TicketFiles) =>
      makeFile(key, "application/octet-stream", async () => {
        held.add(key);
        maxHeld = Math.max(maxHeld, held.size);
        if (key === "video") withVideo = [...held];
        await sleep(1);
        return new Uint8Array([1]);
      });

    const settled = await uploadTicketFiles({
      files: {
        crop: tracked("crop"),
        screenshot: tracked("screenshot"),
        video: tracked("video"),
        audio: tracked("audio"),
      },
      keys: ALL_KEYS,
      upload: async ({ key }) => {
        await sleep(1);
        if (key === "video") expect([...held]).toEqual(["video"]);
        held.delete(key);
        return key;
      },
    });

    expect(maxHeld).toBe(3);
    expect(withVideo).toEqual(["video"]);
    expect(settled.map((s) => (s.ok ? s.value : null))).toEqual(["crop", "screenshot", "video", "audio"]);
  });

  it("isolates file.load() rejections and upload() errors without cancelling siblings", async () => {
    const files: TicketFiles = {
      crop: makeFile("crop.png", "image/png", async () => {
        throw new Error("storage read failed");
      }),
      screenshot: makeFile("screenshot.png"),
      video: makeFile("recording.webm"),
      audio: makeFile("voice.webm"),
    };

    const settled = await uploadTicketFiles({
      files,
      keys: ALL_KEYS,
      upload: async ({ key }) => {
        if (key === "video") throw new Error("HTTP 413 payload too large");
        return `ok:${key}`;
      },
    });

    expect(settled.map((e) => e.key)).toEqual(["crop", "screenshot", "video", "audio"]);
    expect(settled[0]?.ok).toBe(false);
    expect(settled[1]).toMatchObject({ key: "screenshot", ok: true, value: "ok:screenshot" });
    expect(settled[2]?.ok).toBe(false);
    expect(settled[3]).toMatchObject({ key: "audio", ok: true, value: "ok:audio" });
  });

  it("clamps non-positive or non-finite concurrency safely", async () => {
    const settled = await uploadTicketFiles({
      files: makeTicket().files,
      keys: ALL_KEYS,
      concurrency: 0,
      upload: async ({ key }) => key,
    });
    expect(settled.map((e) => (e.ok ? e.value : null))).toEqual(["crop", "screenshot", "video", "audio"]);
  });
});

describe("concurrent attachment upload regression suite across all eight adapters", () => {
  it("asanaTasks uploads the images and audio concurrently, keeps crop as imageGid, and isolates partial failure", async () => {
    const barrier = createBarrier(3);
    let updatedHtml = "";

    const fetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (url.includes("/tasks?opt_fields=gid")) {
        return jsonResponse({ data: { gid: "3001" } }, 201);
      }
      if (url.includes("/attachments")) {
        const form = init?.body as FormData;
        const name = (form.get("file") as File).name;
        await barrier.enter(reverseDelayForName(name));
        if (name === "recording.webm") return jsonResponse({ errors: [{ message: "too big" }] }, 413);
        const gid = name.replace(/\..+$/, "");
        return jsonResponse({ data: { gid: `gid_${gid}`, permanent_url: `https://asana.test/${gid}` } }, 200);
      }
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body)) as { data: { html_notes: string } };
        updatedHtml = body.data.html_notes;
        return jsonResponse({ data: { gid: "3001" } }, 200);
      }
      throw new Error(`Unexpected Asana call: ${url}`);
    };

    const result = await asanaTasks({ token: "t", workspaceId: "w", projectId: "p", fetch }).deliver(makeTicket());
    expect(result.ok).toBe(true);
    expect(barrier.maxInFlight).toBe(3);
    expect(updatedHtml).toContain('data-asana-gid="gid_crop"');
    expect(updatedHtml).toContain("https://asana.test/screenshot");
    expect(updatedHtml).toContain("https://asana.test/voice");
    // Failed video falls back to its public Tellfix link.
    expect(updatedHtml).toContain("https://api.tellfix.app/f/video");
  });

  it("clickupTasks uploads the images and audio concurrently and rewrites markdown_content with uploaded URLs", async () => {
    const barrier = createBarrier(3);
    let updatedMarkdown = "";

    const fetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (url.includes("/list/") && init?.method === "POST") {
        return jsonResponse({ id: "cu_1" }, 200);
      }
      if (url.includes("/attachment")) {
        const form = init?.body as FormData;
        const name = (form.get("attachment") as File).name;
        await barrier.enter(reverseDelayForName(name));
        if (name === "recording.webm") throw new Error("network reset");
        return jsonResponse({ url: `https://clickup.test/${name}` }, 200);
      }
      if (init?.method === "PUT") {
        updatedMarkdown = (JSON.parse(String(init.body)) as { markdown_content: string }).markdown_content;
        return jsonResponse({ id: "cu_1" }, 200);
      }
      throw new Error(`Unexpected ClickUp call: ${url}`);
    };

    const result = await clickupTasks({ token: "t", listId: "l1", fetch }).deliver(makeTicket());
    expect(result.ok).toBe(true);
    expect(barrier.maxInFlight).toBe(3);
    expect(updatedMarkdown).toContain("https://clickup.test/crop.png");
    expect(updatedMarkdown).toContain("https://clickup.test/screenshot.png");
    expect(updatedMarkdown).toContain("https://clickup.test/voice.webm");
    expect(updatedMarkdown).toContain("https://api.tellfix.app/f/video");
  });

  it("trelloCards uploads the images and audio concurrently and sets setCover only on screenshot", async () => {
    const barrier = createBarrier(3);
    const coverFlags: Record<string, string | null> = {};
    let updatedDesc = "";

    const fetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/1/cards") && init?.method === "POST") {
        return jsonResponse({ id: "card_1", shortLink: "abc123" }, 200);
      }
      if (url.includes("/attachments")) {
        const form = init?.body as FormData;
        const name = String(form.get("name"));
        coverFlags[name] = form.get("setCover") as string | null;
        await barrier.enter(reverseDelayForName(name));
        return jsonResponse({ url: `https://trello.test/${name}` }, 200);
      }
      if (init?.method === "PUT") {
        updatedDesc = (JSON.parse(String(init.body)) as { desc: string }).desc;
        return jsonResponse({ id: "card_1" }, 200);
      }
      throw new Error(`Unexpected Trello call: ${url}`);
    };

    const result = await trelloCards({ token: "t", listId: "list_1", fetch }).deliver(makeTicket());
    expect(result.ok).toBe(true);
    expect(barrier.maxInFlight).toBe(3);
    expect(coverFlags).toEqual({
      "crop.png": null,
      "screenshot.png": "true",
      "recording.webm": null,
      "voice.webm": null,
    });
    expect(updatedDesc).toContain("https://trello.test/crop.png");
    expect(updatedDesc).toContain("https://trello.test/voice.webm");
  });

  it("zendeskTickets uploads the images and audio concurrently and preserves UPLOADS token order when responses finish reversed", async () => {
    const barrier = createBarrier(3);
    let ticketPayload: { ticket: { comment: { uploads?: string[]; html_body?: string } } } | undefined;

    const fetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (url.includes("/api/v2/uploads")) {
        const filename = new URL(url).searchParams.get("filename") ?? "";
        await barrier.enter(reverseDelayForName(filename));
        const stem = filename.replace(/\..+$/, "");
        return jsonResponse(
          { upload: { token: `tok_${stem}`, attachment: { content_url: `https://zendesk.test/${stem}` } } },
          201,
        );
      }
      if (url.includes("/api/v2/tickets")) {
        ticketPayload = JSON.parse(String(init?.body)) as typeof ticketPayload;
        return jsonResponse({ ticket: { id: 99 } }, 201);
      }
      throw new Error(`Unexpected Zendesk call: ${url}`);
    };

    const result = await zendeskTickets({ token: "t", baseUrl: "https://acme.zendesk.com", fetch }).deliver(
      makeTicket(),
    );
    expect(result.ok).toBe(true);
    expect(barrier.maxInFlight).toBe(3);
    expect(ticketPayload?.ticket.comment.uploads).toEqual(["tok_crop", "tok_screenshot", "tok_recording", "tok_voice"]);
    expect(ticketPayload?.ticket.comment.html_body).toContain("https://zendesk.test/crop");
    expect(ticketPayload?.ticket.comment.html_body).toContain("https://zendesk.test/voice");
  });

  it("azureDevopsWorkItems uploads the images and audio concurrently and preserves AttachedFile relation order", async () => {
    const barrier = createBarrier(3);
    let patchOps: Array<{ op: string; path: string; value: unknown }> = [];

    const fetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (url.includes("_apis/wit/attachments")) {
        const fileName = new URL(url).searchParams.get("fileName") ?? "";
        await barrier.enter(reverseDelayForName(fileName));
        return jsonResponse({ url: `https://ado.test/attachments/${fileName}` }, 201);
      }
      if (url.includes("_apis/wit/workitems")) {
        patchOps = JSON.parse(String(init?.body)) as typeof patchOps;
        return jsonResponse({
          id: 42,
          _links: { html: { href: "https://dev.azure.com/org/proj/_workitems/edit/42" } },
        });
      }
      throw new Error(`Unexpected ADO call: ${url}`);
    };

    const result = await azureDevopsWorkItems({
      organization: "org",
      project: "proj",
      workItemType: "Bug",
      auth: { pat: "secret" },
      fetch,
    }).deliver(makeTicket());

    expect(result.ok).toBe(true);
    expect(barrier.maxInFlight).toBe(3);
    const attachedFiles = patchOps
      .filter((op) => op.path === "/relations/-")
      .map((op) => op.value as { rel: string; attributes: { comment: string } })
      .filter((rel) => rel.rel === "AttachedFile")
      .map((rel) => rel.attributes.comment);
    expect(attachedFiles).toEqual(["crop.png", "screenshot.png", "recording.webm", "voice.webm"]);
  });

  it("mondayItems uploads the images and audio concurrently and collects failed fallback links in UPLOADS order", async () => {
    const barrier = createBarrier(3);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    let replyBody = "";

    const fetch: FetchLike = async (_input, init) => {
      if (init?.body instanceof FormData) {
        const file = init.body.get("variables[file]") as File;
        await barrier.enter(reverseDelayForName(file.name));
        // Fail both video (finishes faster) and crop (finishes slower) to test deterministic UPLOADS order.
        if (file.name === "crop.png" || file.name === "recording.webm") {
          return jsonResponse({ errors: [{ message: "upload rejected" }] }, 200);
        }
        return jsonResponse({ data: { add_file_to_update: { id: `asset_${file.name}` } } }, 200);
      }
      const payload = JSON.parse(String(init?.body)) as {
        query: string;
        variables?: { parent?: string; body?: string };
      };
      if (payload.query.includes("create_item")) {
        return jsonResponse({ data: { create_item: { id: "item_1" } } }, 200);
      }
      if (payload.query.includes("create_update") && !payload.variables?.parent) {
        return jsonResponse({ data: { create_update: { id: "upd_1" } } }, 200);
      }
      if (payload.query.includes("create_update") && payload.variables?.parent) {
        replyBody = payload.variables.body ?? "";
        return jsonResponse({ data: { create_update: { id: "upd_reply" } } }, 200);
      }
      throw new Error(`Unexpected Monday call: ${payload.query}`);
    };

    try {
      const result = await mondayItems({
        token: "t",
        boardId: "123",
        appUrl: "https://acme.monday.com",
        fetch,
      }).deliver(makeTicket());

      expect(result.ok).toBe(true);
      expect(barrier.maxInFlight).toBe(3);
      const cropPos = replyBody.indexOf("Highlighted region");
      const videoPos = replyBody.indexOf("Screen recording");
      expect(cropPos).toBeGreaterThan(-1);
      expect(videoPos).toBeGreaterThan(cropPos);
      expect(replyBody).not.toContain("Screenshot");
      expect(replyBody).not.toContain("Voice note");
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("jiraIssues uploads both screenshots concurrently, warns in ATTACH order, and rewrites ADF on failure", async () => {
    const barrier = createBarrier(2);
    const warnings: string[] = [];
    let updatedBody = "";

    const fetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/issue") && init?.method === "POST") {
        return jsonResponse({ id: "100", key: "ENG-42" }, 201);
      }
      if (url.includes("/attachments")) {
        const form = init?.body as FormData;
        const name = (form.get("file") as File).name;
        await barrier.enter(reverseDelayForName(name));
        // Fail screenshot (finishes faster) and fail crop (finishes slower) to verify ATTACH warning order.
        if (name === "crop.png") return jsonResponse({ errorMessages: ["crop too large"] }, 413);
        return jsonResponse({ errorMessages: ["shot rejected"] }, 500);
      }
      if (url.endsWith("/issue/ENG-42") && init?.method === "PUT") {
        updatedBody = String(init.body);
        return jsonResponse(undefined, 204);
      }
      if (url.includes("/remotelink")) {
        return jsonResponse({ id: 1 }, 201);
      }
      throw new Error(`Unexpected Jira call: ${url}`);
    };

    const result = await jiraIssues({
      cloudId: "cloud-1",
      siteUrl: "https://acme.atlassian.net",
      projectId: "10001",
      issueTypeId: "10004",
      token: "tok",
      fetch,
      onWarning: (msg) => warnings.push(msg),
    }).deliver(makeTicket());

    expect(result.ok).toBe(true);
    expect(barrier.maxInFlight).toBe(2);
    expect(warnings).toEqual([
      "could not attach crop.png to ENG-42: crop too large",
      "could not attach screenshot.png to ENG-42: shot rejected",
    ]);
    expect(updatedBody).toContain("https://api.tellfix.app/f/crop");
    expect(updatedBody).toContain("https://api.tellfix.app/f/shot");
  });

  it("gitlabIssues uploads screenshot and crop concurrently before creating the issue", async () => {
    const barrier = createBarrier(2);
    let createdDescription = "";

    const fetch: FetchLike = async (input, init) => {
      const url = String(input);
      if (url.includes("/uploads")) {
        const raw = new TextDecoder().decode(init?.body as Uint8Array);
        const match = /filename="([^"]+)"/.exec(raw);
        const name = match?.[1] ?? "unknown";
        await barrier.enter(reverseDelayForName(name));
        return jsonResponse({ url: `/uploads/hash/${name}` }, 201);
      }
      if (url.endsWith("/issues")) {
        createdDescription = (JSON.parse(String(init?.body)) as { description: string }).description;
        return jsonResponse({ iid: 7, web_url: "https://gitlab.com/acme/app/-/issues/7" }, 201);
      }
      throw new Error(`Unexpected GitLab call: ${url}`);
    };

    const result = await gitlabIssues({ projectId: 7, token: "tok", fetch }).deliver(makeTicket());
    expect(result.ok).toBe(true);
    expect(barrier.maxInFlight).toBe(2);
    expect(createdDescription).toContain("/uploads/hash/screenshot.png");
    expect(createdDescription).toContain("/uploads/hash/crop.png");
  });
});
