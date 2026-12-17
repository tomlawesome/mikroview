#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Installs the Go toolchain go.mod names, after checking the tarball's
# sha256 (#1526, #1615). The three CI jobs that need Go on an image that
# lacks it call this instead of each curling and untarring the tarball
# with no check.
#
#   scripts/ci/install-go.sh [<install dir> [<cache dir>]]
#
# <install dir> (default /usr/local) receives go/ ; <cache dir> (default
# .go-toolchain-cache) holds the downloaded tarball between runs.
#
# The version is go.mod's `toolchain` line if it has one, else its `go`
# line, and must be a full X.Y.Z. The expected sha256 comes from
# go-sha256.txt beside this script (sha256sum format, copied from
# https://go.dev/dl/); a version with no line there is refused. The check
# runs on a cached tarball too, and nothing is extracted unless it passes.
# live-check.Dockerfile's GO_SHA256 must agree with that file; the
# supply-chain pins test checks it (tools/supply-chain/pins-policy.mjs).
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/../.." && pwd)"
dest="${1:-/usr/local}"
cache="${2:-.go-toolchain-cache}"

fail() { printf 'install-go: %s\n' "$1" >&2; exit 1; }

version="$(sed -n 's/^toolchain[[:space:]]\{1,\}go\([0-9][0-9.]*\)[[:space:]]*$/\1/p' "$root/go.mod" | head -n 1)"
[ -n "$version" ] || version="$(sed -n 's/^go[[:space:]]\{1,\}\([0-9][0-9.]*\)[[:space:]]*$/\1/p' "$root/go.mod" | head -n 1)"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] ||
  fail "go.mod names no full Go version (X.Y.Z) in a toolchain or go line: '${version}'"

[ "$(uname -s)" = Linux ] && [ "$(uname -m)" = x86_64 ] ||
  fail "only linux/amd64 has a recorded checksum; this is $(uname -s)/$(uname -m)"
file="go${version}.linux-amd64.tar.gz"

want="$(awk -v f="$file" '$2 == f { print $1; exit }' "$here/go-sha256.txt")"
[[ "$want" =~ ^[0-9a-f]{64}$ ]] ||
  fail "no sha256 for $file in scripts/ci/go-sha256.txt -- copy it from https://go.dev/dl/ when go.mod changes"

matches() { [ -f "$1" ] && [ "$(sha256sum "$1" | cut -d' ' -f1)" = "$want" ]; }

mkdir -p "$cache"
tarball="$cache/$file"
if ! matches "$tarball"; then
  rm -f "$tarball"
  tmp="$(mktemp "$cache/.download.XXXXXX")"
  trap 'rm -f "$tmp"' EXIT
  curl -fsSL --retry 3 -o "$tmp" "https://go.dev/dl/$file" || fail "could not download $file from go.dev"
  matches "$tmp" || fail "$file from go.dev does not match the committed sha256 $want -- not extracted"
  mv "$tmp" "$tarball"
fi

mkdir -p "$dest"
tar -C "$dest" -xzf "$tarball"
"$dest/go/bin/go" version
