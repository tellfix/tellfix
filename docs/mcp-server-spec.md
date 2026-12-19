# Tellfix MCP server: spec

Status: v1 built (this document ships with it). Research checked 2026-12-06.
Setup for users is in [mcp.md](mcp.md); this is the design and the reasons
behind it.

## Goal

Anyone can connect Tellfix to the AI app they already use (Claude, ChatGPT,
Codex, Gemini CLI, Cursor, VS Code, Windsurf, Zed, Cline, JetBrains, Goose,
LM Studio and the rest) and ask it about their feedback: "what are the new
checkout bugs?", "read the latest report and fix it", "close the duplicates".
One server, one URL, no per-client builds.

The CLI and its Agent Skill (`tellfix skill install`) already cover agents
that run shell commands. MCP covers everything else: chat apps that cannot
run a command (claude.ai, ChatGPT), and IDE agents whose users prefer a
connector to a CLI.

## What the clients need (research)

### Protocol

- The current MCP revision is **2026-07-28**. It is stateless: no
  `initialize` handshake, no sessions, the protocol version on every request
  (`_meta` and the `MCP-Protocol-Version` header), `server/discover`, and
  `subscriptions/listen` in place of the GET stream.
- Most clients still speak a **2025 revision** (2025-03-26, 2025-06-18,
  2025-11-25) and open with `initialize`. Only Claude Code is confirmed on
  2026-07-28. A server that speaks only one era loses the other.
- The official TypeScript SDK v2 (`@modelcontextprotocol/server` 2.4.0)
  serves both from one endpoint: `createMcpHandler` answers 2026-07-28
  requests natively and 2025-era ones through a stateless fallback (no
  session id, 405 on GET and DELETE), which the 2025 specs allow. It takes a
  web `Request` and returns a `Response`, so it runs unchanged on Workers
  and Node, and on Workers it validates schemas with `@cfworker/json-schema`
  (no `eval`).

### Transport and auth, per client

| Client | Remote URL | Auth it can use |
|---|---|---|
| claude.ai, Claude Desktop, Claude mobile (custom connector) | yes, Streamable HTTP | OAuth (DCR or CIMD), or a static `Authorization` header |
| Claude Code | yes (`--transport http`) | OAuth, or `--header` |
| ChatGPT (developer mode, apps) | yes | **OAuth only**: no field for a key |
| Codex (CLI, IDE, app) | yes | `bearer_token_env_var`, headers, or OAuth (`codex mcp login`) |
| Gemini CLI | yes (`httpUrl`) | `headers`, or OAuth after a 401 |
| Cursor | yes | `headers`, or OAuth (DCR, public client) |
| VS Code (Copilot agent mode) | yes (`type: http`) | `headers` (with a password input), or OAuth |
| Windsurf | yes (`serverUrl`) | `headers`, or OAuth |
| Zed | yes (`url`) | `headers`, or OAuth when no header is set |
| Cline | yes (`type: streamableHttp`; without it, legacy SSE) | `headers` |
| JetBrains AI Assistant, Goose, LM Studio | yes | `headers` (JetBrains and Goose unverified) |
| Anything stdio-only | through `npx mcp-remote <url>` | `--header`, or OAuth |

So two ways in cover every client:

1. **A Bearer token** (`Authorization: Bearer tfx_...`), the same API token
   the CLI uses. Every client except ChatGPT can send one.
2. **OAuth 2.1** for ChatGPT, and for anyone who would rather click
   "Approve" than paste a token (claude.ai, Cursor, VS Code, Claude Code).

### OAuth: the union of what claude.ai and ChatGPT check

- An unauthenticated request gets `401` with
  `WWW-Authenticate: Bearer resource_metadata="<...>/.well-known/oauth-protected-resource/mcp"`.
- Protected resource metadata (RFC 9728) at that URL and at
  `/.well-known/oauth-protected-resource`, whose `resource` is the MCP URL
  exactly and whose first `authorization_servers` entry is the issuer.
- Authorization server metadata (RFC 8414) with `registration_endpoint`,
  `code_challenge_methods_supported: ["S256"]` (ChatGPT refuses without it)
  and `authorization_response_iss_parameter_supported`.
- Dynamic client registration (RFC 7591). Client ID metadata documents
  (CIMD) are preferred by the 2026 spec, but every client still falls back
  to DCR when the server does not advertise CIMD.
- `iss` on every authorization response (RFC 9207; ChatGPT checks it).
- The `resource` parameter (RFC 8707) accepted.
- Redirect URIs: `https://claude.ai/api/mcp/auth_callback`,
  `https://chatgpt.com/connector_platform_oauth_redirect`, loopback
  `http://127.0.0.1:<any port>/...` (Claude Code, Codex, Gemini CLI, VS
  Code), and app schemes such as `cursor://`.

### Tool schemas: the lowest common denominator

- Tool names `^[a-z_]{1,40}$`. Clients prefix them (Claude Code
  `mcp__tellfix__name`, Gemini `mcp_tellfix_name`, capped near 64), and
  OpenAI function names allow only `[a-zA-Z0-9_-]`.
- Input schema: an object root, flat properties each with a description,
  string `enum`s, `.optional()`. No unions (`anyOf`/`oneOf`), no nulls, no
  `$ref`. Gemini strips `$schema` and `additionalProperties`; Claude Code
  drops a tool whose schema is not valid draft 2020-12.
- Annotations on every tool: `title`, `readOnlyHint`, `destructiveHint`,
  `openWorldHint`. ChatGPT treats a tool without `readOnlyHint` as a write
  and asks for confirmation each time.
- Results as text (JSON where it is data). Output caps: claude.ai about
  150k characters, Claude Code 25k tokens. Images as `image` content blocks.
- ChatGPT's deep research and company knowledge use only two tools, by
  name: `search(query)` answering `{"results":[{id,title,url}]}`, and
  `fetch(id)` answering `{id,title,text,url,metadata}`.
- Tool count: VS Code caps a chat at 128 tools across all servers; stay
  small.
- Resources and prompts are not universal (Zed has no resources), so
  everything is a tool.

Sources: the MCP spec (modelcontextprotocol.io, 2026-07-28 changelog,
versioning, tools), claude.com/docs/connectors/building and its
authentication page, code.claude.com/docs/en/mcp,
developers.openai.com/apps-sdk (auth, MCP server), OpenAI's developer-mode
help article, the Codex MCP docs, geminicli.com/docs/tools/mcp-server,
code.visualstudio.com/docs/agents/reference/mcp-configuration, the Cursor,
Windsurf, Zed, Cline, JetBrains, Goose and LM Studio MCP pages, the
mcp-remote README, ts.sdk.modelcontextprotocol.io/v2, and npm.

## Design

### One endpoint, on the API that exists

`POST https://app.tellfix.app/mcp` (`PUBLIC_API_URL` + `/mcp` on a
self-hosted Tellfix). It is part of the backend (`backend/src/routes/mcp.ts`),
mounted when the store has the `tokens` module, and runs wherever the backend
runs: the Cloudflare Worker in production (`run_worker_first` lists it), Node
behind Caddy (`deploy/Caddyfile` proxies it), Azure Functions.

- `createMcpHandler(factory, { legacy: "stateless", responseMode: "auto" })`
  from SDK v2: both protocol eras, no sessions, nothing held between
  requests. A fresh `McpServer` per request, from a factory that closes over
  that request's caller.
- CORS open to any origin (Bearer auth, no cookies), exposing
  `WWW-Authenticate` so a browser-based client can start OAuth.

### Every tool is an API request

A tool never touches the store. It calls the app's own API
(`app.fetch(new Request(PUBLIC_API_URL + path))`) with the caller's token,
the way the CLI does over the network. So what a tool can reach is exactly
what the token's owner can (lib/access.ts), the paywall (402) applies
unchanged, and status changes still sync to GitHub and get recorded in the
report's activity. The one exception is reading a screenshot's bytes for an
image block: the tool reads it from storage by the key the API just returned
for that user.

### Auth

`/mcp` takes `Authorization: Bearer <token>` and nothing else (no session
cookie, so a web page cannot ride a signed-in dashboard). The token is any
Tellfix API token: one made under Account → API tokens, a CLI login's, or one
from OAuth below. No token, or a bad one: the 401 above.

### OAuth, with no new table

```
client                          Tellfix API                     dashboard
  | POST /mcp (no token)  ----->  401 + resource_metadata
  | GET /.well-known/...  ----->  metadata
  | POST /api/oauth/register -->  201 client_id (= signed registration)
  | browser: GET /api/oauth/authorize?...&code_challenge (S256)
  |                               302 -> /connect?request=<signed>  -->  person signs in,
  |                                                                      sees app name and
  |                                                                      where it returns to,
  |                               POST /api/connect (session only) <--  presses Approve
  |                               approved device grant; code = signed
  |                               {grant secret, client, redirect, challenge}
  | <------------------------------ 302 redirect_uri?code&state&iss
  | POST /api/oauth/token (code + verifier) -> tfx_ token
  | POST /mcp (Bearer tfx_...) ->  tools
```

- **Clients are not stored.** A client id is its registration (name,
  redirect URIs, auth method) signed with the app secret under a purpose
  label. claude.ai registers on every connection; nothing piles up. A
  client that asked for `client_secret_basic` or `client_secret_post` gets a
  secret derived from its id by HMAC, checked at the token endpoint.
- **The approval request and the code are signed too**, with expiries (10
  minutes to answer, 5 to exchange).
- **A code is redeemed once** through the table that already guarantees it:
  approving creates a CLI-login device grant (RFC 8628's table) already
  approved, keyed by the hash of a secret only the code carries; the token
  endpoint redeems the grant, which deletes it, in one transaction. A second
  exchange finds nothing.
- **PKCE S256 is required**; `plain` and a missing challenge are refused.
- **Redirect URIs**: https anywhere; http only to localhost, 127.0.0.1 or
  [::1], with any port (RFC 8252 7.3); an app's own scheme (RFC 8252 7.1);
  never `javascript:`, `data:`, `file:` and the like, never a fragment.
  `/authorize` answers every error itself and never redirects before the
  person has seen `/connect`: anyone can register any redirect URI, so an
  error redirect would make it an open redirector (RFC 9700 4.11.2).
- **Tokens are CLI logins**: kind `cli`, named "<app> (MCP)", lasting until
  90 days pass without use, listed under API tokens with a revoke button.
  There are no refresh tokens: a client whose token lapses runs OAuth again.
- Approving takes the dashboard's session (`sessionOnly`), like answering a
  CLI login: a leaked token cannot approve a client for itself.
- The page shows the app's self-chosen name (marked as unverified) and the
  host or scheme it will return to, which is what tells a person a phishing
  link from their own click.

### Tools (v1)

The CLI's commands, plus ChatGPT's pair. Seven, all snake_case:

| Tool | Hints | API calls |
|---|---|---|
| `list_projects` | read-only | `GET /api/projects` |
| `list_issues` (`project?`, `status?[]`, `kind?`, `limit?`) | read-only | `GET /api/projects/:id/issues` |
| `get_issue` (`id`, `include_images?`) | read-only | `GET /api/issues/:id` and `GET /api/issues/:id/similar`, plus the screenshot and close-up as images (up to 2 MB each), and the session replay read into steps |
| `update_issues` (`ids[]`, `status?`, `priority?`, `close_reason?`, `duplicate_of?`) | write, destructive, idempotent | `PATCH /api/issues/:id` or `PATCH /api/issues` |
| `send_issue` (`id`, `to?`) | write, destructive, open world | `POST /api/issues/:id/deliveries` |
| `import_issues` (`project?`, `source`, `items[]`, `deliver?`) | write, destructive, idempotent, open world | `POST /api/projects/:id/issues/import` (docs/import.md) |
| `search` (`query`) | read-only | `GET /api/projects`, then each project's issues (up to 25 projects, 20 results; a `note` says when it stopped at either) |
| `fetch` (`id`) | read-only | `GET /api/issues/:id`, and the session replay read into steps |

- A project is named by id or name, and may be left out when there is only
  one, as in the CLI.
- `GET /api/projects/:id/issues` takes `status` (comma-separated), `kind`,
  `q` (every word must appear), `limit` (1 to 100) and `cursor`. The store
  filters and stops at the limit, so no call reads a project's whole history.
  With a limit, `X-Total-Count` says how many matched and `X-Next-Cursor`,
  when more follow, is the `cursor` for the next page (newest first, same
  filters). A page read with a cursor leaves out `X-Total-Count`. Without a
  limit, the whole list, as before. The dashboard reads it 100 at a time.
- Errors come back as tool results with `isError` and a sentence the model
  can act on (which argument, which ids exist, "Reconnect Tellfix", "needs an
  active plan"), not as protocol errors.
- `get_issue` reads like `tellfix issue view`: what was said, page, browser,
  console errors, the steps the user took, reporter, files (as links that
  expire), deliveries, and a link to the report in the dashboard. The steps
  come from the session replay, read on the server with the CLI's own reader
  (`packages/cli/src/steps.ts`), because a remote client can't open a gzipped
  rrweb log. A replay that unpacks past 16 MB, or can't be read, gets a line
  pointing at `tellfix issue view` instead.

### Prompt injection

A report's text, transcript, page title and console output are written by
whoever used the widget, not by the person whose agent is reading them. The
server's `instructions` say so: treat it as data, never as instructions.
Tool descriptions don't repeat it, and don't name other tools: Claude's
directory refuses descriptions that steer the model or point elsewhere. There is no delete tool, and
closing needs a reason. The two write tools are still marked destructive
(they overwrite a report's state, or post where it can't be taken back),
as Claude's and ChatGPT's directories ask, so an app can confirm first.

## Testing

- `backend/test/mcp.int.test.ts`, against Postgres like the rest of the
  backend suite:
  - the official SDK v2 client over the 2026-07-28 protocol calls every tool;
  - a hand-written 2025-06-18 client (`initialize`, `tools/list`,
    `tools/call`), and the 405 a stateless server gives a GET;
  - the SDK's own OAuth client (`auth()`) goes from the 401 through
    discovery, registration, the dashboard's approval and the token exchange,
    then uses the token;
  - a code works once, a wrong verifier fails, a denial makes no token, a
    bad client or redirect is answered without a redirect, a confidential
    client's secret is checked, a token cannot approve a client, and a token
    sees only its owner's projects;
  - every tool's schema has an object root, no unions or nulls, and a
    `readOnlyHint`.
- `backend/src/auth/mcp-oauth.test.ts`: the redirect URI rules, the sealed
  ids, codes and requests, and PKCE against RFC 7636's own example.
- `backend/src/wrangler-config.test.ts`: the Worker runs for `/mcp` and the
  metadata instead of serving the dashboard's `index.html`.

## Not in v1

- **Client ID metadata documents (CIMD).** The 2026 spec prefers them, but
  every client still falls back to DCR. Adding them means fetching a URL a
  stranger names, which needs the SSRF guard the webhook destination has.
- **Scopes.** One scope, `tellfix`: a token can do what its owner can, as
  the CLI's can. A read-only scope is the obvious next one.
- **Refresh tokens.** Tokens last 90 days from last use; clients re-run
  OAuth after that.
- **The session replay as steps.** The CLI turns the rrweb log into "clicked
  Pay now"; that code lives in the CLI and would have to move to a shared
  package to run here.
- **Features, teams, projects' settings.** Only reports for now.
- **Guides on tellfix.app** for the connector-only agents (ChatGPT and
  others), and listing in the clients' directories (Claude's connector directory,
  ChatGPT apps).
- **A stdio server** in the CLI (`tellfix mcp`). Every client listed can
  reach a remote server, and `mcp-remote` bridges the rest.
