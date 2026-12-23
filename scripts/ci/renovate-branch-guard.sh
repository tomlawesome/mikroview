#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Decides whether renovate:notices may build a renovate/ branch (#1408, #1619).
#
#   scripts/ci/renovate-branch-guard.sh <base-ref> <tip>
#
# renovate/* branches are not protected: anyone who can push can make one. So
# a branch is built only when its change against the merge base is a dependency
# bump and nothing else:
#
#   - it is not empty, and every path is one of frontend/package.json,
#     frontend/package-lock.json or THIRD-PARTY-NOTICES.md (the last is data,
#     Renovate's own earlier notices commit);
#   - those three are ordinary files at the tip, the first two of a sane size;
#   - what is inside the manifest and the lockfile passes
#     renovate-content-check.mjs beside this script: plain version ranges, and
#     packages from their canonical npm registry address only.
#
# A real package can still have a hostile release, which passes. That code is
# kept away from the job's secrets by renovate-notices-build.sh, not here.
#
# Exit 0: build it. Exit 1: skip it (the reason is on stdout).
# Run from the trusted checkout, never from the branch. Needs node.
set -euo pipefail

MANIFEST=frontend/package.json
LOCKFILE=frontend/package-lock.json
NOTICES=THIRD-PARTY-NOTICES.md
MANIFEST_MAX=262144
LOCKFILE_MAX=8388608

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
base="${1:?base ref}"
tip="${2:?tip}"
refuse() { printf '%s\n' "$1"; exit 1; }
allowed_path() {
  case "$1" in
    frontend/package.json | frontend/package-lock.json | THIRD-PARTY-NOTICES.md) return 0 ;;
  esac
  return 1
}

mb="$(git merge-base "$base" "$tip")" || refuse "no merge base with $base"
changed="$(git diff --name-only --no-renames "$mb" "$tip")" || refuse "could not compare with $base"
[ -n "$changed" ] || refuse "empty diff against $base"
deps=0
while IFS= read -r path; do
  allowed_path "$path" || refuse "changes a path other than the dependency files: $path"
  [ "$path" = "$NOTICES" ] || deps=1
done <<<"$changed"

for path in "$MANIFEST" "$LOCKFILE" "$NOTICES"; do
  mode="$(git ls-tree --full-tree "$tip" -- "$path" | awk '{ print $1 }')" || refuse "could not read the mode of $path"
  if [ -n "$mode" ] && [ "$mode" != 100644 ]; then
    refuse "$path is not a regular file (mode $mode)"
  fi
done
# The bump itself must touch the dependency manifest or lockfile.
[ "$deps" = 1 ] || refuse "no frontend dependency change"

# within <path> <bytes>: the tip's blob is no larger than that.
within() {
  local size
  size="$(git cat-file -s "$tip:$1" 2>/dev/null)" || refuse "$1 is missing"
  [ "$size" -le "$2" ] || refuse "$1 is $size bytes, over the limit of $2"
}
within "$MANIFEST" "$MANIFEST_MAX"
within "$LOCKFILE" "$LOCKFILE_MAX"

command -v node >/dev/null 2>&1 || refuse "node is not on PATH, so the dependency files cannot be checked"
scratch="$(mktemp -d)" || refuse "could not make a scratch directory"
trap 'rm -rf "$scratch"' EXIT
blob() { git cat-file blob "$1:$2" >"$scratch/$3" || refuse "could not read $2"; }
blob "$mb" "$MANIFEST" base-package.json
blob "$tip" "$MANIFEST" tip-package.json
blob "$mb" "$LOCKFILE" base-lock.json
blob "$tip" "$LOCKFILE" tip-lock.json
if ! reason="$(node "$here/renovate-content-check.mjs" "$scratch/base-package.json" "$scratch/tip-package.json" \
  "$scratch/base-lock.json" "$scratch/tip-lock.json")"; then
  refuse "${reason:-the content check did not finish}"
fi
exit 0
