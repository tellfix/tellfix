# Tellfix

Tellfix turns what users say about your site into reports a coding agent can
fix. A user marks the problem on the page, types or says what is wrong, and
sends it. The report arrives with a screenshot, the page and browser, the
recent console messages and requests, and a replay of what they did. Your
agent reads it from the CLI or over MCP, makes the fix, and you review it.

Hosted at [tellfix.app](https://tellfix.app). This repository is everything
that runs it, and you can run it yourself.

## What is here

| Folder | What it is | Licence |
|---|---|---|
| `backend/` | The API: Hono on Node, Azure Functions or Cloudflare Workers, over Postgres or Convex | AGPL-3.0 |
| `dashboard/` | The web app where a team reads, triages and sends reports on | AGPL-3.0 |
| [`mobile/ios`](mobile/ios/README.md) | Swift package and sample apps for SwiftUI and UIKit | MIT |
| [`mobile/android`](mobile/android/README.md) | Kotlin libraries and sample apps for Views and Jetpack Compose | MIT |
| `widget/` | The capture UI users see: the button, markup, recorder and composer | MIT |
| `packages/web` | `@tellfix/web`, the SDK on npm: `init()`, a React component and the capture engine | MIT |
| `packages/cli` | `@tellfix/cli`, the `tellfix` command, for people, scripts and coding agents | MIT |
| `packages/*` | The libraries those are built from: capture, replay, the ingest server, the trackers | MIT |
| `extension/` | The browser extension | MIT |
| `integrations/` | [JetBrains](integrations/jetbrains), WordPress, Shopify, Google Tag Manager and Segment | see each folder |
| `e2e/` | Browser tests of the whole thing, and of the SDK in eleven frameworks | AGPL-3.0 |
| `docs/` | Specs and guides, starting with [self-hosting](docs/self-hosting.md) | |

## Use it

On the hosted service, sign up at [app.tellfix.app](https://app.tellfix.app)
and follow an [install guide](https://tellfix.app/install). From npm:

```sh
npm install @tellfix/web
```

For your agent, install the CLI and teach the agent to use it:

```sh
curl -fsSL https://tellfix.app/install.sh | sh
tellfix login
tellfix skill install
```

The MCP server is described in [docs/mcp.md](docs/mcp.md).

## Run it yourself

`docker compose up -d --build` from this folder starts Postgres, the API and
the dashboard behind Caddy. [docs/self-hosting.md](docs/self-hosting.md) has
the settings, the other databases and file stores, and the Azure and
Cloudflare hosts.

## Work on it

You need Node 24, pnpm 10 and Postgres (the one in
`backend/docker-compose.yml` will do).

```sh
pnpm install
docker compose -f backend/docker-compose.yml up -d
cp backend/.env.example backend/.env    # then set AUTH_SECRET
pnpm -F @tellfix/backend db:migrate
pnpm -F @tellfix/backend dev            # the API, on :8787
pnpm -F @tellfix/dashboard dev          # the dashboard, on :5173
```

`pnpm verify` runs lint, the repository's own rules, typecheck, every test
and the build. It must pass before a change is done.
[CONTRIBUTING.md](CONTRIBUTING.md) has the rest.

## Licence

The app (`backend/`, `dashboard/`, and everything not listed below) is under
the [GNU Affero General Public License v3.0](LICENSE). What goes into other
people's sites and tools (`widget/`, `packages/`, `extension/`,
`integrations/segment`, `integrations/shopify`, `docs/examples`) is MIT. The
WordPress plugin is GPL-2.0-or-later and the Tag Manager template is
Apache-2.0, as their platforms expect. A folder's own `LICENSE` file is the
one that applies to it.

Security reports: see [SECURITY.md](SECURITY.md).
