#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# Tests for merge-coverprofiles.py (#1451): a block in both profiles is
# written once, covered if either run covered it, and inputs that cannot be
# merged honestly fail red.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
merger="$here/merge-coverprofiles.py"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
pass=0; fail=0

check_counted() {
  if [ "$1" = "$2" ]; then
    echo "ok   $3"; pass=$((pass + 1))
  else
    echo "FAIL $3"; printf '       got:  %s\n       want: %s\n' "$1" "$2"
    fail=$((fail + 1))
  fi
}

m=example.com/m
printf 'mode: atomic\n%s/a.go:1.1,2.1 3 0\n%s/a.go:3.1,4.1 2 5\n%s/a.go:5.1,6.1 1 0\n' $m $m $m > "$work/unit.out"
printf 'mode: atomic\n%s/a.go:1.1,2.1 3 4\n%s/a.go:3.1,4.1 2 1\n%s/b.go:1.1,2.1 7 0\n' $m $m $m > "$work/bin.out"

python3 "$merger" "$work/merged.out" "$work/unit.out" "$work/bin.out"
check_counted "$(cat "$work/merged.out")" "mode: atomic
$m/a.go:1.1,2.1 3 4
$m/a.go:3.1,4.1 2 6
$m/a.go:5.1,6.1 1 0
$m/b.go:1.1,2.1 7 0" "each block once, counts added, blocks from either side kept"

printf 'mode: set\n%s/a.go:1.1,2.1 3 1\n' $m > "$work/s1.out"
printf 'mode: set\n%s/a.go:1.1,2.1 3 1\n' $m > "$work/s2.out"
python3 "$merger" "$work/set.out" "$work/s1.out" "$work/s2.out"
check_counted "$(tail -1 "$work/set.out")" "$m/a.go:1.1,2.1 3 1" "set mode stays 0 or 1"

# #1775: the five Go chunks each write a profile for their own packages (two of
# them, with the real program's counts as well), and coverage:go merges them.
# The merge must hold the same packages, files and statement totals as one
# `go test ./...` run, however many disjoint profiles it is given, in any order,
# and a chunk with only a mode line (packages with no tests) changes nothing.
whole="$work/whole.out"
{ echo "mode: atomic"
  for n in 1 2 3 4 5; do
    printf '%s/p%d/a.go:1.1,2.1 %d %d\n%s/p%d/b.go:3.1,4.1 2 0\n' $m $n $n $((n % 2)) $m $n
  done
  printf '%s/p6/c.go:1.1,2.1 4 0\n' $m; } > "$whole"
for n in 1 2 3 4 5; do
  printf 'mode: atomic\n%s/p%d/a.go:1.1,2.1 %d %d\n%s/p%d/b.go:3.1,4.1 2 0\n' $m $n $n $((n % 2)) $m $n > "$work/chunk$n.out"
done
printf '%s/p6/c.go:1.1,2.1 4 0\n' $m >> "$work/chunk5.out"
printf 'mode: atomic\n' > "$work/notests.out"
python3 "$merger" "$work/chunks.out" "$work/chunk5.out" "$work/notests.out" "$work/chunk2.out" "$work/chunk1.out" "$work/chunk4.out" "$work/chunk3.out"
summ() {  # packages, files, blocks, statements, covered statements
  awk 'NR>1 { split($1, a, ":"); f[a[1]] = 1; d = a[1]; sub("/[^/]*$", "", d); p[d] = 1; b++; s += $2; if ($3 > 0) c += $2 }
       END { print length(p), length(f), b, s, c+0 }' "$1"
}
check_counted "$(summ "$work/chunks.out")" "$(summ "$whole")" "disjoint chunk profiles: same packages, files and statements as one run"
check_counted "$(sort "$work/chunks.out" | grep -v '^mode:')" "$(sort "$whole" | grep -v '^mode:')" "disjoint chunk profiles: every block of the one run, once"
check_counted "$(head -1 "$work/chunks.out")" "mode: atomic" "disjoint chunk profiles: one mode line"

expect_exit() {
  local want="$1" name="$2"; shift 2
  local got=0
  python3 "$merger" "$work/x.out" "$@" >/dev/null 2>&1 || got=$?
  check_counted "$got" "$want" "$name"
}
expect_exit 2 "modes differ" "$work/unit.out" "$work/s1.out"
printf 'mode: atomic\n%s/a.go:1.1,2.1 4 1\n' $m > "$work/mismatch.out"
expect_exit 2 "same block, different statement count" "$work/unit.out" "$work/mismatch.out"
printf '%s/a.go:1.1,2.1 3 1\n' $m > "$work/nomode.out"
expect_exit 2 "no mode line" "$work/nomode.out"
expect_exit 2 "missing input" "$work/absent.out"
expect_exit 2 "no inputs"

echo "merge-coverprofiles.test.sh: $pass passed, $fail failed"
[ "$fail" = 0 ]
