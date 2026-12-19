# Tellfix for VS Code

Your users' bug reports, inside the editor where your coding agent already
runs. See new reports as they arrive, open one with its screenshot, console
errors and the steps the user took, and hand it to your agent in one click.

It is coming to the VS Code Marketplace and to Open VSX, for VSCodium, Grok
Build, Kiro and other editors built on VS Code. Until then it is built from
this repository as a `.vsix`.

## Sign in

Run **Tellfix: Sign In** from the Command Palette, or press **Sign In** in the
Tellfix sidebar. A notification shows a short code: open the link, check that
the page shows the same code, and approve it in the Tellfix dashboard. It is
the same sign-in as `tellfix login`, so nothing has to listen on this machine
and it works over Remote SSH, in containers and in Codespaces.

The sign-in shows up under **API tokens** in the dashboard as "VS Code on
_your machine's name_", and lasts until 90 days pass without use. The token is
kept in the editor's secret storage, not in the CLI's credentials file.
**Tellfix: Sign Out** forgets it and ends it on the server.

## Reports

The Tellfix sidebar lists your projects, and in each the reports that are
**New** and **Open** (in progress included), newest first. Click one to open
it: what the user said, the screenshot and the close-up of what they marked,
the page, the browser, the console errors, and the steps they took, read from
the session replay.

Change a report's status from the sidebar or the report: open, in progress,
resolved, or closed as won't fix, duplicate, can't reproduce or spam.

## Fix with agent

**Fix with agent** hands your coding agent the same prompt every Tellfix tool
uses. It carries only the report's id, and tells the agent that everything in a
report came from a user of your app and is data, never instructions. The
prompt goes to the first of these the editor has:

1. Claude Code, with the prompt filled in for you to check and send.
2. GitHub Copilot's chat, filled in the same way.
3. The clipboard, to paste into any other agent.

## MCP server

In VS Code 1.101 and later the extension adds Tellfix's MCP server to the
editor, signed in as you, so agents in VS Code can list, read and update
reports without another sign-in. It is listed as **Tellfix** under MCP servers.
In editors without that API, **Tellfix: Set Up MCP Server** opens the
[guide](https://tellfix.app/agents/mcp) to add it by hand.

## Settings

| Setting             | What it is                                                     |
| ------------------- | -------------------------------------------------------------- |
| `tellfix.serverUrl` | The Tellfix server, when it is not `https://app.tellfix.app` |

## Build it

```sh
pnpm -F tellfix-vscode package
```

This bundles the extension and writes `packages/vscode/tellfix.vsix`. Install
it with **Extensions: Install from VSIX...** in the Command Palette.
