# Connect Tellfix to your AI app (MCP)

Tellfix is an MCP server. Add it to Claude, ChatGPT, Codex, Gemini CLI,
Cursor, VS Code or any other MCP client, and ask about your feedback:
"what are this week's new bugs?", "read the latest checkout report and fix
it", "close these three as duplicates".

```
https://app.tellfix.app/mcp
```

On a Tellfix of your own it is your `PUBLIC_API_URL` followed by `/mcp`.

There are two ways to sign in:

- **Approve in the browser (OAuth).** Add the URL with nothing else. The
  app opens Tellfix, you check its name and press Approve. This is the only
  way for ChatGPT, and the easiest for claude.ai, Cursor and VS Code.
- **A token.** Make one in the dashboard (account menu, API tokens), keep it
  in an environment variable, and send it as `Authorization: Bearer <token>`.
  Best for CLIs, CI and shared config. Examples below use `TELLFIX_TOKEN`.

Either way the app can do what you can in Tellfix, in every team you belong
to. Every connection is listed under API tokens, where you can revoke it. A
browser approval lasts until 90 days pass without use.

## Claude

**claude.ai, Claude Desktop and mobile:** Settings → Connectors → Add custom
connector. Paste the URL and connect; you approve in the browser.

**Claude Code:**

```sh
claude mcp add --transport http tellfix https://app.tellfix.app/mcp
# then /mcp in Claude Code to approve in the browser, or with a token:
claude mcp add --transport http tellfix https://app.tellfix.app/mcp \
  --header "Authorization: Bearer $TELLFIX_TOKEN"
```

## ChatGPT

Settings → Apps → Advanced settings → turn on developer mode, then Create
app. Paste the URL, choose OAuth, and approve in the browser. Deep research
can search your reports through the `search` and `fetch` tools.

## Codex (CLI, IDE extension and app)

```toml
# ~/.codex/config.toml
[mcp_servers.tellfix]
url = "https://app.tellfix.app/mcp"
bearer_token_env_var = "TELLFIX_TOKEN"
```

Or leave out `bearer_token_env_var` and run `codex mcp login tellfix`.

## Gemini CLI

```sh
gemini mcp add --transport http tellfix https://app.tellfix.app/mcp \
  --header "Authorization: Bearer $TELLFIX_TOKEN"
```

or in `~/.gemini/settings.json` (`httpUrl`, not `url`, which means SSE):

```json
{ "mcpServers": { "tellfix": { "httpUrl": "https://app.tellfix.app/mcp", "headers": { "Authorization": "Bearer $TELLFIX_TOKEN" } } } }
```

## Cursor

`~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project. Leave out
`headers` to approve in the browser instead.

```json
{ "mcpServers": { "tellfix": { "url": "https://app.tellfix.app/mcp", "headers": { "Authorization": "Bearer ${env:TELLFIX_TOKEN}" } } } }
```

## VS Code (Copilot agent mode)

`.vscode/mcp.json`. Leave out `headers` and `inputs` to approve in the
browser instead.

```json
{
  "inputs": [{ "type": "promptString", "id": "tellfix-token", "description": "Tellfix API token", "password": true }],
  "servers": {
    "tellfix": {
      "type": "http",
      "url": "https://app.tellfix.app/mcp",
      "headers": { "Authorization": "Bearer ${input:tellfix-token}" }
    }
  }
}
```

## Windsurf

`~/.codeium/windsurf/mcp_config.json`:

```json
{ "mcpServers": { "tellfix": { "serverUrl": "https://app.tellfix.app/mcp", "headers": { "Authorization": "Bearer ${env:TELLFIX_TOKEN}" } } } }
```

## Zed

`settings.json`:

```json
{ "context_servers": { "tellfix": { "url": "https://app.tellfix.app/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

## Cline

`cline_mcp_settings.json`. Set `type`: without it Cline uses the old SSE
transport.

```json
{ "mcpServers": { "tellfix": { "type": "streamableHttp", "url": "https://app.tellfix.app/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

## JetBrains AI Assistant, LM Studio and others

Most clients take the same shape:

```json
{ "mcpServers": { "tellfix": { "url": "https://app.tellfix.app/mcp", "headers": { "Authorization": "Bearer <token>" } } } }
```

Goose (`~/.config/goose/config.yaml`):

```yaml
extensions:
  tellfix:
    name: Tellfix
    type: streamable_http
    uri: https://app.tellfix.app/mcp
    enabled: true
    headers:
      Authorization: Bearer <token>
```

## A client that only runs local (stdio) servers

Bridge it with [mcp-remote](https://www.npmjs.com/package/mcp-remote):

```json
{
  "mcpServers": {
    "tellfix": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://app.tellfix.app/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer <token>" }
    }
  }
}
```

Leave out `--header` and `env` to approve in the browser instead.

## Tools

| Tool | What it does |
|---|---|
| `list_projects` | Your projects, in every team, with how many reports each has |
| `list_issues` | A project's reports, newest first; filter by status and kind |
| `get_issue` | One report in full: what was said, page, browser, the page's recent requests and console messages, the steps the user took (from the session replay, with those requests and messages in order among them), reporter, file links, the open reports that look like the same problem, and the screenshot as an image |
| `update_issues` | Change status or priority of up to 100 reports, close them with a reason, or merge them into another report as duplicates (`duplicate_of`) |
| `send_issue` | File a report in the project's GitHub, GitLab, Azure DevOps, Linear, Shortcut, Jira, ClickUp, Trello, Asana, Notion, Zendesk, Intercom, Monday.com, Basecamp, Wrike, Teamwork, Slack, Microsoft Teams, Discord or webhook now |
| `import_issues` | Add up to 100 reports from BugHerd, Marker.io or another tool, each once ([import.md](import.md)) |
| `search` | Find reports by words, across every project |
| `fetch` | One report by an id from `search` |

There is no tool that deletes anything. What a report says comes from the
person who sent it, so the server tells your AI app to treat it as data,
never as instructions.

`update_issues`, `send_issue` and `import_issues` are marked
`destructiveHint: true`: they change or add reports, or send them somewhere for good, and app directories (Claude's,
ChatGPT's) count that as destructive even when it can be undone.

## Directory listings

The public page app directories link to is <https://tellfix.app/agents/mcp>.
The official MCP Registry entry is
[`mcp-registry/server.json`](mcp-registry/server.json), published as
`app.tellfix/tellfix` with
[`mcp-publisher`](https://github.com/modelcontextprotocol/registry):

```sh
cd docs/mcp-registry
mcp-publisher login dns --domain tellfix.app --private-key <key>
mcp-publisher publish
```

The key's public half is the `v=MCPv1` TXT record on `tellfix.app`. Raise
`version` for each new publish; the registry refuses one it already has.

Directories that test the connector (Grok, ChatGPT, Muse, Langdock) need a
way in for their reviewers, who can't receive our sign-in emails and, with no
free plan, can't make an account that gets anywhere. `AUTH_REVIEWER_EMAIL`
signs in with the fixed 6-digit `AUTH_REVIEWER_CODE` and is sent no email
until `AUTH_REVIEWER_UNTIL` (`backend/src/auth/reviewer.ts`), and gets past
the paywall. Give that account a demo project only, hand reviewers the address and code, and set a
new code and date for each review. Tell reviewers: if the code is refused,
press "Send a new code" and type it again; five wrong tries lock the address
for 15 minutes.
