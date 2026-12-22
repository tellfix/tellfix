# Contributing

Thanks for wanting to help. Bug reports, fixes and small improvements are
welcome. For anything larger, open an issue first so we can agree on the
shape before you spend time on it.

## Setting up

The README's "Work on it" section gets you a running API and dashboard. Then:

- `pnpm install` automatically configures Git to use `.githooks/` (via
  `scripts/install-githooks.sh`; skipped in CI or if you already have a
  `core.hooksPath` or `.git/hooks` hooks). `pre-commit` runs `pnpm format:check`,
  `pnpm lint`, and `pnpm test:repo`; `pre-push` runs `pnpm typecheck`. You can
  run `.githooks/pre-commit` manually at any time.
- `pnpm verify` must pass before a change is done (and before opening a PR). It
  runs format check (`pnpm format:check`, fix with `pnpm format`), lint, the
  repository's rules (`scripts/`), typecheck, every test and the build.
- While iterating, `pnpm -F <package> test` runs one package's tests.
- Backend tests need Postgres. The defaults are in
  `backend/.env.test.example`.

## What a change needs

- A change in behaviour comes with its test.
- CI runs on a pull request only once it has the `ci` label, which a maintainer
  adds when it is about to merge, so run `pnpm verify` yourself. It checks only
  what the pull request touched. A test that reads another
  package's files without depending on that package needs those paths in the
  `scope` job's filters in `.github/workflows/ci.yml`, or a change to them
  won't run it.
- Lint rules are switched off one line at a time, with a reason, and never
  for a whole file.
- Keep a pull request to one change, and say in its description what was
  wrong and how you know it is fixed.

## Licence of contributions

By contributing you agree to license your work under the [licence of the
folder you change](LICENSING.md). You keep your copyright. Please check that
you have permission to contribute the work, including from your employer
where relevant. Identify any third-party code and include its notices.

We don't require a separate contributor licence agreement. A contribution
to the backend or dashboard under AGPL-3.0-only doesn't give Tellfix
permission to offer that work under proprietary terms. Before offering a
commercial exception, maintainers should check the rights to the affected
code and obtain any additional permission needed from its copyright holders.

## Security

Please do not open a public issue for a vulnerability. See
[SECURITY.md](SECURITY.md).
