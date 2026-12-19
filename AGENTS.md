# AGENTS.md

Tellfix: an embeddable in-app feedback widget plus the SaaS around it, as a
pnpm monorepo (one package per surface).

`pnpm verify` (lint, repo rules, typecheck, test, build) must pass before a
change is done; while iterating, `pnpm -F <package> test`. Backend tests need
Postgres (`backend/.env.test.example`). A change in behaviour comes with its
test.

`pnpm install` points git at `.githooks/` (`scripts/install-githooks.sh`;
not in CI, and not over a `core.hooksPath` or `.git/hooks` you already use):
pre-commit runs `pnpm lint` and `pnpm test:repo` on the working tree, and
pre-push runs `pnpm typecheck`.

A change to the self-hosted images (`Dockerfile`, `compose*.yaml`,
`deploy/Caddyfile`) must pass `docker compose build migrate api web`; CI's
`docker` job builds and smoke-tests them.

CI checks only what a pull request touched. A test that reads another
package's files without depending on it needs those paths in the `scope`
job's filters in `.github/workflows/ci.yml`, or a change to them won't run it.

The WordPress plugin (`integrations/wordpress`) is PHP and outside pnpm. Run its
syntax lint and unit tests locally from `integrations/wordpress`:

```sh
composer install --no-interaction --no-progress
find . -path ./vendor -prune -o -name '*.php' -print0 | xargs -0 -n1 php -l
vendor/bin/phpunit
```
