import { createMcpHandler, type AuthInfo } from "@modelcontextprotocol/server";
import { Hono, type Context } from "hono";
import { cors } from "hono/cors";

import { bearerToken } from "../auth/tokens.ts";
import { createTellfixServer, type ApiCall, type ToolContext } from "../mcp/server.ts";
import { tokenOwner } from "../middleware/apiAuth.ts";
import { readStored } from "../storage/types.ts";
import type { AppEnv } from "../types.ts";
import { DEVICE_GRANT_TYPE } from "./oauth.ts";
import { AUTHORIZATION_CODE_GRANT, issuerOf, mcpUrl } from "./mcp-oauth.ts";

// /mcp: Tellfix as a Model Context Protocol server, for Claude, ChatGPT,
// Codex, Gemini CLI, Cursor, VS Code and every other MCP client. One
// endpoint, stateless (each request stands alone, so it runs on Workers as on
// Node), speaking both the 2026-07-28 protocol and the 2025 ones before it
// through the SDK's createMcpHandler. docs/mcp-server-spec.md is the design.
//
// A request carries `Authorization: Bearer <API token>`: one made in the
// dashboard, a CLI login's, or one an MCP client got through OAuth
// (routes/mcp-oauth.ts). Without one the answer is a 401 that points at the
// metadata below, which is how a client knows to start OAuth.

/** The one scope there is: a token can do what its owner can. */
const SCOPE = "tellfix";

/** The per-request tools ride to the server factory in AuthInfo's `extra`. */
const TOOLS_KEY = "tellfixTools";

function protectedResourceMetadataUrl(c: Context<AppEnv>): string {
  return `${issuerOf(c)}/.well-known/oauth-protected-resource/mcp`;
}

/** RFC 9728: what /mcp is and who issues its tokens. */
function protectedResource(c: Context<AppEnv>) {
  c.header("Cache-Control", "public, max-age=3600");
  return c.json({
    resource: mcpUrl(c),
    resource_name: "Tellfix",
    authorization_servers: [issuerOf(c)],
    bearer_methods_supported: ["header"],
    scopes_supported: [SCOPE],
  });
}

/** RFC 8414: how to get a token. */
function authorizationServer(c: Context<AppEnv>) {
  const issuer = issuerOf(c);
  c.header("Cache-Control", "public, max-age=3600");
  return c.json({
    issuer,
    authorization_endpoint: `${issuer}/api/oauth/authorize`,
    token_endpoint: `${issuer}/api/oauth/token`,
    registration_endpoint: `${issuer}/api/oauth/register`,
    revocation_endpoint: `${issuer}/api/oauth/revoke`,
    device_authorization_endpoint: `${issuer}/api/oauth/device`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: [AUTHORIZATION_CODE_GRANT, DEVICE_GRANT_TYPE],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    revocation_endpoint_auth_methods_supported: ["none"],
    scopes_supported: [SCOPE],
    authorization_response_iss_parameter_supported: true,
  });
}

/** /.well-known/*: the OAuth metadata MCP clients discover. Public, and
 *  readable from any origin, as browser-based clients fetch it too. */
export const wellKnownRoute = new Hono<AppEnv>()
  .use("*", cors())
  .get("/oauth-protected-resource", protectedResource)
  .get("/oauth-protected-resource/mcp", protectedResource)
  .get("/oauth-authorization-server", authorizationServer);

function unauthorized(c: Context<AppEnv>, sentOne: boolean) {
  const challenge = [
    `Bearer resource_metadata="${protectedResourceMetadataUrl(c)}"`,
    `scope="${SCOPE}"`,
    ...(sentOne ? ['error="invalid_token"', 'error_description="The token is not valid"'] : []),
  ].join(", ");
  c.header("WWW-Authenticate", challenge);
  return c.json(
    {
      error: sentOne
        ? "This token is not valid"
        : "Connect with OAuth, or send Authorization: Bearer <Tellfix API token>",
      code: "invalid_token",
    },
    401,
  );
}

/**
 * /mcp, served by `app` itself: each tool is a request to the app's own API
 * as the caller, so permissions and the paywall are the API's, unchanged.
 */
export function createMcpRoute(app: Hono<AppEnv>) {
  const handler = createMcpHandler(
    (ctx) => {
      const tools = ctx.authInfo?.extra?.[TOOLS_KEY] as ToolContext | undefined;
      if (!tools) throw new Error("An MCP request reached the server without its caller");
      return createTellfixServer(tools);
    },
    // "auto" answers with plain JSON unless a tool reports progress first,
    // which none does; 2025-era requests get the stateless fallback.
    { legacy: "stateless", responseMode: "auto" },
  );

  return new Hono<AppEnv>()
    .use(
      "*",
      cors({
        origin: "*",
        allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
        exposeHeaders: ["WWW-Authenticate", "Mcp-Session-Id", "Mcp-Protocol-Version"],
        maxAge: 86400,
      }),
    )
    .all("/", async (c) => {
      const sent = bearerToken(c.req.header("authorization"));
      const owner = sent ? await tokenOwner(c.get("store"), sent) : null;
      if (!sent || !owner) return unauthorized(c, sent !== null);

      let executionCtx: Context<AppEnv>["executionCtx"] | undefined;
      try {
        executionCtx = c.executionCtx;
      } catch {
        // Node: no execution context, and none needed.
      }
      const base = issuerOf(c);
      const api: ApiCall = async (method, path, body) => {
        const headers: Record<string, string> = { authorization: `Bearer ${sent}` };
        if (body !== undefined) headers["content-type"] = "application/json";
        const res = await app.fetch(
          new Request(new URL(path, base), {
            method,
            headers,
            ...(body !== undefined && { body: JSON.stringify(body) }),
          }),
          c.env,
          executionCtx,
        );
        const type = res.headers.get("content-type") ?? "";
        return {
          status: res.status,
          body: type.includes("json") ? await res.json() : await res.text(),
          headers: res.headers,
        };
      };
      const { storage, options } = c.get("deps");
      const store = c.get("store");
      const tools: ToolContext = {
        modules: { triage: Boolean(store.triage), integrations: Boolean(store.integrations) },
        api,
        readFile: (key) => readStored(storage, key),
        reportUrl: (issue) =>
          `${options.dashboardOrigin}/projects/${encodeURIComponent(issue.projectId)}/issues/${encodeURIComponent(issue.id)}`,
      };
      const authInfo: AuthInfo = {
        token: sent,
        clientId: "tellfix",
        scopes: [SCOPE],
        ...(owner.expiresAt && { expiresAt: Math.floor(owner.expiresAt.getTime() / 1000) }),
        extra: { [TOOLS_KEY]: tools, userId: owner.userId },
      };
      return untilBodyEnds(await handler.fetch(c.req.raw, { authInfo }), executionCtx);
    });
}

/**
 * The SDK answers with a streamed body and runs the tool while it streams,
 * so the request's work is not done when the Response is. A host that frees
 * the request's resources once it has the Response (the Worker closes its
 * database connection: runtime/workers.ts) is told, through waitUntil, to
 * wait for the body's end too.
 */
function untilBodyEnds(res: Response, executionCtx: { waitUntil(task: Promise<unknown>): void } | undefined) {
  if (!res.body || !executionCtx) return res;
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  executionCtx.waitUntil(res.body.pipeTo(writable).catch(() => undefined));
  return new Response(readable, { status: res.status, statusText: res.statusText, headers: res.headers });
}
