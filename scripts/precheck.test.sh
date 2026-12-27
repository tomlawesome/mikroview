#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Exercises scripts/precheck.sh --dry-run and the `make precheck` target:
# the checks CI runs that are easiest to forget (gofmt over tracked Go
# files, go test ./..., the frontend svelte check) have to come out in that
# order, the svelte step delegating to `npm run check:svelte` (which owns the
# tsconfig choice; frontend/guards/skinOptional1765.test.ts pins that rule), and the Makefile has to route to the script.
# Nothing is run: --dry-run only prints. The empty-file-list refusal is
# not covered here: the spec gives no way to reach it without knowing the
# script's internals.
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
SCRIPT="$HERE/precheck.sh"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

fails=0

lineno() {
  local n
  n="$(grep -nE -m1 -- "$1" "$TMP/out" | cut -d: -f1 || true)"
  echo "${n:-0}"
}

rc=0
bash "$SCRIPT" --dry-run >"$TMP/out" 2>"$TMP/err" || rc=$?
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "--dry-run exits 0 (got $rc)"

fmt="$(lineno 'gofmt')"
gt="$(lineno 'go test')"
sv="$(lineno 'npm run check:svelte')"

check_true "$([ "$fmt" -gt 0 ] && echo true || echo false)" "gofmt step appears"
check_true "$([ "$gt" -gt 0 ] && echo true || echo false)" "go test step appears"
check_true "$([ "$sv" -gt 0 ] && echo true || echo false)" "svelte check step (npm run check:svelte) appears"

ordered=false
if [ "$fmt" -gt 0 ] && [ "$fmt" -lt "$gt" ] && [ "$gt" -lt "$sv" ]; then
  ordered=true
fi
check_true "$ordered" "order is gofmt < go test < npm run check:svelte"

gofmt_line="$(grep -E -m1 -- 'gofmt' "$TMP/out" || true)"
check_true "$([[ "$gofmt_line" == *"gofmt -l"* ]] && echo true || echo false)" "gofmt line uses 'gofmt -l'"
check_true "$([[ "$gofmt_line" == *"git ls-files"* && "$gofmt_line" == *"*.go"* ]] && echo true || echo false)" "gofmt line takes tracked files from git ls-files '*.go'"

gt_line="$(grep -E -m1 -- 'go test' "$TMP/out" || true)"
check_true "$([[ "$gt_line" == *"go test ./..."* ]] && echo true || echo false)" "go test line is 'go test ./...'"

sv_line="$(grep -E -m1 -- 'npm run check:svelte' "$TMP/out" || true)"
check_true "$([[ "$sv_line" == *"cd frontend"* ]] && echo true || echo false)" "svelte check line runs in frontend/ via 'npm run check:svelte'"

prefixed=false
[ -s "$TMP/out" ] && prefixed=true
for pat in 'gofmt' 'go test' 'npm run check:svelte'; do
  grep -E -- "$pat" "$TMP/out" | grep -vE '^\+ ' >/dev/null && prefixed=false
done
check_true "$prefixed" "every command line is prefixed '+ '"

rc=0
make -C "$ROOT" -n precheck >"$TMP/mout" 2>"$TMP/merr" || rc=$?
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "make -n precheck succeeds (got $rc)"
check_true "$(grep -q 'scripts/precheck\.sh' "$TMP/mout" && echo true || echo false)" "make -n precheck runs scripts/precheck.sh"

rc=0
bash "$SCRIPT" --bogus >"$TMP/bout" 2>"$TMP/berr" || rc=$?
check_true "$([ "$rc" -eq 2 ] && echo true || echo false)" "unknown flag exits 2 (got $rc)"

if [ "$fails" -gt 0 ]; then
  echo "precheck.test.sh: $fails failure(s)" >&2
  exit 1
fi
echo "precheck.test.sh: all passed"
