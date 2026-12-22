#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Tests for quarantine-args.sh (#1783): turns the lines of scripts/quarantine.txt
# into the arguments that leave a suite's quarantined tests out (or run only
# them). Every rule has a case that proves it fires. Needs only bash,
# coreutils and git; the behaviour cases at the end also need `go` and skip
# themselves without it.
#
# QUARANTINE_ARGS=<path> runs another implementation (default: the one beside
# this file). The script is run from the repository root.
set -uo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$here/.." && pwd)"
script="${QUARANTINE_ARGS:-$here/quarantine-args.sh}"
work="$(mktemp -d "${TMPDIR:-/tmp}/quarantine-args.XXXXXX")"
trap 'rm -rf "$work"' EXIT
pass=0; fail=0

# A frontend test file that exists and is unlikely to be renamed.
fe1="frontend/src/boot.test.ts"
fe2="frontend/src/App.svelte.test.ts"
# What vitest is given: it runs in frontend/, and a path from the repository
# root matches nothing there, so it would leave nothing out and not say so.
out1=${fe1#frontend/}
out2=${fe2#frontend/}
[ -f "$repo_root/$fe1" ] && [ -f "$repo_root/$fe2" ] || { echo "FAIL fixture files missing: $fe1 $fe2"; exit 1; }

[ -f "$script" ] || { echo "FAIL script under test is missing: $script"; exit 1; }

ok()  { echo "ok   $1"; pass=$((pass + 1)); }
bad() { echo "FAIL $1"; shift; for l in "$@"; do echo "       $l"; done; fail=$((fail + 1)); }

# run <list-content> <arg...>: sets out, err, rc. The list is written exactly
# as given (no final newline added).
run() {
  local content="$1"; shift
  printf '%s' "$content" > "$work/list.txt"
  rc=0
  (cd "$repo_root" && MV_QUARANTINE_FILE="$work/list.txt" bash "$script" "$@") \
    >"$work/out" 2>"$work/err" || rc=$?
  out="$(cat "$work/out")"; err="$(cat "$work/err")"
}

# expect_out <name> <want-stdout> <list-content> <arg...>: exit 0 and exact stdout.
expect_out() {
  local name="$1" want="$2"; shift 2
  run "$@"
  if [ "$rc" = 0 ] && [ "$out" = "$want" ]; then ok "$name"
  else bad "$name: exit $rc (want 0)" "stdout: $out" "want:   $want" "stderr: $err"; fi
}

# expect_err <name> <must-name> <list-content> <arg...>: exit 2, stderr names
# <must-name>, stdout empty.
expect_err() {
  local name="$1" must="$2"; shift 2
  run "$@"
  if [ "$rc" = 2 ] && [ -z "$out" ] && [[ "$err" == *"$must"* ]]; then ok "$name"
  else bad "$name: exit $rc (want 2), stdout/stderr as below" "stdout: $out" "stderr: $err"; fi
}

nl=$'\n'

# --- go ---------------------------------------------------------------------
expect_out "go: none listed prints nothing" "" "" go
expect_out "go: only comments and blanks prints nothing" "" "# a comment${nl}${nl}   ${nl}" go
expect_out "go: one name" "-skip${nl}^TestA\$" "TestA${nl}" go
expect_out "go: several names" "-skip${nl}^TestA\$|^FuzzB\$|^ExampleC\$" "TestA${nl}FuzzB${nl}ExampleC${nl}" go
expect_out "go: subtest parts each anchored" "-skip${nl}^TestB\$/^one\$" "TestB/one${nl}" go
expect_out "go: nested subtest" "-skip${nl}^TestB\$/^one\$/^deep\$" "TestB/one/deep${nl}" go
expect_out "go: mixed plain and subtest" "-skip${nl}^TestA\$|^TestB\$/^one\$" "TestA${nl}TestB/one${nl}" go
expect_out "go: special characters escaped" \
  "-skip${nl}^TestX\$/^a\\.b\\+c\\(d\\)\$" "TestX/a.b+c(d)${nl}" go
expect_out "go: --only gives -run" "-run${nl}^TestA\$|^TestB\$/^one\$" "TestA${nl}TestB/one${nl}" go --only
expect_out "go: --only with none listed prints nothing" "" "" go --only
expect_out "go: --only escapes too" "-run${nl}^TestX\$/^a\\.b\$" "TestX/a.b${nl}" go --only

# --- frontend ---------------------------------------------------------------
expect_out "frontend: none listed prints nothing" "" "" frontend
expect_out "frontend: one path" "--exclude${nl}$out1" "$fe1${nl}" frontend
expect_out "frontend: several, each with its own --exclude" \
  "--exclude${nl}$out1${nl}--exclude${nl}$out2" "$fe1${nl}$fe2${nl}" frontend
expect_out "frontend: --only prints the paths alone" "$out1${nl}$out2" "$fe1${nl}$fe2${nl}" frontend --only
expect_out "frontend: --only with none listed prints nothing" "" "" frontend --only

# --- mixed file -------------------------------------------------------------
mixed="live-city-reach${nl}TestA${nl}$fe1${nl}# known-defect: live-glass-ready ai/glass#32${nl}live-glass-ready${nl}TestB/one${nl}$fe2${nl}"
expect_out "mixed: go gets only its lines" "-skip${nl}^TestA\$|^TestB\$/^one\$" "$mixed" go
expect_out "mixed: frontend gets only its lines" "--exclude${nl}$out1${nl}--exclude${nl}$out2" "$mixed" frontend
expect_out "mixed: go --only" "-run${nl}^TestA\$|^TestB\$/^one\$" "$mixed" go --only
expect_out "mixed: frontend --only" "$out1${nl}$out2" "$mixed" frontend --only
expect_out "go: a subtest before a whole test" "-skip${nl}^TestA\$/^one\$|^TestB\$" "TestA/one${nl}TestB${nl}" go
expect_out "mixed: only live- lines gives nothing for go" "" "live-a${nl}live-b${nl}" go
expect_out "mixed: only live- lines gives nothing for frontend" "" "live-a${nl}live-b${nl}" frontend

# --- list syntax ------------------------------------------------------------
messy="# heading${nl}${nl}   # indented comment${nl}# known-defect: TestZ #1${nl}${nl}  TestA  ${nl}	$fe1	${nl}"
expect_out "syntax: comments, blanks, spaces ignored (go)" "-skip${nl}^TestA\$" "$messy" go
expect_out "syntax: comments, blanks, spaces ignored (frontend)" "--exclude${nl}$out1" "$messy" frontend
expect_out "syntax: known-defect mark line is not an entry (go)" "" "# known-defect: TestZ #1${nl}" go
expect_out "syntax: no final newline (go)" "-skip${nl}^TestA\$|^TestB\$" "TestA${nl}TestB" go
expect_out "syntax: no final newline (frontend)" "--exclude${nl}$out1" "$fe1" frontend

# --- errors -----------------------------------------------------------------
for suite in go frontend; do
  expect_err "unowned line is an error ($suite)" "Bogus-line" "TestA${nl}Bogus-line${nl}" "$suite"
  expect_err "unowned line is an error ($suite --only)" "Bogus-line" "Bogus-line${nl}" "$suite" --only
  expect_err "unowned line with spaces is trimmed in message ($suite)" "lowercaseTest" "   lowercaseTest  ${nl}" "$suite"
  expect_err "unowned line, no final newline ($suite)" "Bogus-line" "Bogus-line" "$suite"
  expect_err "unowned line among valid ones ($suite)" "Bogus-line" "$fe1${nl}TestA${nl}Bogus-line${nl}live-x${nl}" "$suite"
  expect_err "missing frontend path is an error ($suite)" "frontend/src/no-such-file.test.ts" \
    "frontend/src/no-such-file.test.ts${nl}" "$suite"
  expect_err "missing frontend path is an error ($suite --only)" "frontend/src/no-such-file.test.mjs" \
    "frontend/src/no-such-file.test.mjs${nl}" "$suite" --only
done

for args in "" "bogus" "Go" "all"; do
  run "TestA${nl}"
  if [ -z "$args" ]; then (cd "$repo_root" && MV_QUARANTINE_FILE="$work/list.txt" bash "$script") >"$work/out" 2>"$work/err"; rc=$?
  else (cd "$repo_root" && MV_QUARANTINE_FILE="$work/list.txt" bash "$script" "$args") >"$work/out" 2>"$work/err"; rc=$?; fi
  if [ "$rc" != 0 ] && [ "$rc" != 126 ] && [ "$rc" != 127 ] && [ ! -s "$work/out" ]; then ok "suite argument '${args:-<none>}' is refused (exit $rc)"
  else bad "suite argument '${args:-<none>}' is refused: exit $rc" "stdout: $(cat "$work/out")"; fi
done

# --- the repository's own list ----------------------------------------------
for suite in go frontend; do
  rc=0
  (cd "$repo_root" && env -u MV_QUARANTINE_FILE bash "$script" "$suite") >"$work/out" 2>"$work/err" || rc=$?
  if [ "$rc" = 0 ]; then ok "scripts/quarantine.txt accepted ($suite)"
  else bad "scripts/quarantine.txt accepted ($suite): exit $rc" "stderr: $(cat "$work/err")"; fi
  rc=0
  (cd "$repo_root" && env -u MV_QUARANTINE_FILE bash "$script" "$suite" --only) >"$work/out" 2>"$work/err" || rc=$?
  if [ "$rc" = 0 ]; then ok "scripts/quarantine.txt accepted ($suite --only)"
  else bad "scripts/quarantine.txt accepted ($suite --only): exit $rc" "stderr: $(cat "$work/err")"; fi
done

# --- behaviour with real go test --------------------------------------------
if ! command -v go >/dev/null 2>&1; then
  echo "skip behaviour tests: go is not on PATH"
else
  mod="$work/gomod"; mkdir -p "$mod"
  printf 'module quartest\n\ngo 1.21\n' > "$mod/go.mod"
  cat > "$mod/q_test.go" <<'GO'
package quartest

import "testing"

func TestA(t *testing.T)  {}
func TestAB(t *testing.T) {}
func TestB(t *testing.T) {
	t.Run("one", func(t *testing.T) {})
	t.Run("two", func(t *testing.T) {})
}
GO
  printf 'TestA\nTestB/one\n' > "$work/golist.txt"

  # ran <name>: did `go test -v` start that test?
  ran() { grep -Fx -- "=== RUN   $1" "$work/gotest.out" >/dev/null; }
  gotest() { # <script-arg...>
    local a=() r=0
    mapfile -t a < <(cd "$repo_root" && MV_QUARANTINE_FILE="$work/golist.txt" bash "$script" "$@")
    (cd "$mod" && go test -count=1 -v "${a[@]}" ./... >"$work/gotest.out" 2>&1) || r=$?
    return $r
  }

  if gotest go && ! ran TestA && ! ran TestB/one && ran TestAB && ran TestB/two && ran TestB; then
    ok "go test with the skip arguments leaves out TestA and TestB/one only"
  else bad "go test with the skip arguments" "$(cat "$work/gotest.out")"; fi

  if gotest go --only && ran TestA && ran TestB/one && ! ran TestAB && ! ran TestB/two; then
    ok "go test with --only runs TestA and TestB/one only"
  else bad "go test with --only" "$(cat "$work/gotest.out")"; fi
fi

echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
