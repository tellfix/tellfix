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
| [`mobile/flutter`](mobile/flutter/README.md) | Flutter plugin and go_router example for Android and iOS | MIT |
| [`mobile/react-native`](mobile/react-native/README.md) | React Native SDK, Expo plugin and development build example | MIT |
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

Docker Compose builds and runs Postgres, the API and the dashboard behind
Caddy. Pick a version from
[Releases](https://github.com/tellfix/tellfix/releases) and follow
[Docker with Postgres](docs/self-hosting.md#docker-with-postgres).
[docs/self-hosting.md](docs/self-hosting.md) also has the settings, the other
databases and file stores, and the Azure and Cloudflare hosts.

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

You can embed the [MIT-licensed web SDK](packages/web/LICENSE) in a
closed-source product and [self-host the app](docs/self-hosting.md) under
[AGPL-3.0-only](LICENSE). A folder's own `LICENSE` takes precedence.

See the [licensing guide](LICENSING.md) for commercial use, npm versions,
source obligations and the full list of exceptions. The
[trademark policy](TRADEMARKS.md) covers the Tellfix name and logo.

Security reports: see [SECURITY.md](SECURITY.md).
