# AGENTS.md

Tellfix: an embeddable in-app feedback widget plus the SaaS around it, as a
pnpm monorepo (one package per surface).

`pnpm verify` (lint, repo rules, typecheck, test, build) must pass before a
change is done; while iterating, `pnpm -F <package> test`. Backend tests need
Postgres (`backend/.env.test.example`). A change in behaviour comes with its
test.

`pnpm install` activates `.githooks/` locally via `prepare` (skipped when `CI`
is set or `.git` is absent): `.githooks/pre-commit` runs `pnpm lint` and
`pnpm test:repo`, and `.githooks/pre-push` runs `pnpm typecheck`. Run those
commands directly to check before committing or pushing.

CI checks only what a pull request touched. A test that reads another
package's files without depending on it needs those paths in the `scope`
job's filters in `.github/workflows/ci.yml`, or a change to them won't run it.
