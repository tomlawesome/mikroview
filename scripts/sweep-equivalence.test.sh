#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# #1790: scripts/sweep-equivalence.py must not report a run that compared
# nothing as a pass. It swallowed the git error, so an unknown base commit, or a
# base with no component file to compare, printed "identical after expansion: 0
# differs: 0" and exited 0. What must hold, in a throwaway git repository:
#   1. an unknown base commit exits non-zero and says on stderr that the commit
#      cannot be read, naming it;
#   2. a base with no component file to compare (HEAD itself, or a range that
#      changed only files the script skips) exits non-zero and says nothing was
#      compared;
#   3. a real, equivalent swap (4px -> var(--space-4)) still exits 0;
#   4. a real difference still exits 1 and names the file.
set -uo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/test-lib.sh"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/sweep-equivalence.py"
fails=0
fail=0

TMP="$(mktemp -d)"
trap cleanup EXIT

REPO="$TMP/repo"
new_repo "$REPO"
git -C "$REPO" config commit.gpgsign false
mkdir -p "$REPO/frontend/src"
cat >"$REPO/frontend/src/app.css" <<'CSS'
:root {
  /* The scales */
  --space-4: 4px;
  --space-8: 8px;
}
CSS
printf '<style>\n.a { padding: 4px; }\n</style>\n' >"$REPO/frontend/src/Card.svelte"
git -C "$REPO" add -A
git -C "$REPO" commit -q -m base
BASE="$(git -C "$REPO" rev-parse HEAD)"

# The script reads the repository it is run in, so run it from there.
sweep() { # sweep <base>; sets rc, out (stdout) and err (stderr)
  local errexit=0
  case "$-" in *e*) errexit=1 ;; esac
  set +e
  out="$(cd "$REPO" && python3 -I "$SCRIPT" "$1" 2>"$TMP/err")"
  rc=$?
  err="$(cat "$TMP/err")"
  if [ "$errexit" = 1 ]; then set -e; fi
}

has() { # has <text> <needle>
  case "$1" in *"$2"*) echo true ;; *) echo false ;; esac
}

# 1. unknown base commit
BAD="0123456789abcdef0123456789abcdef01234567"
sweep "$BAD"
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "1 unknown base: exits non-zero (got $rc)"
check_true "$(has "$err" "$BAD")" "1 unknown base: stderr names the commit"
check_true "$(has "$err" "cannot be read")" "1 unknown base: stderr says it cannot be read"

# 2. nothing to compare: HEAD itself, then a range that changed only app.css
sweep HEAD
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "2 base is HEAD: exits non-zero (got $rc)"
check_true "$(has "$out$err" "nothing was compared")" "2 base is HEAD: says nothing was compared"

printf '  --space-12: 12px;\n' >>"$REPO/frontend/src/app.css"
sed -i 's/^  --space-8: 8px;$/  --space-8: 8px;\n  --space-9: 9px;/' "$REPO/frontend/src/app.css"
git -C "$REPO" commit -q -am "tokens only"
sweep "$BASE"
check_true "$([ "$rc" -ne 0 ] && echo true || echo false)" "2 only skipped files changed: exits non-zero (got $rc)"
check_true "$(has "$out$err" "nothing was compared")" "2 only skipped files changed: says nothing was compared"

# 3. an equivalent swap still passes
sed -i 's/padding: 4px/padding: var(--space-4)/' "$REPO/frontend/src/Card.svelte"
git -C "$REPO" commit -q -am "sweep"
sweep "$BASE"
check_true "$([ "$rc" -eq 0 ] && echo true || echo false)" "3 equivalent swap: exits 0 (got $rc)"
check_true "$(has "$out" "identical after expansion: 1")" "3 equivalent swap: counts one identical file"

# 4. a real difference still fails and names the file
sed -i 's/padding: var(--space-4)/padding: var(--space-8)/' "$REPO/frontend/src/Card.svelte"
git -C "$REPO" commit -q -am "real change"
sweep "$BASE"
check_true "$([ "$rc" -eq 1 ] && echo true || echo false)" "4 real difference: exits 1 (got $rc)"
check_true "$(has "$out" "DIFFERS: frontend/src/Card.svelte")" "4 real difference: names the file"

echo
if [ "$fails" -ne 0 ]; then
  echo "RESULT: FAIL ($fails)"
  exit 1
fi
echo "PASS: sweep-equivalence.py fails a run that compared nothing and keeps its pass and fail verdicts."
