import {
  auth,
  Client,
  StreamableHTTPClientTransport,
  type OAuthClientInformationMixed,
  type OAuthClientMetadata,
  type OAuthClientProvider,
  type OAuthTokens,
} from "@modelcontextprotocol/client";
import type { ApiToken, McpConnectAnswer, McpConnectRequest } from "@tellfix/shared";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import { app } from "../src/app.ts";
import { createApp } from "../src/create-app.ts";
import { fromEnv, lazyStore } from "../src/from-env.ts";
import { serveThenCleanUp } from "../src/runtime/workers.ts";
import { getStore } from "../src/store/index.ts";
import { authCookie, makeIssue, makeProject, makeToken, makeUser } from "./helpers.ts";
import { testDeps } from "./harness.ts";

// The MCP server and the OAuth that lets an MCP client reach it, driven the
// way clients drive them: the official MCP client SDK for the 2026-07-28
// protocol and for OAuth discovery, registration and PKCE, and plain JSON-RPC
// for a 2025-era client that opens with `initialize`.

const base = testDeps.options.publicUrl;
const MCP_URL = `${base}/mcp`;

/** A fetch that serves every request from the app, as the SDK's client sends them. */
const appFetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> =>
  app.request(input instanceof Request ? input : String(input), init);

async function connect(token: string) {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), {
      fetch: appFetch,
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }),
  );
  return client;
}

function textOf(result: { content?: unknown }): string {
  const [first] = (result.content ?? []) as Array<{ type: string; text?: string }>;
  return first?.type === "text" ? (first.text ?? "") : "";
}

/** A 2025-era JSON-RPC request, as a client from before 2026-07-28 sends it. */
async function legacy(token: string, method: string, params: object, id = 1) {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  // The answer may be plain JSON or one SSE event; a 2025 client takes both.
  const raw = await res.text();
  const json = res.headers.get("content-type")?.includes("text/event-stream")
    ? raw
        .split("\n")
        .find((line) => line.startsWith("data: "))!
        .slice("data: ".length)
    : raw;
  return { status: res.status, body: JSON.parse(json) as { result?: Record<string, unknown>; error?: unknown } };
}

// A 1x1 PNG.
const PNG = Uint8Array.from(
  atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="),
  (char) => char.charCodeAt(0),
);

describe("the MCP endpoint", () => {
  it("answers a request without a token with a 401 that points at the OAuth metadata", async () => {
    const res = await app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="tellfix"`,
    );

    const wrong = await app.request("/mcp", { method: "POST", headers: { authorization: "Bearer tfx_nope" } });
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("publishes the metadata a client discovers OAuth from", async () => {
    for (const path of ["/.well-known/oauth-protected-resource/mcp", "/.well-known/oauth-protected-resource"]) {
      const res = await app.request(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(await res.json()).toMatchObject({ resource: MCP_URL, authorization_servers: [base] });
    }
    const server = await app.request("/.well-known/oauth-authorization-server");
    expect(await server.json()).toMatchObject({
      issuer: base,
      authorization_endpoint: `${base}/api/oauth/authorize`,
      token_endpoint: `${base}/api/oauth/token`,
      registration_endpoint: `${base}/api/oauth/register`,
      code_challenge_methods_supported: ["S256"],
      authorization_response_iss_parameter_supported: true,
    });
  });

  it("serves the 2026-07-28 protocol to the SDK's client: every tool, with hints clients rely on", async () => {
    const me = await makeUser("ada@acme.test");
    const project = await makeProject(me.id);
    const issue = await makeIssue(project.id, {
      text: "Checkout button does nothing",
      metadata: {
        url: "https://shop.acme.test/checkout",
        title: "Checkout",
        viewport: { width: 1280, height: 800 },
        devicePixelRatio: 2,
        userAgent: "Firefox",
        language: "en",
        timezone: "UTC",
        consoleErrors: ["TypeError: cart is undefined"],
      },
      sessionKey: "sessions/checkout.json.gz",
    });
    await makeIssue(project.id, { text: "Please add dark mode", kind: "feature", screenshotKey: null, region: null });
    await testDeps.storage.put(issue.screenshotKey!, PNG, "image/png");
    // the replay as the widget uploads it: a Pay button, clicked a second in
    const replay = {
      v: 1,
      events: [
        { type: 4, data: { href: "https://shop.acme.test/checkout", width: 1280, height: 800 }, timestamp: 1_000 },
        {
          type: 2,
          timestamp: 1_000,
          data: {
            node: {
              type: 0,
              id: 1,
              childNodes: [
                {
                  type: 2,
                  id: 2,
                  tagName: "button",
                  attributes: {},
                  childNodes: [{ type: 3, id: 3, textContent: "Pay" }],
                },
              ],
            },
            initialOffset: { top: 0, left: 0 },
          },
        },
        { type: 3, timestamp: 2_000, data: { source: 2, type: 2, id: 2, x: 1, y: 1 } },
      ],
    };
    await testDeps.storage.put("sessions/checkout.json.gz", gzipSync(JSON.stringify(replay)), "application/gzip");
    const { token } = await makeToken(me.id);

    const client = await connect(token);
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual(
      [
        "fetch",
        "get_issue",
        "import_issues",
        "list_issues",
        "list_projects",
        "search",
        "send_issue",
        "update_issues",
      ].sort(),
    );
    for (const tool of tools) {
      // What ChatGPT, Gemini and Claude Code all take: an object root, a
      // read-only hint on every tool, no unions or nulls.
      expect(tool.name).toMatch(/^[a-z_]{1,40}$/);
      expect(tool.inputSchema.type).toBe("object");
      expect(typeof tool.annotations?.readOnlyHint).toBe("boolean");
      expect(JSON.stringify(tool.inputSchema)).not.toMatch(/anyOf|oneOf|"null"|\$ref/);
    }

    const projects = JSON.parse(textOf(await client.callTool({ name: "list_projects", arguments: {} })));
    expect(projects).toEqual([expect.objectContaining({ id: project.id, name: "Test Project", reports: 2 })]);

    const bugs = JSON.parse(
      textOf(await client.callTool({ name: "list_issues", arguments: { kind: "bug", status: ["new"] } })),
    );
    expect(bugs).toMatchObject({ total: 1, issues: [{ id: issue.id, said: "Checkout button does nothing" }] });
    const one = JSON.parse(textOf(await client.callTool({ name: "list_issues", arguments: { limit: 1 } })));
    expect(one).toMatchObject({ total: 2, shown: 1 });
    expect(bugs.issues[0].link).toBe(`${testDeps.options.dashboardOrigin}/projects/${project.id}/issues/${issue.id}`);

    const full = await client.callTool({ name: "get_issue", arguments: { id: issue.id } });
    expect(textOf(full)).toContain("TypeError: cart is undefined");
    expect(textOf(full)).toContain("https://shop.acme.test/checkout (Checkout)");
    expect(textOf(full)).toMatch(/0:01 +clicked the "Pay" button/);
    expect(full.content).toContainEqual({ type: "image", mimeType: "image/png", data: expect.any(String) });

    const closed = await client.callTool({
      name: "update_issues",
      arguments: { ids: [issue.id], close_reason: "duplicate" },
    });
    expect(JSON.parse(textOf(closed))).toEqual([
      { id: issue.id, status: "closed", closeReason: "duplicate", priority: "none" },
    ]);
    expect((await getStore().issues.get(issue.id))?.status).toBe("closed");

    const refused = await client.callTool({ name: "update_issues", arguments: { ids: [issue.id], status: "closed" } });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("close_reason");

    const found = JSON.parse(textOf(await client.callTool({ name: "search", arguments: { query: "dark MODE" } })));
    expect(found.results).toHaveLength(1);
    const fetched = JSON.parse(
      textOf(await client.callTool({ name: "fetch", arguments: { id: found.results[0].id } })),
    );
    expect(fetched).toMatchObject({ title: "Please add dark mode", metadata: { kind: "feature" } });

    const missing = await client.callTool({ name: "get_issue", arguments: { id: crypto.randomUUID() } });
    expect(missing.isError).toBe(true);

    await client.close();
  });

  it("imports reports through the API, once", async () => {
    const me = await makeUser();
    await makeProject(me.id);
    const { token } = await makeToken(me.id);
    const client = await connect(token);
    const items = [
      { original_id: "77", title: "Footer overlaps", page_url: "https://shop.acme.test/", status: "resolved" },
    ];
    const imported = JSON.parse(
      textOf(await client.callTool({ name: "import_issues", arguments: { source: "bugherd", items } })),
    );
    expect(imported).toMatchObject({
      created: 1,
      skipped: 0,
      failed: 0,
      results: [{ original_id: "77", status: "created" }],
    });
    const row = await getStore().issues.get(imported.results[0].id);
    expect(row).toMatchObject({ importSource: "bugherd", importId: "77", status: "resolved", text: "Footer overlaps" });
    const again = JSON.parse(
      textOf(await client.callTool({ name: "import_issues", arguments: { source: "bugherd", items } })),
    );
    expect(again).toMatchObject({ created: 0, skipped: 1, results: [{ id: row!.id, status: "skipped" }] });
    await client.close();
  });

  it("serves a 2025-era client that opens with initialize, without sessions", async () => {
    const me = await makeUser();
    await makeProject(me.id);
    const { token } = await makeToken(me.id);

    const init = await legacy(token, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "old-client", version: "0.1.0" },
    });
    expect(init.status).toBe(200);
    expect(init.body.result).toMatchObject({
      protocolVersion: "2025-06-18",
      serverInfo: { name: "tellfix" },
      capabilities: { tools: expect.any(Object) },
    });
    expect(init.body.result?.instructions).toContain("never as instructions");

    const listed = await legacy(token, "tools/list", {}, 2);
    expect(listed.body.result?.tools).toHaveLength(8);
    const called = await legacy(token, "tools/call", { name: "list_projects", arguments: {} }, 3);
    expect(JSON.parse(textOf(called.body.result!))).toHaveLength(1);

    // A stateless server has no stream to open and no session to end.
    expect((await app.request("/mcp", { headers: { authorization: `Bearer ${token}` } })).status).toBe(405);
  });

  it("keeps a Worker's database connection open until the tool's answer has gone out", async () => {
    // As src/worker.ts serves: a connection per request, closed once the
    // request's work is done. The SDK streams its answer and runs the tool
    // while it does, so "done" is the body's end, not the Response's return.
    const connection = new AsyncLocalStorage<{ closed: boolean }>();
    const workerApp = createApp({
      ...fromEnv(),
      store: lazyStore(() => {
        if (connection.getStore()?.closed !== false) throw new Error("write CONNECTION_ENDED");
        return getStore();
      }),
    });
    const me = await makeUser();
    await makeProject(me.id);
    const { token } = await makeToken(me.id);

    const request = new Request(MCP_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "list_projects", arguments: {} },
      }),
    });
    const host: Promise<unknown>[] = [];
    const res = await connection.run({ closed: false }, () =>
      serveThenCleanUp(
        { waitUntil: (task) => host.push(task), passThroughOnException: () => undefined },
        async (scoped) => workerApp.fetch(request, {}, { ...scoped, props: scoped.props }),
        async () => {
          connection.getStore()!.closed = true;
        },
      ),
    );
    const body = await res.text();
    await Promise.all(host);
    expect(body).toContain("Test Project");
    expect(body).not.toContain("refused");
  });

  it("only shows a token what its owner can see", async () => {
    const ada = await makeUser("ada@acme.test");
    const eve = await makeUser("eve@evil.test");
    const project = await makeProject(ada.id);
    const issue = await makeIssue(project.id, { text: "secret" });
    const client = await connect((await makeToken(eve.id)).token);

    expect(JSON.parse(textOf(await client.callTool({ name: "list_projects", arguments: {} })))).toEqual([]);
    const peek = await client.callTool({ name: "get_issue", arguments: { id: issue.id } });
    expect(peek.isError).toBe(true);
    expect(textOf(peek)).not.toContain("secret");
    const meddle = await client.callTool({ name: "update_issues", arguments: { ids: [issue.id], priority: "high" } });
    expect(meddle.isError).toBe(true);
    expect((await getStore().issues.get(issue.id))?.priority).toBe("none");
    await client.close();
  });
});

/** An MCP client's OAuth state, as the SDK asks a real client to keep it. */
class TestProvider implements OAuthClientProvider {
  info?: OAuthClientInformationMixed;
  saved?: OAuthTokens;
  verifier = "";
  authorizationUrl?: URL;

  readonly redirectUrl = "http://127.0.0.1:33418/callback";
  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: "Test Agent",
      redirect_uris: [this.redirectUrl],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    };
  }
  clientInformation() {
    return this.info;
  }
  saveClientInformation(info: OAuthClientInformationMixed) {
    this.info = info;
  }
  tokens() {
    return this.saved;
  }
  saveTokens(tokens: OAuthTokens) {
    this.saved = tokens;
  }
  redirectToAuthorization(url: URL) {
    this.authorizationUrl = url;
  }
  saveCodeVerifier(verifier: string) {
    this.verifier = verifier;
  }
  codeVerifier() {
    return this.verifier;
  }
}

/** Follows /api/oauth/authorize to the dashboard's /connect page, and
 *  answers it as `userId` would there. */
async function approveInDashboard(authorizationUrl: URL, userId: string, decision: "approve" | "deny" = "approve") {
  const sent = await app.request(authorizationUrl.pathname + authorizationUrl.search);
  expect(sent.status).toBe(302);
  const page = new URL(sent.headers.get("location")!);
  expect(page.origin + page.pathname).toBe(`${testDeps.options.dashboardOrigin}/connect`);
  const request = page.searchParams.get("request")!;

  const cookie = await authCookie(userId);
  const shown = await app.request(`/api/connect?request=${encodeURIComponent(request)}`, { headers: { cookie } });
  expect(shown.status).toBe(200);
  const asked = (await shown.json()) as McpConnectRequest;

  const answered = await app.request("/api/connect", {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ request, decision }),
  });
  expect(answered.status).toBe(200);
  return { asked, back: new URL(((await answered.json()) as McpConnectAnswer).redirectTo) };
}

describe("connecting an MCP client with OAuth", () => {
  it("takes the SDK's client from a 401 to a working token, approved in the dashboard", async () => {
    const me = await makeUser("ada@acme.test");
    await makeProject(me.id);
    const provider = new TestProvider();

    // Discovery, registration and the redirect, all from the 401's pointer.
    expect(await auth(provider, { serverUrl: MCP_URL, fetchFn: appFetch })).toBe("REDIRECT");
    expect(provider.info?.client_id).toBeTruthy();
    const url = provider.authorizationUrl!;
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");

    const { asked, back } = await approveInDashboard(url, me.id);
    expect(asked).toMatchObject({ clientName: "Test Agent", redirectTarget: "127.0.0.1:33418" });
    expect(back.origin + back.pathname).toBe(provider.redirectUrl);
    expect(back.searchParams.get("state")).toBe(url.searchParams.get("state"));
    expect(back.searchParams.get("iss")).toBe(base);

    const code = back.searchParams.get("code")!;
    expect(await auth(provider, { serverUrl: MCP_URL, fetchFn: appFetch, authorizationCode: code, iss: base })).toBe(
      "AUTHORIZED",
    );
    const token = provider.saved!.access_token;
    expect(token).toMatch(/^tfx_/);

    // The token works on /mcp, and its owner sees it listed, by the client's name.
    const client = await connect(token);
    expect(JSON.parse(textOf(await client.callTool({ name: "list_projects", arguments: {} })))).toHaveLength(1);
    await client.close();
    const listed = await app.request("/api/tokens", { headers: { cookie: await authCookie(me.id) } });
    expect(((await listed.json()) as ApiToken[]).map((t) => t.name)).toEqual(["Test Agent (MCP)"]);

    // A code is good once.
    const again = await app.request("/api/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: provider.verifier,
        client_id: provider.info!.client_id,
        redirect_uri: provider.redirectUrl,
      }),
    });
    expect(again.status).toBe(400);
    expect(await again.json()).toMatchObject({ error: "invalid_grant" });
  });

  it("cannot be redeemed as a CLI login, which needs no verifier", async () => {
    const me = await makeUser();
    const provider = new TestProvider();
    await auth(provider, { serverUrl: MCP_URL, fetchFn: appFetch });
    const { back } = await approveInDashboard(provider.authorizationUrl!, me.id);
    const code = back.searchParams.get("code")!;

    // A code is signed, not encrypted: whoever intercepts one can read it.
    const [payload] = code.split(".");
    const { g } = JSON.parse(Buffer.from(payload!, "base64url").toString("utf8")) as { g: string };
    const asDevice = await app.request("/api/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: g }),
    });
    expect(asDevice.status).toBe(400);
    expect(await asDevice.json()).toMatchObject({ error: "invalid_grant" });
    expect(await getStore().tokens.listForUser(me.id)).toHaveLength(0);

    // The client, with its verifier, still gets its token.
    expect(await auth(provider, { serverUrl: MCP_URL, fetchFn: appFetch, authorizationCode: code, iss: base })).toBe(
      "AUTHORIZED",
    );
  });

  it("lets a client in a browser register and exchange from its own origin", async () => {
    for (const path of ["/api/oauth/register", "/api/oauth/token", "/api/oauth/revoke"]) {
      const preflight = await app.request(path, {
        method: "OPTIONS",
        headers: {
          origin: "https://vscode.dev",
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type",
        },
      });
      expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
      expect(preflight.headers.get("access-control-allow-credentials")).toBeNull();
    }
    // The dashboard's own API still answers only the dashboard, with its cookie.
    const elsewhere = await app.request("/api/me", { headers: { origin: "https://vscode.dev" } });
    expect(elsewhere.headers.get("access-control-allow-origin")).toBeNull();
    const dashboard = await app.request("/api/me", { headers: { origin: testDeps.options.dashboardOrigin } });
    expect(dashboard.headers.get("access-control-allow-origin")).toBe(testDeps.options.dashboardOrigin);
    expect(dashboard.headers.get("access-control-allow-credentials")).toBe("true");
  });

  it("refuses a state too long to carry through the approval page", async () => {
    const provider = new TestProvider();
    await auth(provider, { serverUrl: MCP_URL, fetchFn: appFetch });
    const url = provider.authorizationUrl!;
    url.searchParams.set("state", "s".repeat(1025));
    const res = await app.request(url.pathname + url.search);
    expect(res.status).toBe(400);
  });

  it("refuses a code without the verifier its challenge was made from", async () => {
    const me = await makeUser();
    const provider = new TestProvider();
    await auth(provider, { serverUrl: MCP_URL, fetchFn: appFetch });
    const { back } = await approveInDashboard(provider.authorizationUrl!, me.id);

    const res = await app.request("/api/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: back.searchParams.get("code")!,
        code_verifier: "x".repeat(43),
        client_id: provider.info!.client_id,
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid_grant" });
    expect(await getStore().tokens.listForUser(me.id)).toHaveLength(0);
  });

  it("sends a denial back to the client, and makes no token", async () => {
    const me = await makeUser();
    const provider = new TestProvider();
    await auth(provider, { serverUrl: MCP_URL, fetchFn: appFetch });
    const { back } = await approveInDashboard(provider.authorizationUrl!, me.id, "deny");
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.has("code")).toBe(false);
    expect(await getStore().tokens.listForUser(me.id)).toHaveLength(0);
  });

  it("answers a bad client or redirect itself, and never redirects to it", async () => {
    const unknown = await app.request(
      `/api/oauth/authorize?response_type=code&client_id=nope&redirect_uri=${encodeURIComponent("https://evil.test/cb")}`,
    );
    expect(unknown.status).toBe(400);

    const registered = await app.request("/api/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client_name: "Good", redirect_uris: ["https://good.test/cb"] }),
    });
    expect(registered.status).toBe(201);
    const { client_id } = (await registered.json()) as { client_id: string };
    const elsewhere = await app.request(
      `/api/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client_id)}&redirect_uri=${encodeURIComponent("https://evil.test/cb")}&code_challenge=${"a".repeat(43)}&code_challenge_method=S256`,
    );
    expect(elsewhere.status).toBe(400);

    // Even to a registered redirect, a mistake is not redirected: anyone can
    // register any URI, so that would make /authorize an open redirector.
    const plain = await app.request(
      `/api/oauth/authorize?response_type=code&client_id=${encodeURIComponent(client_id)}&code_challenge=abc&code_challenge_method=plain&state=s1`,
    );
    expect(plain.status).toBe(400);
    expect(plain.headers.get("location")).toBeNull();
    expect(await plain.json()).toMatchObject({ error: "invalid_request" });

    const badRedirect = await app.request("/api/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: ["http://evil.test/cb"] }),
    });
    expect(badRedirect.status).toBe(400);
    expect(await badRedirect.json()).toMatchObject({ error: "invalid_redirect_uri" });
  });

  it("checks a confidential client's secret", async () => {
    const me = await makeUser();
    const registered = await app.request("/api/oauth/register", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "Server App",
        redirect_uris: ["https://app.test/cb"],
        token_endpoint_auth_method: "client_secret_basic",
      }),
    });
    const client = (await registered.json()) as { client_id: string; client_secret: string };
    expect(client.client_secret).toBeTruthy();

    const verifier = "v".repeat(50);
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replaceAll("=", "");
    const authorize = new URL(`${base}/api/oauth/authorize`);
    for (const [name, value] of Object.entries({
      response_type: "code",
      client_id: client.client_id,
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: MCP_URL,
    })) {
      authorize.searchParams.set(name, value);
    }
    const { back } = await approveInDashboard(authorize, me.id);
    const exchange = (secret: string) =>
      app.request("/api/oauth/token", {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          authorization: `Basic ${btoa(`${encodeURIComponent(client.client_id)}:${secret}`)}`,
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: back.searchParams.get("code")!,
          code_verifier: verifier,
        }),
      });
    expect((await exchange("wrong")).status).toBe(401);
    const ok = await exchange(client.client_secret);
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ token_type: "Bearer", access_token: expect.stringMatching(/^tfx_/) });
  });

  it("will not let a token approve a client: that takes the dashboard's session", async () => {
    const me = await makeUser();
    const { headers } = await makeToken(me.id);
    const res = await app.request("/api/connect", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ request: "x", decision: "approve" }),
    });
    expect(res.status).toBe(403);
  });
});

// Zed adds a remote MCP server by URL in its settings and runs OAuth itself
// (zed-industries/zed, crates/context_server/src/oauth.rs and
// transport/http.rs, read Dec 16 2026). Each request below is shaped as Zed
// sends it, and each check is one Zed makes before going on, so a change
// here that would stop Zed connecting fails this test.
describe("connecting Zed", () => {
  // Zed's newest protocol and the older ones it accepts back from initialize.
  const ZED_PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

  /** A JSON-RPC message as Zed's transport posts it. */
  function zedPost(body: object, headers: Record<string, string> = {}) {
    return app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify(body),
    });
  }

  /** Zed reads either a JSON body or SSE `data:` lines. */
  async function rpcResult(res: Response) {
    const raw = await res.text();
    const json = res.headers.get("content-type")?.startsWith("text/event-stream")
      ? raw
          .split("\n")
          .find((line) => line.startsWith("data: "))!
          .slice("data: ".length)
      : raw;
    return (JSON.parse(json) as { result: Record<string, unknown> }).result;
  }

  /** Zed's form-encoded token request. */
  function zedToken(params: Record<string, string>) {
    return app.request("/api/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams(params),
    });
  }

  it("goes from the first 401 to tools/list with Zed's own requests", async () => {
    const me = await makeUser();
    await makeProject(me.id);
    const initialize = {
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "Zed", version: "0.300.0" } },
    };

    // 1. initialize with no token: a Bearer challenge Zed can parse.
    const first = await zedPost(initialize);
    expect(first.status).toBe(401);
    const challenge = first.headers.get("www-authenticate")!;
    const params = Object.fromEntries([...challenge.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
    expect(challenge.slice(0, 6).toLowerCase()).toBe("bearer");
    const metadataUrl = new URL(params.resource_metadata!);
    // Zed ignores a resource_metadata URL on another origin than the server's.
    expect(metadataUrl.origin).toBe(new URL(MCP_URL).origin);
    const scopes = params.scope!.split(" ");

    // 2. Protected resource metadata, then the issuer's metadata at the RFC 8414 path.
    const resource = (await (await app.request(metadataUrl.pathname)).json()) as { authorization_servers: string[] };
    const issuer = new URL(resource.authorization_servers[0]!);
    const issuerPath = issuer.pathname.replace(/^\/+|\/+$/g, "");
    const wellKnown = issuerPath
      ? `/.well-known/oauth-authorization-server/${issuerPath}`
      : "/.well-known/oauth-authorization-server";
    const server = (await (await app.request(wellKnown)).json()) as {
      issuer: string;
      authorization_endpoint: string;
      token_endpoint: string;
      registration_endpoint?: string;
      grant_types_supported?: string[];
      code_challenge_methods_supported?: string[];
      client_id_metadata_document_supported?: boolean;
    };
    // Zed stops on an issuer that differs (as parsed URLs) or no S256.
    expect(new URL(server.issuer).href).toBe(issuer.href);
    expect(server.code_challenge_methods_supported).toContain("S256");
    // No client ID metadata documents, so Zed registers (DCR) at the endpoint.
    expect(server.client_id_metadata_document_supported ?? false).toBe(false);
    expect(server.registration_endpoint).toBeTruthy();

    // 3. Registration: Zed's body, for the loopback listener it has just started.
    const redirectUri = "http://127.0.0.1:52817/callback";
    const grantTypes = ["authorization_code", "refresh_token"].filter(
      (g) => server.grant_types_supported?.includes(g) ?? true,
    );
    const registered = await app.request(new URL(server.registration_endpoint!).pathname, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
        client_name: "Zed",
        redirect_uris: [redirectUri],
        grant_types: grantTypes,
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: scopes.join(" "),
      }),
    });
    expect(registered.status).toBe(201);
    const { client_id: clientId, client_secret: clientSecret } = (await registered.json()) as {
      client_id: string;
      client_secret?: string;
    };
    expect(clientSecret).toBeUndefined();

    // 4. The browser: Zed's authorization URL, approved in the dashboard.
    const verifier = randomBytes(32).toString("base64url");
    const authorize = new URL(server.authorization_endpoint);
    authorize.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: scopes.join(" "),
      resource: MCP_URL,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      state: "zed-state",
    }).toString();
    const { asked, back } = await approveInDashboard(authorize, me.id);
    expect(asked).toMatchObject({ clientName: "Zed", redirectTarget: "127.0.0.1:52817" });
    expect(back.origin + back.pathname).toBe(redirectUri);
    expect(back.searchParams.get("state")).toBe("zed-state");

    // 5. The code for a token, form-encoded, with the resource.
    const exchanged = await zedToken({
      grant_type: "authorization_code",
      code: back.searchParams.get("code")!,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
      resource: MCP_URL,
    });
    expect(exchanged.status).toBe(200);
    const tokens = (await exchanged.json()) as { access_token: string; refresh_token?: string; expires_in?: number };
    expect(tokens.access_token).toMatch(/^tfx_/);
    // With no refresh token Zed asks again in the browser once expires_in passes.
    expect(tokens.expires_in).toBeGreaterThan(0);

    // 6. initialize again, the initialized notification, then the tools.
    const auth = { authorization: `Bearer ${tokens.access_token}` };
    const init = await zedPost(initialize, auth);
    expect(init.status).toBe(200);
    const version = String((await rpcResult(init)).protocolVersion);
    expect(ZED_PROTOCOLS).toContain(version);
    // Zed sends the header from 2025-06-18 on.
    const after = {
      ...auth,
      ...(["2025-11-25", "2025-06-18"].includes(version) && { "mcp-protocol-version": version }),
    };
    const initialized = await zedPost({ jsonrpc: "2.0", method: "notifications/initialized" }, after);
    expect(initialized.status).toBeLessThan(300);
    const listed = await zedPost({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, after);
    expect(listed.status).toBe(200);
    const tools = (await rpcResult(listed)).tools as Array<{ name: string }>;
    expect(tools.map((t) => t.name)).toContain("list_projects");
  });

  it("answers Zed's refresh with a token error Zed reads, so it signs in again", async () => {
    // Tellfix issues no refresh tokens, so Zed never sends one; if a client
    // does, the answer is an OAuth error body, which Zed reads as "sign in again".
    const res = await zedToken({
      grant_type: "refresh_token",
      refresh_token: "none",
      client_id: "x",
      resource: MCP_URL,
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await res.json()).toMatchObject({ error: expect.any(String) });
  });
});
