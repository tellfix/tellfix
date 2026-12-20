# AGENTS.md

Tellfix: an embeddable in-app feedback widget plus the SaaS around it, as a
pnpm monorepo (one package per surface).

`pnpm verify` (lint, repo rules, typecheck, test, build) must pass before a
change is done; while iterating, `pnpm -F <package> test`. Backend tests need
Postgres (`backend/.env.test.example`). A change in behaviour comes with its
test.

`pnpm install` points git at `.githooks/` (`scripts/install-githooks.sh`;
not in CI, and not over a `core.hooksPath` or `.git/hooks` you already use):
pre-commit runs `pnpm format:check`, `pnpm lint` and `pnpm test:repo` on the
working tree, and pre-push runs `pnpm typecheck`. Run `.githooks/pre-commit`
manually at any time; `pnpm verify` remains the full pre-PR check.

A change to the self-hosted images (`Dockerfile`, `compose*.yaml`,
`deploy/Caddyfile`) must pass `docker compose build migrate api web`; CI's
`docker` job builds and smoke-tests them.

CI checks only what a pull request touched. A test that reads another
package's files without depending on it needs those paths in the `scope`
job's filters in `.github/workflows/ci.yml`, or a change to them won't run it.
`pnpm test:repo` catches the paths a TypeScript test (or a file it imports)
names outright, not ones it builds at run time.
