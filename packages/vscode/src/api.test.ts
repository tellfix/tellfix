import { describe, expect, it } from "vitest";

import { ApiError, createApi, MAX_FILE_BYTES } from "./api.ts";
import { fakeFetch, issue, URL } from "./test/fake.ts";

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

function api(answer: Parameters<typeof fakeFetch>[0]) {
  const fetch = fakeFetch(answer);
  return { fetch, api: createApi({ url: URL, token: "tfx_tok", fetch, userAgent: "tellfix-vscode/1.0.0" }) };
}

describe("the API client", () => {
  it("asks as the signed-in person, naming itself", async () => {
    const { fetch, api: client } = api(() => ({ status: 200, body: [] }));
    await client.projects();
    expect(fetch.calls[0]).toMatchObject({ method: "GET", url: `${URL}/api/projects` });
    expect(fetch.calls[0]?.headers.authorization).toBe("Bearer tfx_tok");
    expect(fetch.calls[0]?.headers["user-agent"]).toBe("tellfix-vscode/1.0.0");
  });

  it("reads a project's reports and one report, escaping ids into the path", async () => {
    const { fetch, api: client } = api((call) => ({
      status: 200,
      body: call.url.endsWith("/issues") ? [issue()] : issue(),
    }));
    expect(await client.issues("prj/1")).toEqual([issue()]);
    expect(await client.issue("iss_1")).toEqual(issue());
    expect(fetch.calls.map((c) => c.url)).toEqual([`${URL}/api/projects/prj%2F1/issues`, `${URL}/api/issues/iss_1`]);
  });

  it("changes a report's status with PATCH", async () => {
    const { fetch, api: client } = api(() => ({
      status: 200,
      body: issue({ status: "closed", closeReason: "duplicate" }),
    }));
    const updated = await client.triage("iss_1", { status: "closed", closeReason: "duplicate" });
    expect(updated.status).toBe("closed");
    expect(fetch.calls[0]).toMatchObject({
      method: "PATCH",
      url: `${URL}/api/issues/iss_1`,
      headers: { "content-type": "application/json" },
      body: { status: "closed", closeReason: "duplicate" },
    });
  });

  it("says when the token no longer works, apart from other refusals", async () => {
    const signedOut = await api(() => ({ status: 401, body: { error: "Unauthorized" } }))
      .api.projects()
      .catch((e: unknown) => e);
    expect(signedOut).toBeInstanceOf(ApiError);
    expect((signedOut as ApiError).signedOut).toBe(true);

    const forbidden = await api(() => ({ status: 403, body: { error: "Not your project" } }))
      .api.issue("x")
      .catch((e: unknown) => e);
    expect((forbidden as ApiError).message).toBe("Not your project");
    expect((forbidden as ApiError).signedOut).toBe(false);

    const plan = await api(() => ({ status: 402, body: {} }))
      .api.projects()
      .catch((e: unknown) => e);
    expect((plan as ApiError).message).toContain("needs a plan");
  });

  it("says the server can't be reached, and when it isn't Tellfix", async () => {
    const down = api(
      () => new TypeError("fetch failed", { cause: new Error("getaddrinfo ENOTFOUND app.tellfix.app") }),
    );
    await expect(down.api.projects()).rejects.toThrow(`Could not reach ${URL}: getaddrinfo ENOTFOUND app.tellfix.app`);
    const html = api(() => ({ status: 200, bytes: new TextEncoder().encode("<html>") }));
    await expect(html.api.projects()).rejects.toThrow("did not answer with JSON");
  });

  describe("files", () => {
    it("sends the token to this server's file route only, never to a signed link elsewhere", async () => {
      const { fetch, api: client } = api(() => ({ status: 200, bytes: PNG }));
      expect(await client.file("/api/files/shot.png")).toEqual(PNG);
      expect(await client.file("https://bucket.example.net/shot.png?sig=1")).toEqual(PNG);
      // a self-hosted server calling itself by another name: fetched from this one
      await client.file("http://internal:3000/api/files/shot.png");
      expect(fetch.calls.map((c) => [c.url, c.headers.authorization])).toEqual([
        [`${URL}/api/files/shot.png`, "Bearer tfx_tok"],
        ["https://bucket.example.net/shot.png?sig=1", undefined],
        [`${URL}/api/files/shot.png`, "Bearer tfx_tok"],
      ]);
    });

    it("takes nothing that isn't a web link, failed, or is too big", async () => {
      const { fetch, api: client } = api(() => ({ status: 200, bytes: new Uint8Array(MAX_FILE_BYTES + 1) }));
      expect(await client.file("file:///etc/passwd")).toBeNull();
      expect(await client.file("javascript:alert(1)")).toBeNull();
      expect(fetch.calls).toEqual([]);
      expect(await client.file("/api/files/big.png")).toBeNull();
      expect(await api(() => ({ status: 404 })).api.file("/api/files/gone.png")).toBeNull();
      expect(await api(() => new TypeError("fetch failed")).api.file("/api/files/x.png")).toBeNull();
    });
  });
});
