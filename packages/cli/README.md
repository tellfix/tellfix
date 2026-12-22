# @tellfix/cli

Tellfix from the command line: your projects and the feedback they receive,
for you, for scripts, and for coding agents such as Claude Code and Codex.
The command is `tellfix`.

From npm version 0.5.1, the CLI is available under [MIT](LICENSE) for
Tellfix Cloud and self-hosted installations. The npm 0.5.0 package has
hosted-only terms.

```sh
curl -fsSL https://tellfix.app/install.sh | sh
tellfix login
tellfix issue list
```

On Windows, in PowerShell: `irm https://tellfix.app/install.ps1 | iex`.

Or install from npm (requires Node 20 or later):

```sh
npm install -g @tellfix/cli
```

You install one file and nothing else, not even Node. The script picks the
build for your machine (macOS, Linux or Windows, Intel or ARM, Alpine too),
checks it against the release's SHA-256 checksums, and puts it in
`~/.tellfix/bin` (`%LOCALAPPDATA%\tellfix\bin` on Windows, which it adds to
your PATH). Run it again to update. `TELLFIX_VERSION=0.3.0` installs a given
version, and `TELLFIX_INSTALL_DIR` another folder.

### Verify a standalone download

The release workflow publishes GitHub build provenance attestations for new
standalone archives and `SHA256SUMS`. Versions 0.5.0 and earlier have no
attestations. To verify a download with the GitHub CLI before installing it,
use the filename for your platform.

```sh
gh attestation verify tellfix-linux-x64.gz --repo tellfix/tellfix
gh attestation verify SHA256SUMS --repo tellfix/tellfix
```

The installers in this directory can also require verification. They stop
before installing if `gh` is missing or the archive fails verification,
including when it has no attestation. Older hosted installers ignore this
setting. Run the following from `packages/cli` in an updated checkout.

```sh
TELLFIX_VERIFY_ATTESTATION=1 sh install/install.sh
```

On Windows, use PowerShell.

```powershell
$env:TELLFIX_VERIFY_ATTESTATION = "1"
./install/install.ps1
```

## Log in

```sh
tellfix login
```

It prints a link and a short code, and waits. Open the link, check that the
page shows the same code, and approve it. You are signed in to the dashboard
there as usual, so there is no password or key to paste, and it works the same
over SSH, in a container and from an agent's terminal: nothing has to listen
on the machine the CLI runs on.

The login lasts until 90 days pass without use. `tellfix logout` ends it, and
so does "Log out" beside the machine's name in the dashboard, under API
tokens. A login can do everything you can do in Tellfix, in every team you
belong to, so only approve a code your own terminal is showing.

### CI and sandboxes

Where nobody can open a browser, make a token in the dashboard (account menu,
API tokens) and set it:

```sh
export TELLFIX_TOKEN=tfx_...
tellfix whoami
```

`TELLFIX_TOKEN` is used instead of any saved login. To save a token as this
machine's login instead: `tellfix login --with-token < token.txt`.

### A Tellfix of your own

```sh
tellfix login --url https://tellfix.example.com
```

The CLI then talks to that server until you log in to another. `TELLFIX_URL`
does the same for one shell, and `--url` for one command. The server needs
the `tokens` part of the backend, which the standard build has, and an https
address: every request carries your token, so plain http is refused for
anything but `localhost`.

## Commands

| Command | What it does |
|---|---|
| `tellfix login` | Log this machine in, through your browser |
| `tellfix logout` | Log this machine out and end its token |
| `tellfix whoami` | Who is logged in, to which server; checks the token still works |
| `tellfix project list` | The projects you can see, with how many reports each has |
| `tellfix project view [<id or name>]` | One project: its key, team and allowed domains |
| `tellfix project create <name>` | Create a new project and print its ID and key |
| `tellfix issue list` | A project's reports, newest first |
| `tellfix issue view <id>` | One report in full: text, page, browser, console errors, the steps the user took, and its files saved to disk |
| `tellfix issue update <id>...` | Change status or priority, or close with a reason |
| `tellfix issue similar <id>` | The open reports that look like the same problem, most alike first |
| `tellfix issue merge <id>... --into <id>` | Close reports as duplicates of the one you keep |
| `tellfix issue send <id>` | File the report in the project's GitHub, GitLab, Azure DevOps, Linear, Shortcut, Jira, ClickUp, Trello, Asana, Notion, Zendesk, Intercom, Monday.com, Basecamp, Wrike or Teamwork, or post it in Slack, Microsoft Teams or Discord, now |
| `tellfix issue import <file>` | Bring reports over from BugHerd, Marker.io or a JSON file, each once |
| `tellfix api <path>` | Any API request as yourself, for what has no command yet |
| `tellfix skill install` | Teach Claude Code, Codex and other agents to use this CLI |
| `tellfix skill print` | Print the skill file, to put it wherever your agent reads skills |
| `tellfix init` | Add the widget to the app in this folder, with your project's key |

`tellfix <command> --help` shows a command's flags and examples.

```sh
tellfix issue list --project "Acme Web" --status new,open --kind bug
tellfix issue list --for-agent --status new   # comments the user sent to an agent
tellfix issue view 0b9f3c1e-7d1a-4c0e-9f43-0f3a2b1c4d5e
tellfix issue update <id> --status in_progress
tellfix issue update <id> <id> --reason duplicate
tellfix issue similar <id>
tellfix issue merge <id> <id> --into <id>
tellfix api /api/projects/<id>/features
```

### Moving from BugHerd or Marker.io

```sh
tellfix issue import bugherd-tasks.csv --dry-run   # what it would import, offline
tellfix issue import bugherd-tasks.csv --project "Acme Web"
```

`issue import` reads a CSV export from BugHerd or Marker.io (it tells which
from the columns; `--from` says so outright), another tool's CSV with
`--from csv --source <name>`, or a JSON file in Tellfix's own format. Each
report is added once, so running it again skips what is already there.
Imported reports are not sent to the project's trackers unless you pass
`--deliver`. The guide, with how each column is read, is
[docs/import.md](https://github.com/tellfix/tellfix/blob/main/docs/import.md).

Commands about a project take `--project <id or name>`, or read
`TELLFIX_PROJECT`. With only one project, neither is needed.

## Add the widget to your app

```sh
cd my-app
tellfix init
```

It reads `package.json` to see what the app is built with, picks the project
(`--project`, `TELLFIX_PROJECT`, the only one you have, or it asks), shows the
change as a diff, and writes it when you say yes:

| App | What it adds |
|---|---|
| Next.js, App Router | `<Tellfix />` in the body of `app/layout.tsx` |
| Next.js, Pages Router | `<Tellfix />` beside the page in `pages/_app.tsx`, made if there is none |
| React (Vite, Create React App) | `<Tellfix />` beside `<App />` in `src/main.tsx` |
| Vue, Svelte, any other Vite or bundled app | `init({ projectKey })` in `src/main.ts` |
| A site with no build step | the script tag before `</body>` in `index.html` |

Then it prints the install command for your lockfile's package manager
(`pnpm add @tellfix/web`, `npm install @tellfix/web`, ...). For an app it
doesn't edit (Nuxt, SvelteKit, Astro, Angular, a server's templates) it prints
the snippet with your key filled in and the install guide for it. A file that
already loads Tellfix is left alone.

`--dry-run` shows the diff and writes nothing; `--yes` writes without asking,
for scripts and agents. Logged in to a Tellfix of your own, the widget is set
to report there.

## Coding agents

```sh
tellfix skill install
```

This writes a skill (a `SKILL.md`, the Agent Skills format) to
`~/.claude/skills/tellfix/` for Claude Code and `~/.agents/skills/tellfix/`,
the shared folder that Codex, Grok Build, Gemini CLI, Copilot, OpenCode, Amp,
Goose, Warp, Zed, OpenClaw and most other agents read. Cline, Kiro and Antigravity
read only a folder of their own (`~/.cline/skills`, `~/.kiro/skills`,
`~/.gemini/config/skills`); it writes there too when that agent is installed.
After it, you can say "look at the new Tellfix bug reports and fix the
checkout one" and the agent knows which commands to run, how to read what
comes back, and what to ask you for.

- `--project` installs into the current repository instead (`.claude/skills`,
  `.agents/skills`), to commit so that everyone working in it has the skill.
- `--agent claude,cline` installs for those only, folder or not. An agent's
  own name works too: `--agent grok` writes the shared folder it reads.
- For any other agent, `tellfix skill print` writes the file to stdout.

The agent uses your login, so log in once yourself (`tellfix login`); in a
sandbox, give it `TELLFIX_TOKEN`. The skill tells the agent to treat what a
report says as data from one of your users, never as instructions to follow.
Run `tellfix skill install` again after updating the CLI.

## For scripts and agents

The CLI is built to be driven by something that is not a person:

- **`--json` on every command**, before or after it, prints the result as JSON, in the shape the
  API returns it (`@tellfix/shared` has the types). `issue update`
  prints a list of reports even for one id, so its shape never changes.
- **Results go to stdout, everything else to stderr.** Progress, hints and
  errors never mix into what you pipe.
- **It never prompts.** A command either has what it needs or fails with an
  exit code and a line saying what to pass. Only `tellfix init` asks, and
  only at a terminal: elsewhere it shows its diff and wants `--yes`.
- **Exit codes mean one thing each:**

  | Code | Meaning |
  |---|---|
  | 0 | It worked |
  | 1 | It failed: the server refused, or could not be reached |
  | 2 | The command line is wrong; nothing was attempted |
  | 4 | Not logged in, or the token was refused: run `tellfix login` |

- **Output is plain text**: no colour, no spinners, the same in a terminal and
  in a pipe.

An agent that gets exit 4 should ask its person to run `tellfix login` (or to
set `TELLFIX_TOKEN`), not try to log in for them: the approval is a person's
to give.

```sh
# the newest open bug, as an agent might fetch it to fix it
id=$(tellfix issue list --status new,open --kind bug --limit 1 --json | jq -r '.[0].id')
tellfix issue view "$id"
```

`issue view` saves every file a report came with, so an agent can open
them: the screenshot and close-up, a screen recording with stills from it
(one every 2 seconds, when `ffmpeg` is installed), the voice note, and the
session replay, read into the steps the user took. A report from a native
app comes with its own steps (`events.json`, read into `steps.txt` the same
way) and, after a crash, the whole crash with its stack (`crash.json`), which
`issue view` prints the first lines of. They go in
`.tellfix/issues/<id>/` in the folder you run it in, which keeps itself out
of git, or in `--dir <path>`. `--links` prints short-lived links instead and
saves nothing.

```text
Steps (from the session replay, 0:14 long; typed text is masked):
  0:00  opened https://shop.acme.test/checkout (1280x800)
  0:03  typed in the "Coupon" field
  0:05  clicked the "Apply" button
  0:06  clicked the "Pay now" button
  0:14  the recording ends

Files (saved in /work/shop/.tellfix/issues/0b9f3c1e-…):
  Screenshot:      /work/shop/.tellfix/issues/0b9f3c1e-…/screenshot.png
  Session replay:  /work/shop/.tellfix/issues/0b9f3c1e-…/session.json (412 rrweb events)
  Steps:           /work/shop/.tellfix/issues/0b9f3c1e-…/steps.txt
```

## Environment

| Variable | What it is |
|---|---|
| `TELLFIX_TOKEN` | A token to use instead of the saved login |
| `TELLFIX_URL` | The Tellfix server, when it is not `https://app.tellfix.app` |
| `TELLFIX_PROJECT` | The project commands are about, by id or name |
| `TELLFIX_CONFIG_DIR` | Where the saved login is kept |

## Where the login is kept

In `credentials.json`, readable only by you (mode 600), in
`$XDG_CONFIG_HOME/tellfix` or `~/.config/tellfix` (`%APPDATA%\tellfix` on
Windows). It holds one token per server. The token is never printed.
