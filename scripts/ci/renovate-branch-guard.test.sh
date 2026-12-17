#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Scratch-repository cases for scripts/ci/renovate-branch-guard.sh (#1408).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GUARD="$HERE/renovate-branch-guard.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
cd "$TMP"
git init -q -b dev r && cd r
git config user.name t && git config user.email t@example.invalid
mkdir frontend tools
echo '{}' >frontend/package.json; echo '{}' >frontend/package-lock.json
echo n >THIRD-PARTY-NOTICES.md; echo g >tools/gen.mjs
git add . && git commit -qm base

fail=0
# case <name> <expected exit> <commands run on a branch from dev>
case_() {
  git checkout -q -B "t-$1" dev
  eval "$3"
  git add -A && git commit -qm "$1" --allow-empty
  set +e; out="$(bash "$GUARD" dev "t-$1" 2>&1)"; rc=$?; set -e
  if [ "$rc" = "$2" ]; then echo "ok - $1"; else echo "FAIL - $1: want $2 got $rc ($out)"; fail=1; fi
}
case_ bump-only 0 'echo 1 >frontend/package.json; echo 1 >frontend/package-lock.json'
case_ manifest-only 0 'echo 2 >frontend/package.json'
case_ bump-plus-notices 0 'echo 3 >frontend/package.json; echo new >THIRD-PARTY-NOTICES.md'
case_ empty-diff 1 ':'
case_ notices-only 1 'echo new >THIRD-PARTY-NOTICES.md'
case_ touches-generator 1 'echo 4 >frontend/package.json; echo evil >tools/gen.mjs'
case_ touches-vite-config 1 'echo 5 >frontend/package.json; echo evil >frontend/vite.config.ts'
case_ touches-ci 1 'echo 6 >frontend/package.json; echo evil >.gitlab-ci.yml'
case_ notices-symlink 1 'echo 7 >frontend/package.json; rm THIRD-PARTY-NOTICES.md; ln -s frontend/package.json THIRD-PARTY-NOTICES.md'
exit "$fail"
