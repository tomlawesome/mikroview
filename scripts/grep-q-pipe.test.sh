#!/usr/bin/env bash
# SPDX-License-Identifier: AGPL-3.0-only
#
# No shell script here, nor the CI file, may end a pipe in `grep -q` (#1770). `grep -q` exits
# on its first match; whatever feeds it can then die of SIGPIPE, and under
# `set -o pipefail` the pipeline reports failure for a line that matched.
# It happens only when the feeding command is slow to finish, so on a busy
# runner. Write `| grep pattern >/dev/null` instead, which reads to the end.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
. scripts/lib/test-lib.sh
fails=0

# A single | (not ||), then grep with q among its options.
SHAPE='(^|[^|])\|[[:space:]]*grep([[:space:]]+-[-A-Za-z]+)*[[:space:]]+(-[A-Za-z]*q[A-Za-z]*|--quiet|--silent)([[:space:]]|$)'

# offenders <file>... prints file:line:text, comment lines left out.
offenders() {
  { grep -nHE "$SHAPE" "$@" || true; } | { grep -vE '^[^:]*:[0-9]+:[[:space:]]*#' || true; }
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
# The bad lines are spelled with a stand-in so this file does not match itself.
printf '%s\n' 'echo a @ grep -q a' 'echo a @ grep -E -iq a' 'echo a @grep --quiet a' | tr '@' '|' >"$TMP/bad.sh"
printf '%s\n' 'x || grep -q a f' 'grep -q a f' 'echo a | grep a >/dev/null' '# echo a @ grep -q a' | tr '@' '|' >"$TMP/good.sh"
check_true "$([ "$(offenders "$TMP/bad.sh" | wc -l)" -eq 3 ] && echo true || echo false)" "finds a quiet grep at the end of a pipe"
check_true "$([ -z "$(offenders "$TMP/good.sh")" ] && echo true || echo false)" "leaves other greps and comments alone"

files=()
while IFS= read -r f; do files+=("$f"); done < <(find scripts -name '*.sh' -type f | sort)
files+=(.gitlab-ci.yml)
# Jobs moved to a file the main one includes (ci/chunks-jobs.yml, #1775) are read too.
while IFS= read -r f; do files+=("$f"); done < <(sed -n 's/^[[:space:]]*-\{0,1\}[[:space:]]*local:[[:space:]]*\/\{0,1\}\([^[:space:]#]*\).*/\1/p' .gitlab-ci.yml)
found="$(offenders "${files[@]}")"
[ -z "$found" ] || printf '%s\n' "$found"
has_inc=false
for f in "${files[@]}"; do [ "$f" = ci/chunks-jobs.yml ] && has_inc=true; done
check_true "$has_inc" "the included jobs file is among the files read"
check_true "$([ "${#files[@]}" -gt 50 ] && [ -z "$found" ] && echo true || echo false)" \
  "no script or CI job ends a pipe in a quiet grep (${#files[@]} read)"

[ "$fails" -eq 0 ]
