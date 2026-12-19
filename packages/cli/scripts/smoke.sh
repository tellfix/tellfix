#!/bin/sh
# Installs tellfix the way a user does on macOS or Linux, from a site that
# serves install.sh and cli/ the way tellfix.app does, and checks that the
# installed binary works on this machine. .github/workflows/cli-install.yml
# runs it on every OS the CLI ships for (smoke.ps1 is Windows'):
#
#   sh scripts/smoke.sh https://tellfix.app
set -eu
site="${1:?usage: smoke.sh <site>}"
api="${TELLFIX_SMOKE_API:-https://app.tellfix.app}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

fail() {
  printf 'smoke: %s\n' "$*" >&2
  exit 1
}

get() {
  if command -v curl > /dev/null 2>&1; then curl -fsSL "$1"; else wget -qO- "$1"; fi
}

# What runs it: its exit code, and its stderr in $work/err.
code() {
  status=0
  "$@" > "$work/out" 2> "$work/err" || status=$?
  echo "$status"
}

expected_arch="${TELLFIX_SMOKE_ARCH:-}"
if [ -n "$expected_arch" ]; then
  raw_arch="$(uname -m)"
  case "$raw_arch" in
    x86_64 | amd64) actual_arch=x64 ;;
    arm64 | aarch64) actual_arch=arm64 ;;
    *) actual_arch="$raw_arch" ;;
  esac
  if [ "$(uname -s)" = Darwin ] && [ "$actual_arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
    actual_arch=arm64
  fi
  [ "$actual_arch" = "$expected_arch" ] || fail "expected arch $expected_arch, got $actual_arch (uname -m: $raw_arch)"
fi

version="$(get "$site/cli/latest" | tr -d ' \r\n')"
get "$site/install.sh" | TELLFIX_DOWNLOAD_URL="$site/cli" TELLFIX_INSTALL_DIR="$work/bin" sh
tellfix="$work/bin/tellfix"
export TELLFIX_CONFIG_DIR="$work/config"

[ "$("$tellfix" --version)" = "$version" ] || fail "--version is not $version"
"$tellfix" --help | grep -q "issue list" || fail "--help lists no commands"
"$tellfix" skill print | grep -q "tellfix issue list" || fail "the skill is not built in"
# A reader that stops reading (head, grep -q) is not an error; this one
# never starts
"$tellfix" --help 2> "$work/err" | true
[ ! -s "$work/err" ] || fail "a closed pipe says: $(cat "$work/err")"
[ "$(code "$tellfix" frobnicate)" = 2 ] || fail "a usage error does not exit 2"
[ "$(code "$tellfix" whoami --url "$api")" = 4 ] || fail "logged out does not exit 4"
# A real HTTPS request: the server refuses the token, so it exits 4.
export TELLFIX_TOKEN=tfx_smoke_not_a_token
[ "$(code "$tellfix" whoami --url "$api")" = 4 ] || fail "a refused token does not exit 4: $(cat "$work/err")"
grep -q "did not accept the token" "$work/err" || fail "a refused token says: $(cat "$work/err")"
unset TELLFIX_TOKEN

echo "tellfix $version works on $(uname -s) $(uname -m)"
