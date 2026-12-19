#!/bin/sh
# Points this checkout's git hooks at .githooks/. The root "prepare" script
# runs it on every `pnpm install`, so it must never fail an install: it does
# nothing in CI, outside a git checkout (Docker builds, tarballs) or without
# git, and it leaves alone a core.hooksPath or .git/hooks hooks you already
# use, saying how to switch instead.
set -eu

case "${CI:-}" in "" | 0 | false | FALSE | False) ;; *) exit 0 ;; esac
[ -e .git ] || exit 0
command -v git >/dev/null 2>&1 || exit 0
git rev-parse --git-dir >/dev/null 2>&1 || exit 0

skip() {
  echo "prepare: $1, so .githooks/ is not active. To use it: git config core.hooksPath .githooks" >&2
  exit 0
}

current=$(git config --get core.hooksPath || true)
[ "$current" = .githooks ] && exit 0
[ -z "$current" ] || skip "core.hooksPath is already $current"
hooks=$(git rev-parse --git-path hooks)
for hook in "$hooks"/*; do
  case "$hook" in *.sample) continue ;; esac
  [ -f "$hook" ] && skip "$hook would stop running"
done
git config core.hooksPath .githooks || echo "prepare: could not set core.hooksPath" >&2
