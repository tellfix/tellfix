#!/bin/sh
# Installs the Tellfix CLI, `tellfix`, on macOS or Linux:
#
#   curl -fsSL https://tellfix.app/install.sh | sh
#
# It downloads the build for this machine from tellfix.app, checks it against
# the release's SHA-256 checksums, checks that it runs, and only then puts it
# in ~/.tellfix/bin. It needs no Node and no root. Run it again to update.
#
#   TELLFIX_VERSION=0.3.0         install that version instead of the newest
#   TELLFIX_INSTALL_DIR=<dir>     install there instead of ~/.tellfix/bin
#   TELLFIX_REQUIRE_SIGNATURE=1   install only after cosign checks the signature
#   TELLFIX_VERIFY_ATTESTATION=1  verify GitHub build provenance with gh
#
# On Windows, in PowerShell: irm https://tellfix.app/install.ps1 | iex

# All in one function, called on the last line: a download cut short runs
# nothing.
main() {
  set -eu
  base="${TELLFIX_DOWNLOAD_URL:-https://tellfix.app/cli}"
  dir="${TELLFIX_INSTALL_DIR:-$HOME/.tellfix/bin}"

  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) fail "there is no tellfix for $(uname -s). On Windows, run in PowerShell: irm https://tellfix.app/install.ps1 | iex" ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    arm64 | aarch64) arch=arm64 ;;
    *) fail "there is no tellfix for $(uname -m) processors" ;;
  esac
  # A shell running under Rosetta on an Apple silicon Mac: the native build.
  if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || true)" = 1 ]; then
    arch=arm64
  fi
  libc=""
  # musl (Alpine and the like), asked of the C library itself: a glibc system
  # can have musl's loader installed beside its own.
  if [ "$os" = linux ] && { [ -f /etc/alpine-release ] || ldd --version 2>&1 | grep -qi musl; }; then
    libc=-musl
  fi
  file="tellfix-$os-$arch$libc.gz"

  tmp="$(mktemp -d)"
  trap 'rm -rf "$tmp"' EXIT

  version="${TELLFIX_VERSION:-}"
  if [ -z "$version" ]; then
    download "$base/latest" "$tmp/latest"
    version="$(tr -d ' \r\n' < "$tmp/latest")"
  fi
  version="${version#v}"
  case "$version" in
    "" | *[!0-9A-Za-z.-]*) fail "\"$version\" is not a tellfix version" ;;
  esac

  say "Downloading tellfix $version for $os-$arch$libc..."
  download "$base/v$version/$file" "$tmp/$file"
  download "$base/v$version/SHA256SUMS" "$tmp/SHA256SUMS"

  # SHA256SUMS is signed in CI with keyless Sigstore Cosign. With cosign on
  # this machine, the signature is checked against the release workflow's
  # identity before SHA256SUMS is trusted. Versions released before signing
  # (0.5.0 and older) have no signature, and get the checksum check alone.
  require_sig="${TELLFIX_REQUIRE_SIGNATURE:-0}"
  if [ "$require_sig" != 1 ] && [ "${TELLFIX_SKIP_SIGNATURE:-0}" = 1 ]; then
    say "Note: not checking the signature (TELLFIX_SKIP_SIGNATURE=1)."
  elif command -v cosign > /dev/null 2>&1; then
    if fetch "$base/v$version/SHA256SUMS.sigstore.json" "$tmp/SHA256SUMS.sigstore.json"; then
      if ! cosign verify-blob \
        --bundle "$tmp/SHA256SUMS.sigstore.json" \
        --certificate-oidc-issuer https://token.actions.githubusercontent.com \
        --certificate-identity https://github.com/tellfix/tellfix/.github/workflows/ci.yml@refs/heads/main \
        "$tmp/SHA256SUMS" > /dev/null 2> "$tmp/cosign.err"; then
        cat "$tmp/cosign.err" >&2
        fail "cosign could not verify the signature of tellfix $version (above), so it was not installed. If it keeps happening, email hello@tellfix.app"
      fi
      say "Verified the signature of tellfix $version with cosign."
    elif [ "$require_sig" = 1 ]; then
      fail "tellfix $version has no signature to check (TELLFIX_REQUIRE_SIGNATURE=1), so it was not installed"
    else
      say "Note: tellfix $version has no signature, so only its checksum is checked."
    fi
  elif [ "$require_sig" = 1 ]; then
    fail "checking the signature (TELLFIX_REQUIRE_SIGNATURE=1) needs cosign, and this machine does not have it: https://docs.sigstore.dev/cosign/system_config/installation/"
  else
    say "Note: install cosign to have the signature checked as well as the checksum."
  fi

  expected="$(awk -v name="$file" '$2 == name { print $1 }' "$tmp/SHA256SUMS")"
  [ -n "$expected" ] || fail "tellfix $version has no checksum for $file"
  if command -v sha256sum > /dev/null 2>&1; then
    actual="$(sha256sum "$tmp/$file" | cut -d ' ' -f 1)"
  elif command -v shasum > /dev/null 2>&1; then
    actual="$(shasum -a 256 "$tmp/$file" | cut -d ' ' -f 1)"
  else
    fail "checking the download needs sha256sum or shasum, and this machine has neither"
  fi
  [ "$actual" = "$expected" ] || fail "the download does not match its checksum, so it was not installed. Try again; if it keeps happening, email hello@tellfix.app"

  if [ "${TELLFIX_VERIFY_ATTESTATION:-0}" = 1 ]; then
    if ! command -v gh > /dev/null 2>&1; then
      fail "verifying GitHub build provenance (TELLFIX_VERIFY_ATTESTATION=1) needs the GitHub CLI (gh), and this machine does not have it: https://cli.github.com/"
    fi
    if ! gh attestation verify "$tmp/$file" --repo tellfix/tellfix > "$tmp/gh.out" 2>&1; then
      cat "$tmp/gh.out" >&2
      fail "gh could not verify the build provenance attestation of tellfix $version (above), so it was not installed. If it keeps happening, email hello@tellfix.app"
    fi
    say "Verified the build provenance attestation of tellfix $version with gh."
  fi

  gzip -dc "$tmp/$file" > "$tmp/tellfix"
  chmod 755 "$tmp/tellfix"
  if ! "$tmp/tellfix" --version > /dev/null 2>&1; then
    if [ -n "$libc" ]; then
      fail "tellfix needs the C++ runtime on Alpine and other musl systems: install it (apk add libstdc++) and run this again"
    fi
    fail "the downloaded tellfix does not run on this machine"
  fi

  mkdir -p "$dir"
  mv -f "$tmp/tellfix" "$dir/tellfix"
  say "Installed tellfix $version to $dir/tellfix"

  case ":${PATH:-}:" in
    *":$dir:"*)
      say ""
      say "Next: tellfix login"
      ;;
    *)
      say ""
      say "Add it to your PATH, then open a new terminal:"
      say ""
      case "${SHELL:-}" in
        */fish) say "  fish_add_path $dir" ;;
        */zsh) say "  echo 'export PATH=\"$dir:\$PATH\"' >> ~/.zshrc" ;;
        */bash)
          # Terminal on a Mac opens login shells, which read ~/.bash_profile.
          # The ~ is for the person to type, so it stays unexpanded.
          rc=.bashrc
          if [ "$os" = darwin ]; then rc=.bash_profile; fi
          say "  echo 'export PATH=\"$dir:\$PATH\"' >> ~/$rc"
          ;;
        *) say "  export PATH=\"$dir:\$PATH\"   (in your shell's startup file)" ;;
      esac
      say ""
      say "Or run it now as $dir/tellfix login"
      ;;
  esac
}

say() {
  printf '%s\n' "$*"
}

fail() {
  printf 'tellfix install: %s\n' "$*" >&2
  exit 1
}

# To a file, with curl or else wget. Any HTTP error fails.
download() {
  if command -v curl > /dev/null 2>&1; then
    curl --fail --silent --show-error --location --output "$2" "$1" || fail "could not download $1"
  elif command -v wget > /dev/null 2>&1; then
    wget --quiet --output-document="$2" "$1" || fail "could not download $1"
  else
    fail "downloading needs curl or wget, and this machine has neither"
  fi
}

# download, but quiet, and a failure (a file that isn't there) is the
# caller's to handle.
fetch() {
  if command -v curl > /dev/null 2>&1; then
    curl --fail --silent --location --output "$2" "$1"
  elif command -v wget > /dev/null 2>&1; then
    wget --quiet --output-document="$2" "$1"
  else
    fail "downloading needs curl or wget, and this machine has neither"
  fi
}

main "$@"
