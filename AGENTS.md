# AGENTS.md

Tellfix: an embeddable in-app feedback widget plus the SaaS around it, as a
pnpm monorepo (one package per surface).

`pnpm verify` (lint, repo rules, typecheck, test, build) must pass before a
change is done; while iterating, `pnpm -F <package> test`. Backend tests need
Postgres (`backend/.env.test.example`). A change in behaviour comes with its
test.

For container or packaging changes, validate Compose and build all three targets
locally (copy `backend/.env.example` to `backend/.env` first if absent):
`docker compose config --quiet`,
`EDGE_NETWORK=edge docker compose -f compose.yaml -f compose.behind-proxy.yaml config --quiet`,
and `docker compose build migrate api web`.

CI checks only what a pull request touched. A test that reads another
package's files without depending on it needs those paths in the `scope`
job's filters in `.github/workflows/ci.yml`, or a change to them won't run it.
The `docker` filter in `scope` triggers the `docker` CI job on pull requests
touching container files (`Dockerfile`, `.dockerignore`, `compose.yaml`,
`compose.behind-proxy.yaml`, `deploy/Caddyfile`), root manifests, or packaged
surfaces (`backend/**`, `dashboard/**`, `widget/**`, `marketing/**`,
`packages/**`), and always runs on `main` pushes and manual runs.
