# AGENTS.md

Tellfix: an embeddable in-app feedback widget plus the SaaS around it, as a
pnpm monorepo (one package per surface).

`pnpm verify` (format, lint, repo rules, typecheck, test, build) must pass
before a change is done; run `pnpm format` to auto-format and
`pnpm format:check` to check formatting. While iterating, `pnpm -F <package> test`.
Backend tests need Postgres (`backend/.env.test.example`). A change in
behaviour comes with its test.

For standalone CLI changes (`packages/cli/install/`, `packages/cli/scripts/`),
run `pnpm -F @tellfix/cli test` for installer signature/attestation and build
unit tests, `pnpm -F @tellfix/cli build:binaries --host` to compile this
machine's standalone binary into `packages/cli/dist-bin/` (omit `--host` for
all 7 targets), and `sh packages/cli/scripts/smoke.sh <site>` (or
`pwsh -File packages/cli/scripts/smoke.ps1 <site>` on Windows) to smoke-test
the installer end to end.

`pnpm install` points git at `.githooks/` (`scripts/install-githooks.sh`;
not in CI, and not over a `core.hooksPath` or `.git/hooks` you already use):
pre-commit runs `pnpm format:check`, `pnpm lint` and `pnpm test:repo` on the
working tree, and pre-push runs `pnpm typecheck`. Run `.githooks/pre-commit`
manually at any time; `pnpm verify` remains the full pre-PR check.

A change to the self-hosted images (`Dockerfile`, `compose*.yaml`,
`deploy/Caddyfile`) must pass `docker compose build migrate api web`; CI's
`docker` job (scoped by the `docker` filter in `.github/workflows/ci.yml`)
builds and smoke-tests them.

For WordPress plugin changes (`integrations/wordpress/**`), install PHP `>=7.4`
and Composer v2, then run `composer install --no-interaction --no-progress`,
`composer lint`, and `composer test` inside `integrations/wordpress` (CI runs
the suite on PHP `7.4` and `8.4`).

Playwright suites in `@tellfix/e2e` are excluded from `pnpm verify` because
they need Postgres (`backend/.env.test.example`) and Chromium
(`pnpm -F @tellfix/e2e exec playwright install chromium`). Build workspace
dependencies first with
`pnpm -F "@tellfix/backend^..." -F "@tellfix/dashboard^..." build`, then run
`pnpm -F @tellfix/e2e e2e` (covers `backend/**`, `dashboard/**`, `widget/**`,
`extension/**`, `packages/**`, and `e2e/**`) or
`pnpm -F @tellfix/e2e e2e:frameworks` (covers `widget/**`, web SDK packages,
and `e2e/**`).

CI runs on a pull request only once it has the `ci` label, which a maintainer
adds when it is about to merge, so run `pnpm verify` yourself. It checks only
what the pull request touched. A test that reads another
package's files without depending on it needs those paths in the `scope`
job's filters in `.github/workflows/ci.yml`, or a change to them won't run it.
`pnpm test:repo` catches the paths a TypeScript test (or a file it imports)
names outright, not ones it builds at run time.
