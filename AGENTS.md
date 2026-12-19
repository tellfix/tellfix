# AGENTS.md

Tellfix: an embeddable in-app feedback widget plus the SaaS around it, as a
pnpm monorepo (one package per surface).

`pnpm verify` (lint, repo rules, typecheck, test, build) must pass before a
change is done; while iterating, `pnpm -F <package> test`. Backend tests need
Postgres (`backend/.env.test.example`). A change in behaviour comes with its
test.

CI checks only what a pull request touched. A test that reads another
package's files without depending on it needs those paths in the `scope`
job's filters in `.github/workflows/ci.yml`, or a change to them won't run it.
`pnpm test:repo` enforces parity between cross-package test reads and those
`scope` filters locally and in CI.
