#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# #1526, #1615: scripts/ci/install-go.sh reads the Go version from go.mod,
# the expected sha256 from go-sha256.txt, and extracts nothing that does not
# match. Runs the script from a scratch copy of the repository layout, with
# a tiny fake tarball in the cache and a curl stub that always fails, so
# nothing touches the network.
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if [ "$(uname -s)/$(uname -m)" != "Linux/x86_64" ]; then
  echo "skip - install-go.sh only supports linux/amd64"
  exit 0
fi

fail=0
check() {
  if [ "$1" = "true" ]; then echo "ok - $2"; else echo "FAIL - $2"; fail=1; fi
}

mkdir -p "$TMP/bin"
printf '#!/bin/sh\nexit 22\n' >"$TMP/bin/curl"
chmod +x "$TMP/bin/curl"

# A fake toolchain: go/bin/go prints a version line.
mkdir -p "$TMP/fake/go/bin"
printf '#!/bin/sh\necho "go version go9.9.9 linux/amd64"\n' >"$TMP/fake/go/bin/go"
chmod +x "$TMP/fake/go/bin/go"
tar -C "$TMP/fake" -czf "$TMP/go9.9.9.linux-amd64.tar.gz" go
GOOD="$(sha256sum "$TMP/go9.9.9.linux-amd64.tar.gz" | cut -d' ' -f1)"

# setup <name> <go.mod text> <sha256-file text>: a scratch repo layout.
setup() {
  local r="$TMP/$1"
  mkdir -p "$r/scripts/ci" "$r/cache"
  cp "$HERE/install-go.sh" "$r/scripts/ci/install-go.sh"
  printf '%b' "$2" >"$r/go.mod"
  printf '%b' "$3" >"$r/scripts/ci/go-sha256.txt"
  cp "$TMP/go9.9.9.linux-amd64.tar.gz" "$r/cache/"
  echo "$r"
}
run() {  # run <repo> <dest>
  PATH="$TMP/bin:$PATH" bash "$1/scripts/ci/install-go.sh" "$2" "$1/cache" 2>&1
}

# 1. Matching checksum: installs, from the go directive.
r="$(setup ok "module x\n\ngo 9.9.9\n" "$GOOD  go9.9.9.linux-amd64.tar.gz\n")"
out="$(run "$r" "$TMP/dest-ok")"; rc=$?
check "$([ "$rc" -eq 0 ] && [ -x "$TMP/dest-ok/go/bin/go" ] && echo true || echo false)" "a matching checksum installs (exit $rc)"
check "$(grep -q 'go version go9.9.9' <<<"$out" && echo true || echo false)" "it prints the installed version"

# 2. Corrupted expected hash: refuses, extracts nothing, downloads nothing.
bad="0000${GOOD:4}"
r="$(setup bad "go 9.9.9\n" "$bad  go9.9.9.linux-amd64.tar.gz\n")"
out="$(run "$r" "$TMP/dest-bad")"; rc=$?
check "$([ "$rc" -ne 0 ] && [ ! -e "$TMP/dest-bad" ] && echo true || echo false)" "a corrupted expected hash fails and extracts nothing (exit $rc)"
check "$([ ! -e "$r/cache/go9.9.9.linux-amd64.tar.gz" ] && echo true || echo false)" "the mismatching cached tarball is not kept"

# 3. A toolchain line wins over the go line.
r="$(setup tc "go 1.1.1\ntoolchain go9.9.9\n" "$GOOD  go9.9.9.linux-amd64.tar.gz\n")"
out="$(run "$r" "$TMP/dest-tc")"; rc=$?
check "$([ "$rc" -eq 0 ] && echo true || echo false)" "the toolchain line is the version used (exit $rc)"

# 4. A version with no checksum line is refused.
r="$(setup none "go 9.9.9\n" "$GOOD  go1.2.3.linux-amd64.tar.gz\n")"
out="$(run "$r" "$TMP/dest-none")"; rc=$?
check "$([ "$rc" -ne 0 ] && [ ! -e "$TMP/dest-none" ] && grep -q 'no sha256 for go9.9.9' <<<"$out" && echo true || echo false)" \
  "a go.mod version with no recorded checksum is refused (exit $rc)"

# 5. A two-part version is refused.
r="$(setup short "go 9.9\n" "$GOOD  go9.9.9.linux-amd64.tar.gz\n")"
out="$(run "$r" "$TMP/dest-short")"; rc=$?
check "$([ "$rc" -ne 0 ] && grep -q 'full Go version' <<<"$out" && echo true || echo false)" "a go.mod without a full X.Y.Z version is refused for that reason (exit $rc)"

# 6. The real files: go.mod's version has a checksum line.
ver="$(sed -n 's/^go[[:space:]]\{1,\}\([0-9.]*\)[[:space:]]*$/\1/p' "$HERE/../../go.mod" | head -n 1)"
check "$(grep -Eq "^[0-9a-f]{64}  go${ver//./\\.}\.linux-amd64\.tar\.gz\$" "$HERE/go-sha256.txt" && echo true || echo false)" \
  "go-sha256.txt has a 64-hex line for go.mod's Go $ver"

exit "$fail"
